import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	avc1,
	fixtureLayout,
	fixtureSamples,
	m1Clip,
	mdia,
	stbl,
	trak,
	words,
} from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import {
	m2Clip,
	trimmedLowRateClip,
	unsupportedAacClip,
} from "../../../../../tests/fixtures/video/m2-mp4";
import {
	appendChild,
	box,
	replaceBox,
	retimeClip,
	rewrite,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { extensionTotals } from "../../../shared/video-studio/seedance-extension";
import { prepareMp4 } from "./prepare-mp4";
import { verifyVideoFile } from "./verify-video";

const editions = ["seedance-2-5", "seedance-2-5-flash"] as const;
const movie = "moov/mvhd";
const header = `${trak}/tkhd`;
const edit = `${trak}/edts/elst`;
const audio = "moov/trak#1";
const pasp = `${avc1}/pasp`;
const ratio = (numerator: number, denominator = 1) => ({
	numerator: String(numerator),
	denominator: String(denominator),
});
let directory: string;
let source: string;
let cleanedPath: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "extension-"));
	source = join(directory, "source.mp4");
	cleanedPath = join(directory, "copy.mp4");
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

async function measure(
	bytes: Buffer,
	duration: number,
	counted: ReturnType<typeof ratio> & { longer?: true },
	displayRatio = ratio(427, 240),
	minimum?: number,
) {
	await Bun.write(source, bytes);
	for (const model of editions) {
		const expected = { duration, extension: { model, counted, displayRatio } };
		const original = await prepareMp4(source, { extension: model });
		expect(original).toMatchObject({ ...expected, bytes: bytes.length });
		expect(original).not.toHaveProperty("miniDuration");
		const cleaned = await prepareMp4(source, { extension: model, cleanedPath });
		expect(cleaned).toMatchObject(expected);
		if (minimum !== undefined)
			for (const result of [original, cleaned])
				expect(extensionTotals(result.extension?.counted)?.minimum).toBe(minimum);
		expect(
			await verifyVideoFile(cleanedPath, {
				kind: "mp4-input",
				layout: "cleaned",
				extension: model,
			}),
		).toMatchObject(expected);
		const copy = await readFile(cleanedPath);
		expect(copy.includes("x264")).toBe(false);
		expect(copy.includes("Lavc")).toBe(false);
		await rm(cleanedPath);
	}
	expect((await readFile(source)).equals(bytes)).toBe(true);
}

async function refuse(bytes: Buffer, detail: string) {
	await Bun.write(source, bytes);
	for (const extension of editions) {
		await expect(prepareMp4(source, { extension })).rejects.toThrow(detail);
		await expect(prepareMp4(source, { extension, cleanedPath })).rejects.toThrow(detail);
	}
	await expect(stat(cleanedPath)).rejects.toThrow("ENOENT");
}

test("both extension profiles prepare AAC-LC and preserve independent edit and Mini rules", async () => {
	const bytes = m2Clip();
	await measure(bytes, 4, ratio(4), undefined, 5);
	await expect(prepareMp4(source, { flash: true })).rejects.toThrow("one video track");
	expect(await prepareMp4(source, { audio: true })).not.toHaveProperty("extension");
	expect(await prepareMp4(source, { audio: true, mini: true })).toMatchObject({
		miniDuration: ratio(4),
	});
	await refuse(unsupportedAacClip(), "AAC");
});

test("both extensions count all of a short edit and reject a tick beyond the M3 aggregate", async () => {
	const bytes = trimmedLowRateClip();
	await measure(bytes, 2, { ...ratio(15), longer: true });
	const more = setField(
		setField(bytes, `${audio}/mdia/mdhd`, 16, 120001),
		`${audio}/mdia/minf/stbl/stts`,
		20,
		193,
	);
	await refuse(more, "extension source duration");
	expect(await prepareMp4(source, { audio: true, mini: true })).toMatchObject({
		miniDuration: { ...ratio(120001, 8000), longer: true },
	});
});

test("the presented, media and movie timelines each need two seconds, even without edits", async () => {
	const bytes = retimeClip(m1Clip(), 1, 2);
	await measure(bytes, 2, ratio(2));
	for (const options of [{ audio: true }, { flash: true }] as const)
		await expect(prepareMp4(source, options)).rejects.toThrow("movie duration");
	await refuse(setField(bytes, movie, 16, 3999), "movie duration");
	await refuse(setField(bytes, edit, 8, 3999), "presented duration");
	await refuse(setField(bytes, `${mdia}/mdhd`, 12, 24577), "media duration");
	const raw = replaceBox(bytes, `${trak}/edts`, null);
	await refuse(
		rewrite(raw, `${stbl}/ctts`, () => words(1 << 24, 2, 95, 0, 1, 0xffffffff)),
		"presented duration",
	);
});

test("the source includes hidden video, movie rounding and unedited composition offsets", async () => {
	const trimmed = setField(setField(m1Clip(), movie, 16, 2000), edit, 8, 2000);
	await measure(setField(trimmed, `${mdia}/mdhd`, 12, 12289), 2, {
		...ratio(49152, 12289),
		longer: true,
	});
	await measure(setField(m1Clip(), movie, 16, 4001), 4, { ...ratio(4001, 1000), longer: true });
	const raw = replaceBox(m1Clip(), `${trak}/edts`, null);
	await measure(
		rewrite(raw, `${stbl}/ctts`, () => words(0, 1, 96, 1)),
		49153 / 12288,
		ratio(49153, 12288),
	);
});

test("only D6-verified priming can reduce the audio count, and presentation still counts", async () => {
	let bytes = setField(m2Clip(), movie, 16, 96000);
	bytes = setField(bytes, edit, 8, 96000);
	bytes = setField(bytes, `${mdia}/mdhd`, 12, 24576);
	await measure(bytes, 2, { ...ratio(758, 375), longer: true });
	const primed = setField(bytes, `${audio}/mdia/mdhd`, 16, 96000);
	await measure(primed, 2, ratio(2));
	await measure(
		setField(primed, `${audio}/edts/elst`, 8, 96001),
		96001 / 48000,
		ratio(96001, 48000),
	);
	await refuse(setField(primed, `${audio}/edts/elst`, 12, 1023), "stts duration");
});

test("15 seconds admits all 900 frames, with no extra tick for any video timeline", async () => {
	const anchor = await readFile(budgetAnchorPath);
	const pair = fixtureSamples(anchor);
	const samples = Array.from({ length: 900 }, (_, i) => pair[i % 2]);
	const { ftyp, moov } = fixtureLayout({
		source: anchor,
		sizes: samples.map((s) => s.length),
		chunkCounts: [900],
		fullTables: true,
	});
	const clip = Buffer.concat([ftyp, moov, box("mdat", ...samples)]);
	await measure(clip, 15, ratio(15), undefined, 16);
	await refuse(setField(clip, movie, 16, 15001), "movie duration");
	await refuse(setField(clip, edit, 8, 15001), "presented duration");
	const over = setField(setField(clip, `${mdia}/mdhd`, 16, 180001), `${stbl}/stts`, 12, 201);
	await refuse(over, "media duration");
});

test("extension alone checks the display declarations before transfer", async () => {
	const bytes = setField(m1Clip(), pasp, 0, 3);
	await refuse(bytes, "pixel aspect ratio");
	for (const options of [{ audio: true }, { flash: true }, { audio: true, mini: true }] as const)
		expect(await prepareMp4(source, options)).not.toHaveProperty("extension");
	await refuse(setField(m1Clip(), movie, 36, 0), "mvhd display matrix");
	await refuse(setField(m1Clip(), header, 40, 0), "tkhd display matrix");
	await refuse(setField(m1Clip(), header, 0, 1), "track flags");
	await refuse(setField(m1Clip(), header, 76, 854 * 65536 + 1), "track display size");
	const aperture = (width: number, offset: number) =>
		appendChild(m1Clip(), avc1, box("clap", words(width, 1, 480, 1, offset, 1, 0, 1)));
	await measure(aperture(854, 0), 4, ratio(4));
	await refuse(aperture(855, 0), "clean aperture");
	await refuse(aperture(854, 0xffffffff), "clean aperture");
});

// Synthetic geometry declarations on the M1 sample tables. Keep its High profile,
// frame numbering and picture order fields for the bounded slice-header walk.
function declared(width: number, height: number, ...aspects: string[]) {
	const ue = (n: number) => {
		const bits = (n + 1).toString(2);
		return bits.padStart(bits.length * 2 - 1, "0");
	};
	const sets = aspects.map((aspect, id) => {
		const size = ue(width / 16 - 1) + ue(height / 16 - 1);
		const vui = aspect ? `11${aspect}00000000` : "0";
		const bits = `${ue(id)}010110011${ue(2)}${ue(4)}0${size}110${vui}1`;
		const bytes = [0x67, 100, 0, 40];
		for (let i = 0; i < bits.length; i += 8) {
			const byte = Number.parseInt(bits.slice(i, i + 8).padEnd(8, "0"), 2);
			if (byte <= 3 && bytes.at(-1) === 0 && bytes.at(-2) === 0) bytes.push(3);
			bytes.push(byte);
		}
		return Buffer.of(0, bytes.length, ...bytes);
	});
	let file = rewrite(m1Clip(), `${avc1}/avcC`, (data) =>
		Buffer.concat([
			Buffer.of(1, 100, 0, 40, 255, 224 + sets.length),
			...sets,
			data.subarray(8 + data.readUInt16BE(6)),
		]),
	);
	file = setField(setField(file, avc1, 24, width, 2), avc1, 26, height, 2);
	file = setField(setField(file, header, 76, width * 65536), header, 80, height * 65536);
	return replaceBox(file, pasp, null);
}

test("both endpoints fit, and 1280 × 720 with 3:1 spacing displays at 16:3", async () => {
	await measure(declared(1280, 512, ""), 4, ratio(4), ratio(5, 2));
	await measure(declared(512, 1280, "00000001"), 4, ratio(4), ratio(2, 5));
	const wide = declared(1280, 720, "");
	await refuse(appendChild(wide, avc1, box("pasp", words(3, 1))), "display ratio");
	await refuse(declared(1280, 720, "1111111100000000000000110000000000000001"), "display ratio");
	await refuse(declared(1280, 720, "00000001", "00001110"), "pixel aspect ratio");
	await refuse(declared(1280, 720, "10000000"), "pixel aspect ratio");
	await refuse(
		declared(1280, 720, "1111111100000000000000000000000000000001"),
		"pixel aspect ratio",
	);
});

test("consistent non-square pixels, fractional aperture and track aspect flag", async () => {
	// Table E-1 idc 14 is 4:3. 960 × 720 samples display at 16:9.
	let file = declared(960, 720, "00001110");
	file = appendChild(file, avc1, box("pasp", words(8, 6)));
	file = appendChild(file, avc1, box("clap", words(1919, 2, 5757, 8, 1, 4, 0, 1)));
	file = setField(setField(setField(file, header, 0, 11), header, 76, 16), header, 80, 9);
	await measure(file, 4, ratio(4), ratio(16, 9));
	await refuse(setField(file, header, 80, 10), "track display size");
});

test("the extension measurement cannot be combined with Mini or the Flash edit", async () => {
	await Bun.write(source, m1Clip());
	for (const extension of editions) {
		for (const options of [{ mini: true }, { flash: true }] as const)
			await expect(prepareMp4(source, { extension, ...options })).rejects.toThrow(
				"extension input profile",
			);
	}
});

test("a clean aperture cannot hide a 16:3 sequence", async () => {
	const file = appendChild(declared(1280, 720, ""), avc1, box("pasp", words(3, 1)));
	// With a 1/3-width aperture the track size agrees only after the extra crop.
	await refuse(
		appendChild(file, avc1, box("clap", words(1280, 3, 720, 1, 0, 1, 0, 1))),
		"display ratio",
	);
});

test("3.999 seconds can extend to four on both editions with either cleaning setting", async () => {
	await measure(retimeClip(m1Clip(), 3999, 4000), 3.999, ratio(3999, 1000), undefined, 4);
});
