import { expect, test } from "bun:test";
import { browserRSS, common, invocation, metadata } from "../../tests/fixtures/video/wide-journey";
import { wideClips, wideMixedPins } from "../../tests/fixtures/video/wide-preview";
import figures from "../gallery/h3-figures.json";
import { checkWideJourney, wideCases } from "./wide-measurement";
import { wideCeilingsMiB } from "./wide-memory";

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
for (const mode of ["ordinary", "landscape", "portrait"] as const) {
	const ordinary = mode === "ordinary";
	const images = figures.production.images.map((image) => ({ ...image, ...timing }));
	const videos = wideMixedPins[mode].map((sha256: string, i) => ({
		sha256,
		size: (ordinary || i === 0 ? 64 : 512) * mib,
		verified: ordinary || i === 0,
		unknownLength: true,
		...timing,
	}));
	const [journey] = wideCases("firefox").filter(
		(j) => j.prefix === "wide-mixed" && j.mode === mode,
	);
	const serverPeakBytes = wideCeilingsMiB[`mixed.${mode}.server`] * mib;
	const offlinePeakBytes = wideCeilingsMiB[`mixed.${mode}.offline`] * mib;
	const peakBytes = wideCeilingsMiB[`mixed.${mode}.browser`] * mib;
	const sample = {
		...common,
		browserName: "firefox",
		browserRSS: { ...browserRSS, peakBytes },
		decoder: { baseline: "probably", wide: "probably" },
		journey: journey.title,
		build: ordinary ? "shared-control" : "shared-video",
		mode,
		fixture: ordinary ? fixture : { ...fixture, ...wideClips[mode === "landscape" ? 1 : 2] },
		calls: { submits: 4, status: 4, downloads: 4, balance: 9 },
		images,
		videos,
		playback: presented,
		viewing: ordinary ? [presented, presented] : [presented],
		clipBytes: figures.clipBytes,
		clipSha256: figures.clipSha256,
		exportBytes: figures.exportBytes,
		exportSha256: figures.exportSha256,
		heldBytes: [10, 20, 30],
		imagesAtD6: [10, 20],
		exportAtD6: 20,
		exportAtVerify: 20,
		exportAtCapture: ordinary ? null : 20,
		readAtPreview: 64 * 1024,
		originalBytes: figures.exportBytes,
		tileBytes: 256 * 1024,
		type: "image/webp",
		dimensions: [640, 480],
		exportMs: 10,
		mixedMs: 10,
		offlineMs: 20,
		unit: 1024,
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
			{ heldBytes: [10, 20, videos[0].size] },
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
