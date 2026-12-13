import type { FileHandle } from "node:fs/promises";
import { check } from "./errors";
import type { Hevc } from "./hevc-config";
import { checkHevcSei, hevcNalHeader } from "./hevc-nal";
import { readHevcSlice } from "./hevc-slice";
import type { ParsedMovie } from "./mp4";
import { readInto } from "./positional-io";

const nalCountLimit = 64;
const seiBytesLimit = 4 * 1024;
const sliceHeaderLimit = 4 * 1024;
const readWindowBytes = Math.max(seiBytesLimit, sliceHeaderLimit);
type ReadAt = (at: number, length: number) => Promise<Buffer>;
type Track = ParsedMovie["tracks"][number];

async function checkAccessUnit(read: ReadAt, start: number, end: number, config: Hevc) {
	// Most adjacent NAL headers and SEI bodies fit together in one bounded positional read.
	let at = start;
	let windowStart = start;
	let window: Buffer | undefined;
	function refill() {
		windowStart = at;
		return read(at, Math.min(end - at, readWindowBytes));
	}
	let count = 0;
	let seiBytes = 0;
	let primary: ReturnType<typeof readHevcSlice> | undefined;
	let firstHeader: ReturnType<typeof hevcNalHeader> | undefined;
	let inter = false;
	let lastAddress = -1;
	let lastEntryPoints = 0;
	let aud: number | undefined;
	let audTemporal: number | undefined;
	let minPrefixTemporal = config.sps.sublayers;
	let suffix = false;
	while (at < end) {
		check(++count <= nalCountLimit, "HEVC access unit NAL count");
		check(end - at >= 7, "HEVC sample NAL length");
		if (!window || at + 6 > windowStart + window.length) window = await refill();
		const offset = at - windowStart;
		const length = window.readUInt32BE(offset);
		check(length >= 3 && length <= end - at - 4, "HEVC sample NAL length");
		at += 6;
		const nal = hevcNalHeader(window.subarray(offset + 4, offset + 6), config.sps.sublayers);
		const { type, temporalId } = nal;
		const payloadLength = length - 2;
		const irap = type >= 16 && type <= 21;
		if (type <= 9 || irap) {
			check(!suffix, "HEVC coded slice after suffix SEI");
			check(!irap || temporalId === 0, "HEVC IRAP temporal ID");
			check(
				(type !== 2 && type !== 3 && type !== 4 && type !== 5) || temporalId > 0,
				"HEVC switching picture temporal ID",
			);
			check(
				!config.sps.nested || !temporalId || type === 2 || type === 3 || (type >= 6 && type <= 9),
				"HEVC nested picture temporal ID",
			);
			if (firstHeader)
				check(
					type === firstHeader.type && temporalId === firstHeader.temporalId,
					"HEVC slice NAL picture identity",
				);
			const prefix = Math.min(payloadLength, sliceHeaderLimit);
			if (at + prefix > windowStart + window.length) window = await refill();
			const slice = readHevcSlice(
				window.subarray(at - windowStart, at - windowStart + prefix),
				payloadLength,
				config,
				type,
				temporalId,
				primary?.picture,
			);
			check(slice.address > lastAddress, "HEVC slice segment order");
			inter ||= slice.sliceType === 0 || slice.sliceType === 1;
			if (config.pps.wavefront && lastAddress >= 0) {
				const columns = config.sps.columns;
				const rowCount =
					Math.floor((slice.address - 1) / columns) - Math.floor(lastAddress / columns);
				check(
					lastEntryPoints === rowCount,
					"HEVC slice entry points disagree with slice addresses",
				);
			}
			lastAddress = slice.address;
			lastEntryPoints = slice.entryPoints;
			if (slice.sliceType !== undefined && aud !== undefined)
				check(slice.sliceType >= 2 - aud, "HEVC access unit delimiter picture type");
			if (primary) {
				const first = primary.picture;
				const { picture } = slice;
				check(
					slice.noPriorOutput === primary.noPriorOutput &&
						picture.output === first.output &&
						picture.mvp === first.mvp &&
						picture.poc === first.poc &&
						picture.references.length === first.references.length &&
						picture.references.every((value, i) => value === first.references[i]),
					"HEVC slice picture identity",
				);
			} else {
				check(
					(audTemporal === undefined || audTemporal === temporalId) &&
						minPrefixTemporal >= temporalId,
					"HEVC access unit non-VCL temporal ID",
				);
				primary = slice;
				firstHeader = nal;
			}
		} else if (type === 35) {
			check(count === 1 && payloadLength === 1, "HEVC access unit delimiter order or size");
			// A leading AUD fits in the initial window.
			const value = window[at - windowStart];
			aud = value >> 5;
			audTemporal = temporalId;
			check(aud <= 2 && (value & 31) === 16, "HEVC access unit delimiter framing");
		} else if (type === 39 || type === 40) {
			const prefix = type === 39;
			check(prefix === !primary, "HEVC SEI NAL placement");
			if (prefix) minPrefixTemporal = Math.min(minPrefixTemporal, temporalId);
			else
				check(firstHeader && temporalId >= firstHeader.temporalId, "HEVC suffix SEI temporal ID");
			suffix ||= !prefix;
			seiBytes += length;
			check(seiBytes <= seiBytesLimit, "HEVC access unit SEI byte limit");
			if (at + payloadLength > windowStart + window.length) window = await refill();
			checkHevcSei(
				window.subarray(at - windowStart, at - windowStart + payloadLength),
				prefix,
				false,
			);
		} else {
			check(false, "HEVC unsupported NAL type");
		}
		at += payloadLength;
	}
	check(firstHeader, "HEVC access unit has no coded picture");
	if (config.pps.wavefront) {
		const rowsLeft = config.sps.rows - 1 - Math.floor(lastAddress / config.sps.columns);
		check(lastEntryPoints === rowsLeft, "HEVC final slice entry points disagree with picture size");
	}
	return { type: firstHeader.type, inter };
}

/** ISO/IEC 14496-12 §8.6.4.3: zero means unknown for either declaration. */
function checkSampleDependency(flags: number, type: number, inter: boolean) {
	const radl = type === 6 || type === 7;
	const rasl = type === 8 || type === 9;
	const leadingFlag = flags >> 6;
	const dependsOn = (flags >> 4) & 3;
	// ISO leading values: 2 for non-leading pictures, 3 for RADL, 1 for RASL.
	const expectedLeading = rasl ? 1 : radl ? 3 : 2;
	check(leadingFlag === 0 || leadingFlag === expectedLeading, "HEVC sample leading flag");
	check(
		dependsOn === 0 || (dependsOn === 1 ? inter : !inter && !rasl && !radl),
		"HEVC sample dependency flag",
	);
}

/** Scan within the sample spans already checked against mdat, using only bounded reads. */
export async function checkHevcTrack(
	file: FileHandle,
	track: Track,
	config: Hevc,
	checkDeadline?: () => void,
) {
	const window = Buffer.allocUnsafe(readWindowBytes);
	const read: ReadAt = (at, length) =>
		readInto(file, at, window.subarray(0, length), checkDeadline);
	let randomAccess: { type: number; sync: boolean; rasl: boolean; leading: boolean } | undefined;
	const finishLeading = () => {
		if (!randomAccess?.leading) return;
		// ISO/IEC 14496-15 §8.4.3: a CRA or BLA with associated RASL is not a sync sample.
		check(
			randomAccess.sync !== randomAccess.rasl,
			"HEVC sync sample disagrees with leading pictures",
		);
		randomAccess.leading = false;
	};
	for (const chunk of track.chunks) {
		let at = chunk.start;
		for (let i = 0; i < chunk.count; i++) {
			const index = chunk.firstSample + i;
			const end = at + track.sampleSizes[index];
			const sync = track.sync?.has(index + 1) ?? true;
			const { type, inter } = await checkAccessUnit(read, at, end, config);
			if (track.sampleDependencies)
				checkSampleDependency(track.sampleDependencies[index], type, inter);
			const irap = type >= 16;
			check(index !== 0 || irap, "HEVC track must start at a random access picture");
			if (irap) {
				finishLeading();
				randomAccess = { type, sync, rasl: false, leading: true };
			} else {
				check(!sync, "HEVC sync sample disagrees with coded picture");
				if (type >= 6) {
					check(randomAccess?.leading, "HEVC leading picture order");
					if (type >= 8) {
						check(
							randomAccess.type === 16 || randomAccess.type === 21,
							"HEVC RASL without an associated CRA or BLA",
						);
						randomAccess.rasl = true;
					} else
						check(
							randomAccess.type !== 18 && randomAccess.type !== 20,
							"HEVC RADL after a no-leading-picture access point",
						);
				} else finishLeading();
			}
			at = end;
		}
	}
	finishLeading();
}
