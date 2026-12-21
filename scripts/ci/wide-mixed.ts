import { deepStrictEqual, ok, partialDeepStrictEqual, strictEqual } from "node:assert";
import { pairJpegPins } from "../../tests/fixtures/video/pair-jpegs";
import { wideMixedPins } from "../../tests/fixtures/video/wide-preview";
import figures from "../gallery/h3-figures.json";
import { positiveDuration, positiveInteger } from "./wide-numbers";

const mib = 2 ** 20;

export function checkWideMixed(
	data: Record<string, unknown>,
	{
		mode,
		prefix,
	}: { mode: keyof typeof wideMixedPins; prefix: "wide-mixed" | "GALLERY-PAIR-MIXED" },
	playback: "frame presented" | "explicit refusal",
) {
	const ordinary = mode === "ordinary";
	const paired = prefix === "GALLERY-PAIR-MIXED";
	const [first, second] = wideMixedPins[mode];
	if (ordinary)
		partialDeepStrictEqual(data.fixture, {
			width: 1920,
			height: 1080,
			seconds: 46,
			fps: 60,
			moovBytes: 4 * mib,
			videoSamples: 2760,
			audioSamples: 2317,
			bytes: 64 * mib,
			sha256: first,
			encoding: {
				video: "AVC Constrained Baseline Level 4.2, 8-bit 4:2:0",
				audio: "AAC-LC, mono, 48 kHz, 960 PCM samples per access unit",
			},
		});
	deepStrictEqual(
		data.calls,
		paired
			? { submits: 2, status: 2, downloads: 4 }
			: { submits: 4, status: 4, downloads: 4, balance: 9 },
	);
	strictEqual(data.playback, playback);
	deepStrictEqual(data.viewing, ordinary ? [playback, playback] : [playback]);

	const { mixedMs, offlineMs, exportMs } = data;
	ok(
		positiveInteger(mixedMs) &&
			positiveInteger(offlineMs) &&
			positiveInteger(exportMs) &&
			exportMs <= mixedMs,
		"Invalid wide mixed timings.",
	);

	const expectedImages = paired
		? [pairJpegPins.maximum, pairJpegPins.capture].map(({ bytes, sha256 }, i) => ({
				size: bytes,
				sha256,
				verified: i === 0,
				unknownLength: true,
			}))
		: figures.production.images;
	const expected = [
		...expectedImages,
		{ size: 64 * mib, sha256: first, verified: true, unknownLength: true },
		{ size: (ordinary ? 64 : 512) * mib, sha256: second, verified: ordinary, unknownLength: true },
	];
	const { images, videos, heldBytes, exportAtD6 } = data;
	ok(
		Array.isArray(images) && images.length === 2 && Array.isArray(videos) && videos.length === 2,
		"Expected two images and two videos.",
	);
	for (const [i, file] of [...images, ...videos].entries()) {
		partialDeepStrictEqual(file, expected[i]);
		const { waitMs, transferMs } = file;
		// The workload rounds to milliseconds and both intervals round to microseconds.
		ok(
			positiveDuration(waitMs) &&
				positiveDuration(transferMs) &&
				waitMs + transferMs <= mixedMs + 0.501,
			"Invalid wide mixed transfer timing.",
		);
	}

	ok(
		Array.isArray(heldBytes) &&
			heldBytes.length === 3 &&
			heldBytes.every((bytes, i) => positiveInteger(bytes) && bytes < expected[i].size),
		"Expected both images and the first video partially held.",
	);
	deepStrictEqual(data.imagesAtD6, heldBytes.slice(0, 2));
	ok(
		positiveInteger(exportAtD6) && exportAtD6 < figures.exportBytes,
		"Expected a partial export at D6.",
	);
	strictEqual(data.exportAtVerify, exportAtD6);
	if (paired) {
		// Each final chunk holds one MiB except the capture JPEG, whose SOI was sent first.
		deepStrictEqual(heldBytes, [79 * mib, 511 * mib + 2, 63 * mib]);
		strictEqual(data.exportAtVideoSync, exportAtD6);
		strictEqual(data.exportAtJpegSync, exportAtD6);
	} else strictEqual(data.exportAtCapture, ordinary ? null : exportAtD6);
	strictEqual(data.clipBytes, figures.clipBytes);
	strictEqual(data.clipSha256, figures.clipSha256);
	strictEqual(data.exportBytes, figures.exportBytes);
	strictEqual(data.exportSha256, figures.exportSha256);
	strictEqual(data.originalBytes, figures.exportBytes);
	ok(
		positiveInteger(data.readAtPreview) && data.readAtPreview <= 64 * 1024,
		"Invalid preview read.",
	);
	ok(positiveInteger(data.tileBytes) && data.tileBytes <= 256 * 1024, "Invalid tile size.");
	strictEqual(data.type, "image/webp");
	deepStrictEqual(data.dimensions, [640, 480]);
}
