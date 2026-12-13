import { bitReader } from "./bits";
import { check } from "./errors";
import { boundedSe, boundedUe, type HevcReader, hevcAlignment, hevcRbsp } from "./hevc-nal";
import { type ShortTermReference, shortTermSet } from "./hevc-reference-sets";
import { type C2Colour, hevcHrd, hevcTiming, hevcVui } from "./hevc-vui";

// H.265 §§7.3.2.1–3, 7.3.3–4 and Annex A. Only the single-layer Main 10 syntax is retained.
// H.265 §7.4.4: flag 2 is mandatory. The single-layer C2 parser reads only Main 10
// constraint syntax. Main and Main Still Picture are 8-bit, and extensions need other syntax.
export const main10Compatibility = 0x20000000;
const mainLevels = [30, 60, 63, 90, 93, 120, 123];

function profile(read: HevcReader, general: boolean) {
	const format = read.bits(8);
	const compatible = read.bits(32);
	const source = read.bits(4);
	const constraints = read.bits(22) * 2 ** 22 + read.bits(22);
	check(format === 2, "HEVC Main 10 profile and Main tier");
	check(compatible === main10Compatibility, "HEVC Main 10 compatibility");
	// Progressive source and no interlaced source. Frame-only may also be asserted.
	check((source & 12) === 8 || (!general && (source & 12) === 0), "HEVC progressive profile");
	// Main 10 has seven reserved zero bits, a still-picture flag, 35 more reserved
	// zero bits and inbld_flag. A still-picture constraint contradicts the video profile.
	check(constraints <= 1, "HEVC unsupported profile constraints");
	return { constraints: source * 2 ** 44 + constraints };
}

function profileTierLevel(read: HevcReader, sublayers: number) {
	const general = profile(read, true);
	const level = read.bits(8);
	check(mainLevels.includes(level), "HEVC Main tier level");
	const presence = Array.from({ length: sublayers - 1 }, () => read.bits(2));
	if (presence.length)
		check(read.bits(2 * (8 - presence.length)) === 0, "HEVC profile reserved bits");
	for (const flags of presence) {
		if (flags & 2) profile(read, false);
		if (flags & 1) check(mainLevels.includes(read.bits(8)), "HEVC sublayer level");
	}
	return { ...general, level };
}

function ordering(read: HevcReader, sublayers: number) {
	const first = read.bit() ? 0 : sublayers - 1;
	const limits: { buffer: number; reorder: number; latency: number }[] = [];
	let buffer = 0;
	let reorder = 0;
	for (let i = first; i < sublayers; i++) {
		// H.265 Annex A.4: at 1920 × 1080, levels 4 and 4.1 allow six DPB slots.
		const nextBuffer = boundedUe(read, 5, "decoded picture buffer");
		const nextReorder = boundedUe(read, nextBuffer, "reordered picture count");
		const latency = boundedUe(read, 0xffff_fffe, "maximum latency increase");
		check(nextBuffer >= buffer && nextReorder >= reorder, "HEVC sublayer picture ordering");
		buffer = nextBuffer;
		reorder = nextReorder;
		limits.push({ buffer, reorder, latency });
	}
	// H.265 §§7.4.3.1–2: with only the highest sublayer signalled, its limits apply to all.
	return first ? Array.from({ length: sublayers }, () => limits[0]) : limits;
}

function readSublayers(read: HevcReader) {
	const sublayers = read.bits(3) + 1;
	const nested = read.bit();
	check(sublayers <= 7 && (sublayers > 1 || nested === 1), "HEVC temporal layers");
	return { sublayers, nested };
}

function scalingList(read: HevcReader) {
	for (let size = 0; size < 4; size++) {
		const step = size === 3 ? 3 : 1;
		for (let matrix = 0; matrix < 6; matrix += step) {
			if (!read.bit()) {
				boundedUe(read, matrix / step, "scaling list predictor");
				continue;
			}
			if (size > 1) boundedSe(read, -7, 247, "scaling list DC");
			const coefficients = size === 0 ? 16 : 64;
			check(coefficients <= read.remaining(), "HEVC scaling list ends early");
			for (let i = 0; i < coefficients; i++) boundedSe(read, -128, 127, "scaling list delta");
		}
	}
}

export function readVps(payload: Buffer) {
	const read = bitReader(hevcRbsp(payload), "HEVC VPS");
	const id = read.bits(4);
	check(read.bits(8) === 0xc0, "HEVC single self-contained VPS layer");
	const temporal = readSublayers(read);
	check(read.bits(16) === 0xffff, "HEVC VPS reserved bits");
	const ptl = profileTierLevel(read, temporal.sublayers);
	const sublayerOrdering = ordering(read, temporal.sublayers);
	check(read.bits(6) === 0 && read.ue() === 0, "HEVC VPS layer sets");
	if (read.bit()) {
		hevcTiming(read);
		const hrdRecords = boundedUe(read, 1, "VPS HRD count");
		if (hrdRecords) {
			check(read.ue() === 0, "HEVC VPS HRD layer set");
			hevcHrd(read, temporal.sublayers);
		}
	}
	check(read.bit() === 0, "HEVC VPS extension");
	hevcAlignment(read, true);
	return { id, ...temporal, ptl, sublayerOrdering };
}

export function readSps(payload: Buffer, vps: ReturnType<typeof readVps>, colour: C2Colour) {
	const read = bitReader(hevcRbsp(payload), "HEVC SPS");
	check(read.bits(4) === vps.id, "HEVC SPS references a different VPS");
	const temporal = readSublayers(read);
	check(
		temporal.sublayers <= vps.sublayers && (!vps.nested || temporal.nested),
		"HEVC SPS temporal layers",
	);
	const ptl = profileTierLevel(read, temporal.sublayers);
	check(ptl.level >= 120 && ptl.level <= vps.ptl.level, "HEVC SPS level for the coded frame");
	const id = boundedUe(read, 15, "SPS ID");
	check(read.ue() === 1, "HEVC SPS 4:2:0 chroma");
	const width = boundedUe(read, 1920, "uncropped width");
	const height = boundedUe(read, 1088, "uncropped height");
	const crop = read.bit() ? [read.ue(), read.ue(), read.ue(), read.ue()] : [0, 0, 0, 0];
	check(width - 2 * (crop[0] + crop[1]) === 1920, "HEVC SPS cropped width");
	check(height - 2 * (crop[2] + crop[3]) === 1080, "HEVC SPS cropped height");
	check(read.ue() === 2 && read.ue() === 2, "HEVC SPS 10-bit luma and chroma");
	const pocBits = boundedUe(read, 12, "POC bit width") + 4;
	const sublayerOrdering = ordering(read, temporal.sublayers);
	for (const [layer, { buffer, reorder, latency }] of sublayerOrdering.entries()) {
		const limit = vps.sublayerOrdering[layer];
		check(buffer <= limit.buffer, "HEVC SPS decoded picture buffer exceeds VPS");
		check(reorder <= limit.reorder, "HEVC SPS reordered picture count exceeds VPS");
		// A zero latency field expresses no limit. A finite VPS limit requires a finite SPS limit.
		check(
			limit.latency === 0 || (latency > 0 && latency <= limit.latency),
			"HEVC SPS latency increase disagrees with VPS",
		);
	}
	const maxReferences = sublayerOrdering[temporal.sublayers - 1].buffer;
	const minCoding = boundedUe(read, 3, "minimum coding block size") + 3;
	const codingDepth = boundedUe(read, 6 - minCoding, "coding block size difference");
	const ctbLog2 = minCoding + codingDepth;
	check(
		ctbLog2 >= 4 && width % 2 ** minCoding === 0 && height % 2 ** minCoding === 0,
		"HEVC coding block geometry",
	);
	const minTransform =
		boundedUe(read, Math.min(3, minCoding - 3), "minimum transform block size") + 2;
	boundedUe(read, Math.min(5, ctbLog2) - minTransform, "transform block size difference");
	boundedUe(read, ctbLog2 - minTransform, "inter transform depth");
	boundedUe(read, ctbLog2 - minTransform, "intra transform depth");
	const scaling = read.bit();
	if (scaling && read.bit()) scalingList(read);
	read.bit(); // Asymmetric motion partitions.
	const sao = read.bit();
	if (read.bit()) {
		const luma = read.bits(4);
		const chroma = read.bits(4);
		check(luma <= 9 && chroma <= 9, "HEVC PCM bit depth");
		const minPcm = boundedUe(read, Math.min(5, ctbLog2) - 3, "minimum PCM block size") + 3;
		check(minPcm >= Math.min(5, minCoding), "HEVC PCM block size below the minimum coding block");
		boundedUe(read, Math.min(5, ctbLog2) - minPcm, "PCM block size difference");
		read.bit(); // PCM loop filter.
	}
	const shortTerm: ShortTermReference[][] = [];
	const setCount = boundedUe(read, 64, "short-term reference set count");
	check(setCount <= read.remaining(), "HEVC short-term reference sets end early");
	for (let i = 0; i < setCount; i++)
		shortTerm.push(shortTermSet(read, shortTerm, maxReferences, false));
	const longTermPresent = read.bit();
	const longTerm: { poc: number; used: boolean }[] = [];
	if (longTermPresent) {
		const count = boundedUe(read, 32, "SPS long-term reference count");
		check(count * (pocBits + 1) <= read.remaining(), "HEVC SPS long-term references end early");
		for (let i = 0; i < count; i++)
			longTerm.push({ poc: read.bits(pocBits), used: Boolean(read.bit()) });
	}
	const temporalMvp = read.bit();
	read.bit(); // Strong intra smoothing.
	check(read.bit(), "HEVC missing SPS VUI");
	const segmentation = hevcVui(read, temporal.sublayers, colour);
	check(read.bit() === 0, "HEVC SPS extension");
	hevcAlignment(read, true);
	const ctbSize = 2 ** ctbLog2;
	const columns = Math.ceil(width / ctbSize);
	const rows = Math.ceil(height / ctbSize);
	return {
		id,
		...temporal,
		ptl,
		sublayerOrdering,
		pocBits,
		ctbLog2,
		codingDepth,
		columns,
		rows,
		scaling,
		sao,
		shortTerm,
		longTermPresent,
		longTerm,
		temporalMvp,
		segmentation,
	};
}

export function readPps(payload: Buffer, sps: ReturnType<typeof readSps>) {
	const read = bitReader(hevcRbsp(payload), "HEVC PPS");
	const id = boundedUe(read, 63, "PPS ID");
	check(read.ue() === sps.id, "HEVC PPS references a different SPS");
	const dependent = read.bit();
	const output = read.bit();
	const extra = read.bits(3);
	read.bit(); // Sign data hiding.
	const cabacInit = read.bit();
	const l0 = boundedUe(read, 14, "default L0 reference index") + 1;
	const l1 = boundedUe(read, 14, "default L1 reference index") + 1;
	const qp = boundedSe(read, -38, 25, "initial quantization parameter") + 26;
	read.bits(2); // Constrained intra prediction and transform skip.
	if (read.bit()) boundedUe(read, sps.codingDepth, "CU quantization depth");
	const cb = boundedSe(read, -12, 12, "Cb quantization offset");
	const cr = boundedSe(read, -12, 12, "Cr quantization offset");
	const chromaQp = read.bit();
	const weightedP = read.bit();
	const weightedB = read.bit();
	read.bit(); // Transquant bypass.
	check(read.bit() === 0, "HEVC tiled pictures");
	const wavefront = read.bit();
	const loopFilter = read.bit();
	let deblockOverride = 0;
	let deblockDisabled = 0;
	if (read.bit()) {
		deblockOverride = read.bit();
		deblockDisabled = read.bit();
		if (!deblockDisabled) {
			boundedSe(read, -6, 6, "deblocking beta");
			boundedSe(read, -6, 6, "deblocking tc");
		}
	}
	if (read.bit()) {
		check(sps.scaling, "HEVC PPS scaling list disabled by SPS");
		scalingList(read);
	}
	const listModification = read.bit();
	boundedUe(read, sps.ctbLog2 - 2, "parallel merge level");
	const sliceExtension = read.bit();
	check(read.bit() === 0, "HEVC PPS extension");
	hevcAlignment(read, true);
	return {
		id,
		dependent,
		output,
		extra,
		cabacInit,
		l0,
		l1,
		qp,
		cb,
		cr,
		chromaQp,
		weightedP,
		weightedB,
		wavefront,
		loopFilter,
		deblockOverride,
		deblockDisabled,
		listModification,
		sliceExtension,
	};
}
