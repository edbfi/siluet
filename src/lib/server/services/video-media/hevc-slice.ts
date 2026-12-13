import { check } from "./errors";
import type { Hevc } from "./hevc-config";
import { boundedSe, boundedUe, type HevcReader, hevcAlignment, hevcSliceBits } from "./hevc-nal";
import { shortTermSet } from "./hevc-reference-sets";

type Picture = {
	poc: number;
	output: number;
	mvp: number;
	references: number[];
};
const indexBits = (count: number) => Math.ceil(Math.log2(count));

function pictureReferences(read: HevcReader, sps: Hevc["sps"], temporalId: number) {
	const maxReferences = sps.sublayerOrdering[temporalId].buffer;
	const fromSps = read.bit();
	const shortIndex = fromSps ? read.bits(indexBits(Math.max(sps.shortTerm.length, 1))) : -1;
	const short = fromSps
		? sps.shortTerm[shortIndex]
		: shortTermSet(read, sps.shortTerm, maxReferences, true);
	check(short, "HEVC slice short-term reference set index");
	if (fromSps) check(short.length <= maxReferences, "HEVC reference picture count");
	let used = short.reduce((sum, ref) => sum + Number(ref.used), 0);
	const identity = [
		shortIndex,
		short.length,
		...short.flatMap((ref) => [ref.delta, Number(ref.used)]),
	];
	if (sps.longTermPresent) {
		const stored = sps.longTerm.length
			? boundedUe(read, sps.longTerm.length, "slice SPS long-term reference count")
			: 0;
		const inline = boundedUe(
			read,
			maxReferences - short.length - stored,
			"slice long-term reference count",
		);
		identity.push(stored, inline);
		check(stored + inline <= read.remaining(), "HEVC slice long-term references end early");
		for (let i = 0; i < stored + inline; i++) {
			const index = i < stored ? read.bits(indexBits(sps.longTerm.length)) : -1;
			const ref =
				index >= 0
					? sps.longTerm[index]
					: { poc: read.bits(sps.pocBits), used: Boolean(read.bit()) };
			check(ref, "HEVC slice long-term reference index");
			used += Number(ref.used);
			const cycle = read.bit() ? read.ue() : -1;
			identity.push(index, ref.poc, Number(ref.used), cycle);
		}
	}
	return { used, identity };
}

function weightedPrediction(read: HevcReader, lists: number[]) {
	const lumaDenominator = boundedUe(read, 7, "luma weight denominator");
	boundedSe(read, -lumaDenominator, 7 - lumaDenominator, "chroma weight denominator");
	let flags = 0;
	for (const count of lists) {
		check(count * 2 <= read.remaining(), "HEVC slice prediction weights end early");
		const luma = Array.from({ length: count }, () => read.bit());
		const chroma = Array.from({ length: count }, () => read.bit());
		for (let i = 0; i < count; i++) {
			if (luma[i]) {
				boundedSe(read, -128, 127, "luma weight");
				boundedSe(read, -128, 127, "luma weight offset");
				flags++;
			}
			if (chroma[i]) {
				for (let component = 0; component < 2; component++) {
					boundedSe(read, -128, 127, "chroma weight");
					boundedSe(read, -512, 511, "chroma weight offset");
				}
				flags += 2;
			}
		}
	}
	check(flags <= 24, "HEVC slice prediction weight count");
}

function interPrediction(
	read: HevcReader,
	pps: Hevc["pps"],
	bSlice: boolean,
	current: number,
	mvp: number,
) {
	check(current > 0, "HEVC inter slice without reference pictures");
	const override = read.bit();
	const l0 = override ? boundedUe(read, 14, "slice L0 reference index") + 1 : pps.l0;
	const l1 = bSlice ? (override ? boundedUe(read, 14, "slice L1 reference index") + 1 : pps.l1) : 0;
	const lists = bSlice ? [l0, l1] : [l0];
	if (pps.listModification && current > 1) {
		const width = indexBits(current);
		for (const count of lists) {
			if (!read.bit()) continue;
			check(count * width <= read.remaining(), "HEVC slice reference list ends early");
			for (let i = 0; i < count; i++)
				check(read.bits(width) < current, "HEVC slice reference list index");
		}
	}
	if (bSlice) read.bit(); // L1 motion vector difference inferred zero.
	if (pps.cabacInit) read.bit();
	if (mvp) {
		const fromL0 = !bSlice || read.bit();
		const count = fromL0 ? l0 : l1;
		if (count > 1) boundedUe(read, count - 1, "collocated reference index");
	}
	if (bSlice ? pps.weightedB : pps.weightedP) weightedPrediction(read, lists);
	boundedUe(read, 4, "merge candidate count");
}

function independentSlice(read: HevcReader, config: Hevc, nalType: number, temporalId: number) {
	const { sps, pps } = config;
	check(read.bits(pps.extra) === 0, "HEVC slice reserved flags");
	const sliceType = boundedUe(read, 2, "slice type");
	check(nalType < 16 || sliceType === 2, "HEVC IRAP slice type");
	const output = pps.output ? read.bit() : 1;
	const idr = nalType === 19 || nalType === 20;
	const poc = idr ? 0 : read.bits(sps.pocBits);
	const refs = idr ? { identity: [], used: 0 } : pictureReferences(read, sps, temporalId);
	// H.265 §8.3.2: Main 10 has no current-picture reference extension, so a CRA
	// or BLA must have NumPicTotalCurr = 0. Unused references may still be listed.
	if (nalType >= 16 && !idr) check(refs.used === 0, "HEVC CRA or BLA uses references");
	const mvp = !idr && sps.temporalMvp ? read.bit() : 0;
	const sao = sps.sao ? read.bits(2) : 0;
	if (sliceType !== 2) interPrediction(read, pps, sliceType === 0, refs.used, mvp);
	boundedSe(read, -12 - pps.qp, 51 - pps.qp, "slice quantization parameter");
	if (pps.chromaQp) {
		boundedSe(read, Math.max(-12, -12 - pps.cb), Math.min(12, 12 - pps.cb), "slice Cb offset");
		boundedSe(read, Math.max(-12, -12 - pps.cr), Math.min(12, 12 - pps.cr), "slice Cr offset");
	}
	let deblockDisabled = pps.deblockDisabled;
	if (pps.deblockOverride && read.bit()) {
		deblockDisabled = read.bit();
		if (!deblockDisabled) {
			boundedSe(read, -6, 6, "slice deblocking beta");
			boundedSe(read, -6, 6, "slice deblocking tc");
		}
	}
	if (pps.loopFilter && (sao || !deblockDisabled)) read.bit();
	return { sliceType, picture: { poc, output, mvp, references: refs.identity } };
}

/** H.265 §7.3.6.1. Parse the bounded header through byte alignment, then skip CABAC data. */
export function readHevcSlice(
	prefix: Buffer,
	length: number,
	config: Hevc,
	nalType: number,
	temporalId: number,
	firstPicture?: Picture,
) {
	const { pps, sps } = config;
	const read = hevcSliceBits(prefix, length);
	const first = Boolean(read.bit());
	check(first === !firstPicture, "HEVC first slice");
	const noPriorOutput = nalType >= 16 ? read.bit() : 0;
	check(read.ue() === pps.id, "HEVC slice references a different PPS");
	const dependent = !first && pps.dependent && read.bit();
	const blocks = sps.rows * sps.columns;
	const address = first ? 0 : read.bits(indexBits(blocks));
	check((first || address > 0) && address < blocks, "HEVC slice segment address");
	const independent = dependent ? undefined : independentSlice(read, config, nalType, temporalId);
	const picture = independent?.picture ?? firstPicture;
	check(picture, "HEVC dependent slice without an independent slice");
	let entryBytes = 0;
	let entryPoints = 0;
	if (pps.wavefront) {
		const rowsLeft = sps.rows - 1 - Math.floor(address / sps.columns);
		entryPoints = boundedUe(read, rowsLeft, "slice entry point count");
		if (entryPoints) {
			const width = boundedUe(read, 31, "slice entry point width") + 1;
			check(entryPoints * width <= read.remaining(), "HEVC slice entry points end early");
			for (let i = 0; i < entryPoints; i++) entryBytes += read.bits(width) + 1;
		}
	}
	if (pps.sliceExtension) {
		const count = boundedUe(read, 256, "slice header extension length");
		check(count * 8 <= read.remaining(), "HEVC slice header extension ends early");
		for (let i = 0; i < count; i++) read.bits(8);
	}
	hevcAlignment(read, false);
	check(
		read.consumed() + entryBytes < length,
		"HEVC slice has missing coded data or entry points overrun",
	);
	return { picture, address, noPriorOutput, entryPoints, sliceType: independent?.sliceType };
}
