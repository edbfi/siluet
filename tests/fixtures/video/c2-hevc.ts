import { readFileSync } from "node:fs";
import { join } from "node:path";
import { box, payload, replaceBox, rewrite } from "./mp4-boxes";
import { type BoundOverride, writeRepeatedVideoClip } from "./text-frame-mp4";

export const c2SampleTable = "moov/trak/mdia/minf/stbl";
export const c2Entry = `${c2SampleTable}/stsd/hvc1`;
export const c2Configuration = `${c2Entry}/hvcC`;

/**
 * Authored from a solid field and a colored rectangle in FFmpeg. x265 Main 10,
 * Main tier Level 4, ultrafast, info=0, two untiled slices per frame. The HLG
 * variant drops x265's automatic alternative-transfer SEI, retaining HLG VUI.
 */
export function c2Hevc(colour: "bt709" | "hlg" = "bt709") {
	return readFileSync(join(import.meta.dir, `c2-main10-${colour}.mp4`));
}

/** x265 with open-gop=1, keyint=24 and four B-frames, with the muxer's original sync table. */
export function c2OpenGop() {
	return readFileSync(join(import.meta.dir, "c2-main10-open-gop.mp4"));
}

/**
 * Authored x265 closed GOP with radl=2, keyint=24 and two untiled slices per frame.
 * The second leading picture keeps its RADL order count and uses the IDR's two intra slices.
 */
export function c2Radl() {
	return readFileSync(join(import.meta.dir, "c2-main10-radl.mp4"));
}

export function prefixSei(payloadBytes = 2237, withEscape = false) {
	const payload = Buffer.alloc(payloadBytes, 0x55);
	if (withEscape) payload.set([0, 0, 1], 0);
	const size = Buffer.alloc(Math.floor(payloadBytes / 255) + 1, 255);
	size[size.length - 1] = payloadBytes % 255;
	const rbsp = Buffer.concat([Buffer.from([5]), size, payload, Buffer.from([0x80])]);
	const nal = [78, 1];
	let zeros = 0;
	for (const byte of rbsp) {
		if (zeros === 2 && byte <= 3) {
			nal.push(3);
			zeros = 0;
		}
		nal.push(byte);
		zeros = byte === 0 ? zeros + 1 : 0;
	}
	return Buffer.from(nal);
}

export function addC2PrefixSei(bytes: Buffer, nal = prefixSei()) {
	return rewrite(bytes, c2Configuration, (data) => {
		data[22]++;
		const array = Buffer.from([39, 0, 1, 0, 0]);
		array.writeUInt16BE(nal.length, 3);
		return Buffer.concat([data, array, nal]);
	});
}

/** Split a declared configuration into the fixed header and each serialized array. */
export function changeC2Arrays(
	bytes: Buffer,
	edit: (header: Buffer, arrays: Buffer[]) => Buffer[],
) {
	return rewrite(bytes, c2Configuration, (data) => {
		const header = data.subarray(0, 23);
		const arrays: Buffer[] = [];
		for (let at = header.length; at < data.length; ) {
			const length = 5 + data.readUInt16BE(at + 3);
			arrays.push(data.subarray(at, at + length));
			at += length;
		}
		return Buffer.concat([header, ...edit(header, arrays)]);
	});
}

/** These authored fixtures place all video samples in one chunk starting at mdat's payload. */
export function changeFirstC2Sample(bytes: Buffer, change: (nals: Buffer[]) => Buffer[]) {
	const sizes = `${c2SampleTable}/stsz`;
	const data = payload(bytes, "mdat");
	const first = payload(bytes, sizes).readUInt32BE(12);
	const nals: Buffer[] = [];
	for (let at = 0; at < first; ) {
		const length = data.readUInt32BE(at);
		nals.push(data.subarray(at + 4, at + 4 + length));
		at += 4 + length;
	}
	const firstSample = Buffer.concat(
		change(nals).flatMap((nal) => {
			const length = Buffer.alloc(4);
			length.writeUInt32BE(nal.length);
			return [length, nal];
		}),
	);
	const changed = replaceBox(bytes, "mdat", box("mdat", firstSample, data.subarray(first)));
	return rewrite(changed, sizes, (table) => {
		table.writeUInt32BE(firstSample.length, 12);
		return table;
	});
}

/**
 * Repeat a one-second closed x265 Main 10 Level 4.1 GOP (keyint=60, scenecut=0,
 * bframes=0) with AAC-LC and maximum NAL and SEI loads.
 */
export function writeC2BoundClip(path: string, overrides: BoundOverride = {}) {
	const source = addC2PrefixSei(readFileSync(join(import.meta.dir, "c2-main10-60.mp4")));
	const nals = [...Array<Buffer>(61).fill(prefixSei(16)), prefixSei(2800)];
	// Together with the two coded slices these fill both the NAL count and SEI byte budgets.
	const samplePrefix = Buffer.concat(
		nals.flatMap((nal) => {
			const size = Buffer.alloc(4);
			size.writeUInt32BE(nal.length);
			return [size, nal];
		}),
	);
	return writeRepeatedVideoClip(
		path,
		source,
		{ width: 1920, height: 1080, seconds: 31, fps: 60 },
		overrides,
		samplePrefix,
	);
}
