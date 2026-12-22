import { deepStrictEqual, ok, partialDeepStrictEqual, strictEqual } from "node:assert";
import { pairJpegPins } from "../../tests/fixtures/video/pair-jpegs";
import { seedanceProClips } from "../../tests/fixtures/video/seedance-pro";
import { wideClips } from "../../tests/fixtures/video/wide-preview";
import figures from "../gallery/h3-figures.json";
import { checkWidePeak } from "./wide-memory";
import { checkWideMixed } from "./wide-mixed";
import { positiveDuration, positiveInteger } from "./wide-numbers";
import type { wideSource } from "./wide-source";

// The 11 s Pro extremes, then the 45 s and 46 s HappyWan clips.
const proClips = [seedanceProClips.landscape, seedanceProClips.portrait] as const;
type Clip = (typeof wideClips)[number] | (typeof seedanceProClips)["landscape" | "portrait"];
type Row = Record<string, unknown>;
const orientation = ({ width, height }: Clip) => (width > height ? "landscape" : "portrait");
// Every extreme carries all limits together. The 45 s clips only show that ordinary shapes play.
const extreme = ({ seconds }: Clip) => seconds !== 45;
// Samples in 60 fps video and in 960-sample AAC at 48 kHz.
const samples = {
	11: { videoSamples: 660, audioSamples: 567 },
	45: undefined,
	46: { videoSamples: 2760, audioSamples: 2317 },
};

export function wideCases(engine: string) {
	const extremes = wideClips.filter(({ seconds }) => seconds === 46);
	return [
		...[...wideClips, ...proClips].map(
			(clip) =>
				({
					file: "wide-gallery.spec.ts",
					prefix: "GALLERY-WIDE-PLAYBACK",
					clip,
					title: `Gallery plays ${clip.width} × ${clip.height} for ${clip.seconds}s without a provider key`,
					env: {
						SILUET_WIDE_PREVIEW: extreme(clip) ? `${orientation(clip)}-${clip.seconds}` : "1",
					},
				}) as const,
		),
		...extremes.map(
			(clip) =>
				({
					file: "wide-delivery.spec.ts",
					prefix: "GALLERY-WIDE-DELIVERY",
					clip,
					title: `Gallery holds four ${clip.width} × ${clip.height} video streams during a machine export`,
					env: { SILUET_WIDE_PREVIEW: "1" },
				}) as const,
		),
		...(engine === "chromium"
			? extremes.map(
					(clip) =>
						({
							file: "wide-save.spec.ts",
							prefix: "GALLERY-WIDE-SAVE",
							clip,
							build: "shared-video",
							mode: orientation(clip),
							title: `Wide automatic Save ${orientation(clip)}`,
							env: { SILUET_WIDE_SAVE: "1" },
						}) as const,
				)
			: []),
		...(engine === "chromium"
			? proClips.map(
					(clip) =>
						({
							file: "seedance-pro-save.spec.ts",
							prefix: "GALLERY-WIDE-SAVE",
							clip,
							build: "seedance-pro-candidate",
							mode: orientation(clip),
							title: `Seedance Pro automatic Save ${orientation(clip)}`,
							env: { SILUET_WIDE_SAVE: "1" },
						}) as const,
				)
			: []),
		...(engine === "chromium"
			? extremes.flatMap((clip) =>
					(["shared-video", "pair-candidate"] as const).map(
						(build) =>
							({
								file: "pair-save.spec.ts",
								prefix: "GALLERY-PAIR-SAVE",
								clip,
								build,
								mode: orientation(clip),
								title: `HappyWan Save ${build} ${orientation(clip)}`,
								env: { SILUET_PAIR_SAVE: "1" },
							}) as const,
					),
				)
			: []),
		...(engine === "chromium"
			? extremes
					.filter((clip) => clip.width > clip.height)
					.map(
						(clip) =>
							({
								file: "pair-save.spec.ts",
								prefix: "GALLERY-PAIR-THUMBNAIL",
								clip,
								build: "pair-candidate",
								mode: "landscape",
								title: "HappyWan cold thumbnail from the maximum JPEG",
								env: { SILUET_PAIR_SAVE: "1" },
							}) as const,
					)
			: []),
		...[null, ...extremes].map((clip) => {
			const mode = clip ? orientation(clip) : "ordinary";
			return {
				file: "gallery-wide-mixed.spec.ts",
				prefix: "wide-mixed",
				clip,
				build: clip ? "shared-video" : "shared-control",
				mode,
				title: `Wide mixed ${mode}`,
				env: { SILUET_WIDE_MIXED_TEST: "1" },
			} as const;
		}),
		...extremes.map((clip) => {
			const mode = orientation(clip);
			return {
				file: "pair-mixed.spec.ts",
				prefix: "GALLERY-PAIR-MIXED",
				clip,
				build: "pair-candidate",
				mode,
				title: `HappyWan mixed ${mode}`,
				env: { SILUET_PAIR_MIXED_TEST: "1" },
			} as const;
		}),
	];
}

type Journey = ReturnType<typeof wideCases>[number];

// Each process receives a single exact title and project. A passing subset
// of a larger report is not evidence that the measurement was isolated.
export function wideRecord(report: Row, journey: Journey, engine: string): Row {
	partialDeepStrictEqual(report.stats, { expected: 1, skipped: 0, unexpected: 0, flaky: 0 });
	deepStrictEqual(report.errors, []);
	const one = (list: unknown): Row => {
		ok(Array.isArray(list) && list.length === 1, "Expected one isolated wide measurement.");
		return list[0];
	};
	const suite = one(report.suites);
	strictEqual(suite.file, journey.file);
	deepStrictEqual(suite.suites ?? [], []);
	const spec = one(suite.specs);
	strictEqual(spec.title, journey.title);
	strictEqual(spec.file, journey.file);
	const test = one(spec.tests);
	partialDeepStrictEqual(test, {
		projectName: engine,
		expectedStatus: "passed",
		status: "expected",
	});
	const result = one(test.results);
	partialDeepStrictEqual(result, { status: "passed", retry: 0, workerIndex: 0 });
	deepStrictEqual(result.errors, []);
	ok(Array.isArray(result.stdout));
	const lines = result.stdout
		.map(({ text }) => text ?? "")
		.join("")
		.split("\n")
		.filter((line) => /^(GALLERY-WIDE|GALLERY-PAIR|wide-mixed)/.test(line));
	strictEqual(lines.length, 1, "Expected one wide record.");
	const prefix = `${journey.prefix} `;
	ok(lines[0].startsWith(prefix));
	return JSON.parse(lines[0].slice(prefix.length));
}

function browserPeak(reading: unknown) {
	partialDeepStrictEqual(reading, { intervalMs: 100, sharedPagesCountedPerProcess: true });
	const { peakBytes, samples } = reading as Row;
	ok(positiveInteger(samples) && samples >= 2, "Invalid wide browser samples.");
	return peakBytes;
}

function playback(data: Row, engine: string) {
	const { baseline, wide } = data.decoder as Row;
	for (const support of [baseline, wide])
		ok(support === "" || support === "maybe" || support === "probably");
	return engine === "firefox" && !baseline && !wide ? "explicit refusal" : "frame presented";
}

function checkPlayback(data: Row, clip: Clip, engine: string) {
	deepStrictEqual(data.clip, clip);
	const played = playback(data, engine) === "frame presented";
	if (extreme(clip))
		checkWidePeak(
			`${played ? "playback" : "refusal"}.${orientation(clip)}.browser`,
			browserPeak(data.browserRSS),
		);
	else strictEqual(data.browserRSS, null);
	strictEqual(data.played, played);
	if (!played) return strictEqual(data.timings, null);
	const { loadMs, resizeMs, seekAndPlayMs } = data.timings as Row;
	ok([loadMs, resizeMs, seekAndPlayMs].every(positiveDuration), "Missing wide playback timing.");
}

type Versions = ReturnType<typeof wideSource> &
	Record<
		| "platform"
		| "arch"
		| "bun"
		| "playwright"
		| "turso"
		| "sharp"
		| "vips"
		| "browserName"
		| "browserVersion",
		string
	>;
const bytes = 64 * 2 ** 20;

function checkStreams(data: Row, clip: Clip) {
	deepStrictEqual(data.clip, clip);
	deepStrictEqual(data.reserved, [bytes, bytes, bytes, bytes]);
	strictEqual(data.reservedBytes, 4 * bytes);
	deepStrictEqual(data.admitted, [bytes]);
	strictEqual(data.abandonedReservationBytes, bytes);
	strictEqual(data.deliveredBytes, 4 * bytes);
	deepStrictEqual(
		data.delivered,
		Array.from({ length: 4 }, () => ({ bytes, sha256: clip.sha256 })),
	);
	const partial = (n: unknown) => positiveInteger(n) && n < bytes;
	ok(Array.isArray(data.offsets) && data.offsets.length === 4 && data.offsets.every(partial));
	ok(partial(data.cancelledAtBytes));
	strictEqual(data.exportBytes, figures.exportBytes);
	strictEqual(data.exportSha256, figures.exportSha256);
	ok(positiveInteger(data.overlapBytes) && data.overlapBytes < figures.exportBytes);
	ok(
		positiveDuration(data.exportMs) &&
			positiveDuration(data.elapsedMs) &&
			data.exportMs <= data.elapsedMs,
	);
}

export function checkWideJourney(
	data: Row,
	journey: Journey,
	versions: Versions,
	invocation: string,
	pids: Set<number>,
) {
	partialDeepStrictEqual(data, { ...versions, invocation, journey: journey.title, workerIndex: 0 });
	const { browserName } = versions;
	ok(Array.isArray(data.serverPids));
	strictEqual(data.serverPids.length, journey.prefix === "GALLERY-WIDE-DELIVERY" ? 1 : 2);
	for (const pid of [data.worker, data.browserPid, ...data.serverPids]) {
		ok(positiveInteger(pid) && !pids.has(pid), "Expected fresh wide measurement processes.");
		pids.add(pid);
	}
	if (journey.prefix === "GALLERY-WIDE-PLAYBACK" || journey.prefix === "GALLERY-WIDE-DELIVERY")
		strictEqual(data.build, "ordinary");
	if (journey.prefix === "GALLERY-WIDE-PLAYBACK")
		return checkPlayback(data, journey.clip, browserName);
	ok(data.unit === 1 || data.unit === 1024);
	if (journey.prefix === "GALLERY-WIDE-DELIVERY") {
		checkWidePeak(`streams.${orientation(journey.clip)}.server`, data.serverPeakBytes);
		return checkStreams(data, journey.clip);
	}
	strictEqual(data.mode, journey.mode);
	strictEqual(data.build, journey.build);
	if (journey.clip)
		partialDeepStrictEqual(data.fixture, {
			...journey.clip,
			bytes,
			moovBytes: 4 * 2 ** 20,
			...samples[journey.clip.seconds],
		});
	if (
		journey.prefix === "GALLERY-PAIR-SAVE" ||
		journey.prefix === "GALLERY-PAIR-THUMBNAIL" ||
		journey.prefix === "GALLERY-PAIR-MIXED"
	) {
		const workload =
			journey.prefix === "GALLERY-PAIR-THUMBNAIL"
				? "thumbnail"
				: journey.prefix === "GALLERY-PAIR-MIXED"
					? (`mixed.${journey.mode}` as const)
					: (`${journey.build}.${journey.mode}` as const);
		checkWidePeak(`pair.${workload}.server`, data.serverPeakBytes);
		checkWidePeak(`pair.${workload}.offline`, data.offlinePeakBytes);
		checkWidePeak(`pair.${workload}.browser`, browserPeak(data.browserRSS));
		if (journey.prefix === "GALLERY-PAIR-MIXED") {
			const result = playback(data, browserName);
			strictEqual(result, "frame presented", "No paired calibration for a playback refusal.");
			return checkWideMixed(data, journey, result);
		}
		const paired = journey.build === "pair-candidate";
		strictEqual(browserName, "chromium");
		strictEqual(data.viewing, "frame presented");
		strictEqual(data.posterStatus, 204);
		strictEqual(data.statusTrigger, paired ? "manual-refresh" : "automatic");
		const cold = journey.prefix === "GALLERY-PAIR-THUMBNAIL";
		deepStrictEqual(
			data.frame,
			cold ? pairJpegPins.maximum : paired ? pairJpegPins[journey.mode] : null,
		);
		deepStrictEqual(data.calls, { submits: 1, status: 1, downloads: paired ? 2 : 1 });
		const { saveElapsedMs, statusWaitMs, publicationMs, offlineElapsedMs } = data;
		ok(
			positiveDuration(saveElapsedMs) &&
				positiveDuration(statusWaitMs) &&
				positiveDuration(publicationMs) &&
				positiveDuration(offlineElapsedMs),
		);
		ok(Math.abs(saveElapsedMs - statusWaitMs - publicationMs) < 0.001);
		if (cold) {
			ok(data.thumbnail && typeof data.thumbnail === "object");
			const { thumbnailWaitMs, readWaitMs, verificationWaitMs, generationMs, webpBytes } =
				data.thumbnail as Row;
			ok(positiveInteger(webpBytes) && webpBytes <= 256 * 1024);
			ok(
				positiveDuration(generationMs) && generationMs * 3 <= 5000,
				"Review the cold thumbnail margin with council before proceeding.",
			);
			let total = generationMs;
			for (const wait of [thumbnailWaitMs, readWaitMs, verificationWaitMs]) {
				ok(wait === 0 || positiveDuration(wait));
				total += wait;
			}
			ok(total <= offlineElapsedMs);
		} else strictEqual(data.thumbnail, undefined);
		return;
	}
	if (journey.prefix === "wide-mixed") {
		checkWidePeak(`mixed.${journey.mode}.server`, data.serverPeakBytes);
		checkWidePeak(`mixed.${journey.mode}.offline`, data.offlinePeakBytes);
		checkWidePeak(`mixed.${journey.mode}.browser`, browserPeak(data.browserRSS));
		return checkWideMixed(data, journey, playback(data, browserName));
	}
	checkWidePeak(`save.${journey.mode}.server`, data.serverPeakBytes);
	strictEqual(browserName, "chromium");
	strictEqual(data.viewing, "frame presented");
	// Pro never reads the closing balance.
	const balance = journey.build === "seedance-pro-candidate" ? 2 : 3;
	deepStrictEqual(data.calls, { submits: 1, status: 1, downloads: 1, balance });
	ok(positiveDuration(data.saveElapsedMs));
}
