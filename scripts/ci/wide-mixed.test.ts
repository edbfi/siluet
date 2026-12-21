import { expect, test } from "bun:test";
import { pairJpegPins } from "../../tests/fixtures/video/pair-jpegs";
import { browserRSS, common, invocation, metadata } from "../../tests/fixtures/video/wide-journey";
import { wideClips, wideMixedPins } from "../../tests/fixtures/video/wide-preview";
import figures from "../gallery/h3-figures.json";
import { checkWideJourney, wideCases } from "./wide-measurement";
import { pairCeilingsMiB, wideCeilingsMiB } from "./wide-memory";

const mib = 2 ** 20;
const presented = "frame presented";
const refused = "explicit refusal";
const fixture = {
	width: 1920,
	height: 1080,
	seconds: 46,
	fps: 60,
	videoSamples: 2760,
	audioSamples: 2317,
	moovBytes: 4 * mib,
	bytes: 64 * mib,
	sha256: wideMixedPins.ordinary[0],
	encoding: {
		video: "AVC Constrained Baseline Level 4.2, 8-bit 4:2:0",
		audio: "AAC-LC, mono, 48 kHz, 960 PCM samples per access unit",
	},
};
const timing = { waitMs: 1.501, transferMs: 9 };
function mixedSample(mode: keyof typeof wideMixedPins) {
	const ordinary = mode === "ordinary";
	const videos = wideMixedPins[mode].map((sha256: string, i) => ({
		sha256,
		size: (ordinary || i === 0 ? 64 : 512) * mib,
		verified: ordinary || i === 0,
		unknownLength: true,
		...timing,
	}));
	return {
		...common,
		decoder: { baseline: "probably", wide: "probably" },
		mode,
		fixture: ordinary ? fixture : { ...fixture, ...wideClips[mode === "landscape" ? 1 : 2] },
		videos,
		playback: presented,
		viewing: ordinary ? [presented, presented] : [presented],
		clipBytes: figures.clipBytes,
		clipSha256: figures.clipSha256,
		exportBytes: figures.exportBytes,
		exportSha256: figures.exportSha256,
		exportAtD6: 20,
		exportAtVerify: 20,
		readAtPreview: 64 * 1024,
		originalBytes: figures.exportBytes,
		tileBytes: 256 * 1024,
		type: "image/webp",
		dimensions: [640, 480],
		exportMs: 10,
		mixedMs: 10,
		offlineMs: 20,
		unit: 1024,
	};
}

for (const mode of ["ordinary", "landscape", "portrait"] as const) {
	const ordinary = mode === "ordinary";
	const images = figures.production.images.map((image) => ({ ...image, ...timing }));
	const [journey] = wideCases("firefox").filter(
		(j) => j.prefix === "wide-mixed" && j.mode === mode,
	);
	const serverPeakBytes = wideCeilingsMiB[`mixed.${mode}.server`] * mib;
	const offlinePeakBytes = wideCeilingsMiB[`mixed.${mode}.offline`] * mib;
	const peakBytes = wideCeilingsMiB[`mixed.${mode}.browser`] * mib;
	const sample = {
		...mixedSample(mode),
		browserName: "firefox",
		browserRSS: { ...browserRSS, peakBytes },
		journey: journey.title,
		build: ordinary ? "shared-control" : "shared-video",
		calls: { submits: 4, status: 4, downloads: 4, balance: 9 },
		images,
		heldBytes: [10, 20, 30],
		imagesAtD6: [10, 20],
		exportAtCapture: ordinary ? null : 20,
		serverPeakBytes,
		offlinePeakBytes,
	};
	const check = (change: Record<string, unknown> = {}) =>
		checkWideJourney(
			{ ...sample, ...change },
			journey,
			{ ...metadata, browserName: "firefox" },
			invocation,
			new Set(),
		);

	test(`wide mixed ${mode} binds playback and offline viewing to decoder support`, () => {
		check();
		const refusal = { playback: refused, viewing: ordinary ? [refused, refused] : [refused] };
		check({ ...refusal, decoder: { baseline: "", wide: "" } });
		expect(() => check({ browserRSS: null })).toThrow();
		expect(() => check({ build: ordinary ? "shared-video" : "shared-control" })).toThrow();
		expect(() => check(refusal)).toThrow();
		expect(() => check({ playback: refused })).toThrow();
		expect(() => check({ viewing: refusal.viewing })).toThrow();
		expect(() => check({ viewing: ordinary ? [presented] : [presented, presented] })).toThrow();
	});

	test(`wide mixed ${mode} requires four exact unknown-length transfers within the run`, () => {
		for (const key of ["images", "videos"] as const) {
			const files = sample[key];
			expect(() => check({ [key]: files.slice(1) })).toThrow();
			for (const [i, file] of files.entries()) {
				for (const fields of [
					{ size: file.size - 1 },
					{ sha256: files[1 - i].sha256 },
					{ verified: !file.verified },
					{ unknownLength: false },
					{ waitMs: 0 },
					{ transferMs: NaN },
					{ waitMs: 1.502 },
				])
					expect(() => check({ [key]: files.with(i, { ...file, ...fields }) })).toThrow();
			}
		}
		for (const field of Object.keys(sample.calls))
			expect(() => check({ calls: { ...sample.calls, [field]: 5 } })).toThrow();
		if (ordinary)
			for (const field of Object.keys(fixture))
				expect(() => check({ fixture: { ...fixture, [field]: undefined } })).toThrow();
	});

	test(`wide mixed ${mode} requires overlapping export, held bodies and complete reads`, () => {
		for (const change of [
			{ clipBytes: sample.clipBytes - 1 },
			{ clipSha256: sample.exportSha256 },
			{ exportBytes: sample.exportBytes - 1 },
			{ exportSha256: sample.clipSha256 },
			{ heldBytes: [10, 20] },
			{ heldBytes: [10, 20, sample.videos[0].size] },
			{ heldBytes: [0, 20, 30], imagesAtD6: [0, 20] },
			{ imagesAtD6: [10, 21] },
			{ exportAtD6: 0, exportAtVerify: 0, exportAtCapture: ordinary ? null : 0 },
			{
				exportAtD6: sample.exportBytes,
				exportAtVerify: sample.exportBytes,
				exportAtCapture: ordinary ? null : sample.exportBytes,
			},
			{ exportAtVerify: 21 },
			{ exportAtCapture: ordinary ? 20 : null },
			{ exportAtCapture: 21 },
			{ readAtPreview: 0 },
			{ readAtPreview: sample.readAtPreview + 1 },
			{ originalBytes: sample.exportBytes - 1 },
			{ tileBytes: 0 },
			{ tileBytes: sample.tileBytes + 1 },
			{ type: "image/png" },
			{ dimensions: [480, 640] },
		])
			expect(() => check(change)).toThrow();
	});

	test(`wide mixed ${mode} checks timing and three independent memory limits`, () => {
		check({ unit: 1 });
		expect(() => check({ serverPeakBytes: serverPeakBytes + 1 })).toThrow(/exceeded/);
		expect(() => check({ offlinePeakBytes: offlinePeakBytes + 1 })).toThrow(/exceeded/);
		expect(() => check({ browserRSS: { ...browserRSS, peakBytes: peakBytes + 1 } })).toThrow(
			/exceeded/,
		);
		expect(() => check({ unit: 1000 })).toThrow();
		expect(() => check({ exportMs: sample.mixedMs + 1 })).toThrow();
		for (const field of ["mixedMs", "offlineMs", "exportMs", "serverPeakBytes", "offlinePeakBytes"])
			for (const value of [0, 1.1, 2 ** 53, undefined])
				expect(() => check({ [field]: value })).toThrow();
	});
}

for (const browserName of ["chromium", "firefox", "webkit"]) {
	test(`HappyWan mixed measures both pairs in each orientation on ${browserName}`, () => {
		const journeys = wideCases(browserName).filter((j) => j.prefix === "GALLERY-PAIR-MIXED");
		expect(journeys.map((j) => j.title).sort()).toEqual([
			"HappyWan mixed landscape",
			"HappyWan mixed portrait",
		]);
		for (const journey of journeys) {
			const { mode } = journey;
			expect(journey.file).toBe("pair-mixed.spec.ts");
			expect(journey.env).toEqual({ SILUET_PAIR_MIXED_TEST: "1" });
			expect(journey.title).toBe(`HappyWan mixed ${mode}`);
			const image = { ...timing, unknownLength: true };
			const images = [
				{ ...image, size: 80 * mib, sha256: pairJpegPins.maximum.sha256, verified: true },
				{ ...image, size: 512 * mib, sha256: pairJpegPins.capture.sha256, verified: false },
			];
			const heldBytes = [79 * mib, 511 * mib + 2, 63 * mib];
			const sample = {
				...mixedSample(mode),
				browserName,
				attempt: "1",
				journey: journey.title,
				build: "pair-candidate",
				calls: { submits: 2, status: 2, downloads: 4 },
				images,
				heldBytes,
				imagesAtD6: heldBytes.slice(0, 2),
				exportAtVideoSync: 20,
				exportAtJpegSync: 20,
				serverPeakBytes: pairCeilingsMiB[`pair.mixed.${mode}.server`] * mib,
				offlinePeakBytes: pairCeilingsMiB[`pair.mixed.${mode}.offline`] * mib,
				browserRSS: {
					...browserRSS,
					peakBytes: pairCeilingsMiB[`pair.mixed.${mode}.browser`] * mib,
				},
			};
			const check = (patch: object = {}) =>
				checkWideJourney(
					{ ...sample, ...patch },
					journey,
					{ ...metadata, attempt: "1", browserName },
					invocation,
					new Set(),
				);
			check();
			const refusal = {
				decoder: { baseline: "", wide: "" },
				playback: refused,
				viewing: [refused],
			};
			expect(() => check(refusal)).toThrow();
			expect(() => check({ serverPeakBytes: sample.serverPeakBytes + 1 })).toThrow(/exceeded/);
			expect(() => check({ offlinePeakBytes: sample.offlinePeakBytes + 1 })).toThrow(/exceeded/);
			expect(() =>
				check({ browserRSS: { ...browserRSS, peakBytes: sample.browserRSS.peakBytes + 1 } }),
			).toThrow(/exceeded/);
			// The malformed records exercise the same checks in every browser and orientation.
			if (browserName !== "chromium" || mode !== "landscape") continue;
			for (const patch of [
				{ build: "shared-video" },
				{ attempt: "2" },
				{ calls: { ...sample.calls, submits: 4 } },
				{ calls: { ...sample.calls, status: 4 } },
				{ calls: { ...sample.calls, downloads: 3 } },
				{ images: images.toReversed() },
				{ images: [{ ...images[0], sha256: pairJpegPins[mode].sha256 }, images[1]] },
				{ images: images.with(1, { ...images[1], unknownLength: false }) },
				{ videos: sample.videos.with(1, { ...sample.videos[1], verified: true }) },
				{ viewing: [presented, presented] },
				{ imagesAtD6: [1, 2] },
				{ exportAtD6: 21 },
				{ exportAtVideoSync: 21 },
				{ exportAtJpegSync: undefined },
				{ exportAtVerify: 21 },
				{ exportAtD6: 0, exportAtVideoSync: 0, exportAtJpegSync: 0, exportAtVerify: 0 },
				{ mixedMs: 0 },
				{ offlineMs: 0 },
				{ serverPeakBytes: 0 },
				{ offlinePeakBytes: 0 },
				{ browserRSS: { ...browserRSS, peakBytes: 0 } },
			])
				expect(() => check(patch)).toThrow();
			for (const [i, bytes] of heldBytes.entries()) {
				const changed = heldBytes.with(i, bytes - 1);
				expect(() => check({ heldBytes: changed, imagesAtD6: changed.slice(0, 2) })).toThrow();
			}
		}
	});
}
