import { readFileSync } from "node:fs";
import { join } from "node:path";
import { box, payload, replaceBox, rewrite, setField, topLevelBox } from "./mp4-boxes";

// Authored for M1, FFmpeg 9.1:
// ffmpeg -f lavfi -i testsrc2=size=854x480:rate=24 -t 4 -an -c:v libx264 -threads 2
//   -pix_fmt yuv420p -crf 35 -movflags +faststart tests/fixtures/video/m1-video-only.mp4
export const m1ClipPath = join(import.meta.dir, "m1-video-only.mp4");
// Same FFmpeg 9.1 command with
// -x264-params slices=3:nal-hrd=vbr:vbv-maxrate=1000:vbv-bufsize=1000:pic-struct=1.
// Swap the first two length-prefixed NALs in the first sample in place so the
// buffering period comes before x264's user data, as required by H.264 §7.4.1.2.3.
export const m1MultislicePath = join(import.meta.dir, "m1-multislice.mp4");
// FFmpeg 9.1: ffmpeg -f lavfi -i color=black:size=854x480:rate=24 -t 4 -an
//   -c:v libx264 -threads 1 -pix_fmt yuv420p -crf 35 -flags +ilme+ildct
//   -x264-params tff=1 -movflags +faststart tests/fixtures/video/m1-mbaff.mp4
// Set pic_struct to 4 in the 42 picture timing SEIs with pic_struct 3:
// each coded frame has delta_pic_order_cnt_bottom -1 (H.264 §D.2.3,
// Table D-1, POC type 0). The fixture retains the encoder's coded slices.
export const m1MbaffPath = join(import.meta.dir, "m1-mbaff.mp4");
// FFmpeg 9.1: ffmpeg -f lavfi -i color=black:size=854x480:rate=24 -t 4 -an
//   -c:v libx264 -threads 1 -pix_fmt yuv420p -profile:v main -crf 35
//   -x264-params cabac=0 -movflags +faststart tests/fixtures/video/m1-main-cavlc.mp4
// Set cabac=1 for the Main CABAC companion.
export const m1MainCavlcPath = join(import.meta.dir, "m1-main-cavlc.mp4");
export const m1MainCabacPath = join(import.meta.dir, "m1-main-cabac.mp4");
export const m1Clip = () => readFileSync(m1ClipPath);
export const trak = "moov/trak";
export const mdia = `${trak}/mdia`;
export const stbl = `${mdia}/minf/stbl`;
export const avc1 = `${stbl}/stsd/avc1`;

export function words(...values: number[]) {
	const out = Buffer.alloc(values.length * 4);
	for (const [i, value] of values.entries()) out.writeUInt32BE(value, i * 4);
	return out;
}

export const nal = (unit: Buffer) => Buffer.concat([words(unit.length), unit]);

/** Read the four-byte length-prefixed units from a fixture sample. */
export function sampleNals(sample: Buffer) {
	const units: Buffer[] = [];
	for (let at = 0; at < sample.length; ) {
		const end = at + 4 + sample.readUInt32BE(at);
		units.push(sample.subarray(at, end));
		at = end;
	}
	return units;
}

/** The committed clip has one chunk and an explicit size per sample. */
export function fixtureSamples(bytes = m1Clip()): Buffer[] {
	const media = payload(bytes, "mdat");
	const sizes = payload(bytes, `${stbl}/stsz`);
	let at = 0;
	return Array.from({ length: sizes.readUInt32BE(8) }, (_, i) => {
		const start = at;
		at += sizes.readUInt32BE(12 + i * 4);
		return media.subarray(start, at);
	});
}

/** Lay out synthetic sample tables without allocating the media payload. */
export function fixtureLayout({
	source = m1Clip(),
	sizes,
	chunkCounts,
	fixed = false,
	wide = false,
	gap = 0,
	fullTables = false,
	movieBytes,
}: {
	source?: Buffer;
	sizes: number[];
	chunkCounts: number[];
	fixed?: boolean;
	wide?: boolean;
	gap?: number;
	fullTables?: boolean;
	movieBytes?: number;
}) {
	const count = sizes.length;
	const offsets = Buffer.alloc(8 + chunkCounts.length * (wide ? 8 : 4));
	offsets.writeUInt32BE(chunkCounts.length, 4);
	const rows = chunkCounts.flatMap((samples, i) =>
		!fullTables && i && samples === chunkCounts[i - 1] ? [] : [i + 1, samples, 1],
	);
	source = rewrite(source, `${stbl}/stsz`, () =>
		words(0, fixed ? sizes[0] : 0, count, ...(fixed ? [] : sizes)),
	);
	source = rewrite(source, `${stbl}/stsc`, () => words(0, rows.length / 3, ...rows));
	// Install the new offsets last, so the existing fixture helper can relocate its old stco.
	if (fullTables) {
		const indices = Array.from({ length: count }, (_, i) => i + 1);
		const descriptions = Buffer.alloc(count * 6);
		for (let i = 0; i < count; i++) descriptions.writeUInt32BE(2, i * 6);
		// The all-IDR seed has neither composition offsets nor an explicit sync table.
		source = rewrite(source, `${stbl}/stts`, () =>
			words(0, count, ...indices.flatMap(() => [1, 200])),
		);
		source = rewrite(source, stbl, (data) =>
			Buffer.concat([
				data,
				box("ctts", words(0, count, ...indices.flatMap(() => [1, 0]))),
				box("stss", words(0, count, ...indices)),
				box("sdtp", words(0), Buffer.alloc(count)),
				box("sgpd", words(0x02000000), Buffer.from("roll"), words(0, 1, count), descriptions),
				box(
					"sbgp",
					words(0x01000000),
					Buffer.from("roll"),
					words(0, count, ...indices.flatMap((i) => [1, i])),
				),
			]),
		);
		source = setField(source, "moov/mvhd", 16, 15_000);
		source = setField(source, `${trak}/tkhd`, 20, 15_000);
		source = setField(source, `${trak}/edts/elst`, 8, 15_000);
		source = setField(source, `${trak}/edts/elst`, 12, 0);
		source = setField(source, `${mdia}/mdhd`, 16, 180_000);
	}
	const offsetType = wide ? "co64" : "stco";
	const ftyp = topLevelBox(source, "ftyp");
	source = replaceBox(source, `${stbl}/stco`, box(offsetType, offsets));
	let moov = topLevelBox(source, "moov");
	if (movieBytes)
		moov = rewrite(moov, "moov", (bytes) =>
			Buffer.concat([bytes, box("free", Buffer.alloc(movieBytes - moov.length - 8))]),
		);
	let position = ftyp.length + moov.length + 8;
	let i = 0;
	for (const [chunk, samples] of chunkCounts.entries()) {
		position += gap;
		if (wide) offsets.writeBigUInt64BE(BigInt(position), 8 + chunk * 8);
		else offsets.writeUInt32BE(position, 8 + chunk * 4);
		for (let j = 0; j < samples; j++) position += sizes[i++];
	}
	moov = replaceBox(moov, `${stbl}/${offsetType}`, box(offsetType, offsets));
	return { ftyp, moov, mediaBytes: position - ftyp.length - moov.length - 8 };
}

export function clipWithSamples(
	samples: Buffer[],
	options: { source?: Buffer; wide?: boolean; fixed?: boolean } = {},
) {
	const chunkCounts = [2, samples.length - 2];
	const mark = Buffer.from("M1-unreferenced-media");
	const { ftyp, moov } = fixtureLayout({
		sizes: samples.map((sample) => sample.length),
		chunkCounts,
		gap: mark.length,
		...options,
	});
	const media = box("mdat", mark, ...samples.slice(0, 2), mark, ...samples.slice(2));
	return Buffer.concat([ftyp, moov, media]);
}
