import { expect, test } from "bun:test";
import { generationV1, matchesGeneration } from "./contracts/happywan-generation-v1";
import { generationV2 } from "./contracts/happywan-generation-v2";
import { generationV3 } from "./contracts/happywan-generation-v3";
import { generationV4 } from "./contracts/happywan-generation-v4";
import { generationV5 } from "./contracts/happywan-generation-v5";
import { generationV7 } from "./contracts/happywan-generation-v7";
import { generationV8 } from "./contracts/happywan-generation-v8";
import { sharedVideoReview } from "./contracts/shared-video-review";
import { resolveHappyWanPair } from "./derived-video/happywan-pair";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows, resolveQueueVideo } from "./derived-video/rows";

const key = {
	provider: "toapis",
	model: "happywan",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;
const single = { duration: 5, resolution: "1080p", ratio: "16:9", audio: true, watermark: false };
const pair = { ...single, return_last_frame: true } as const;

function request(options: Record<string, unknown> = pair) {
	const live = parseDerivedVideoRequest({
		operationKey: key,
		draft: { model: key.model, operation: key.operation, prompt: "  Cloud shadows  ", options },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid HappyWan fixture");
	return live;
}

test("only the offline text pair changes the fixed JPEG flag after single-video validation", () => {
	const live = request();
	const original = structuredClone(live);
	const projection = resolveHappyWanPair(live, derivedVideoRows);
	if (!projection) throw Error("Missing HappyWan pair");
	const { resolved, base } = projection;
	expect(live).toStrictEqual(original);
	expect(resolved.provider).toBe("toapis");
	expect(projection.profile).toMatchObject({
		kind: "video-and-last-frame",
		version: 3,
		settings: { return_last_frame: true },
		rowDigest: base.rowDigest,
	});
	expect(JSON.stringify(projection.profile)).not.toContain("Cloud shadows");
	expect(resolved.input).toBe(resolved.body);
	expect(resolved.options).toStrictEqual(pair);
	expect(JSON.stringify(resolved.body)).toBe(
		JSON.stringify({
			duration: 5,
			resolution: "1080p",
			ratio: "16:9",
			audio: true,
			watermark: false,
			reference_task_type: "auto",
			disable_nsfw: false,
			output_format: "mp4",
			return_last_frame: true,
			model: "happywan",
			prompt: "Cloud shadows",
		}),
	);
	expect(base).toMatchObject({
		version: 8,
		kind: "single-video",
		operationKey: key,
		rowDigest: "be301e1dae3a67278dd3490acd4b8ddca2be4dcc16439acdac6468d57acb5535",
		settings: { return_last_frame: false },
		frames: 0,
		references: 0,
		referenceAudio: false,
	});
	expect(sharedVideoReview(resolved)).toBeNull();
	expect(resolveQueueVideo(live, derivedVideoRows)).toBeNull();
});

test("every single-video reader rejects the opt-in with its own matching evidence", () => {
	const projection = resolveHappyWanPair(request(), derivedVideoRows);
	if (!projection) throw Error("Missing HappyWan pair");
	for (const [version, pins] of [
		[1, generationV1],
		[2, generationV2],
		[3, generationV3],
		[4, generationV4],
		[5, generationV5],
		[7, generationV7],
		[8, generationV8],
	] as const) {
		const stored = JSON.parse(
			JSON.stringify({
				...projection.base,
				version,
				rowDigest: pins.rows.toapis.happywan["text-to-video"],
				evidence: pins.providerEvidence.toapis,
				delivery: pins.delivery,
			}),
		);
		expect(matchesGeneration(stored, key, pins)).toBeTrue();
		stored.settings.return_last_frame = true;
		expect(matchesGeneration(stored, key, pins)).toBeFalse();
	}
});

test("omission still issues the single video, an explicit flag never falls back to it", () => {
	const omitted = request(single);
	expect(resolveHappyWanPair(omitted, derivedVideoRows)).toBeNull();
	const ordinary = resolveQueueVideo(omitted, derivedVideoRows);
	if (!ordinary) throw Error("Missing ordinary HappyWan resolution");
	expect(ordinary.options).toStrictEqual(single);
	expect(ordinary.body).toMatchObject({ return_last_frame: false });
	expect(sharedVideoReview(ordinary)).toStrictEqual(
		resolveHappyWanPair(request(), derivedVideoRows)?.base,
	);
	for (const return_last_frame of [false, 0, 1, "true", "false"]) {
		const live = request({ ...single, return_last_frame });
		expect(resolveHappyWanPair(live, derivedVideoRows)).toBeNull();
		expect(resolveQueueVideo(live, derivedVideoRows)).toBeNull();
	}
});

test("pair preserves all 21 cells, Smart, 2–45 seconds and both switches", () => {
	const choices = [
		...["480p", "720p", "1080p"].flatMap((resolution) =>
			["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"].map((ratio) => ({
				resolution,
				ratio,
			})),
		),
		{ duration: -1 },
		...Array.from({ length: 44 }, (_, i) => ({ duration: i + 2 })),
		...[false, true].flatMap((audio) => [false, true].map((watermark) => ({ audio, watermark }))),
	];
	for (const choice of choices) {
		const options = { ...pair, ...choice };
		const projected = resolveHappyWanPair(request(options), derivedVideoRows);
		expect(projected?.resolved.body).toMatchObject(options);
		expect(projected?.base.settings).toMatchObject({ ...options, return_last_frame: false });
	}
});

test("pair rejects invalid settings, aliases, media and mismatched drafts", () => {
	for (const change of [
		{ duration: 1 },
		{ duration: 46 },
		{ duration: 3.5 },
		{ duration: "5" },
		{ resolution: "4K" },
		{ ratio: "auto" },
		{ audio: 1 },
		{ watermark: "true" },
		{ aspect_ratio: "16:9" },
		{ output_format: "mov" },
		{ reference_task_type: "auto" },
		{ client_business_id: "extra" },
		{ returnLastFrame: true },
	]) {
		const live = request({ ...pair, ...change });
		expect(resolveHappyWanPair(live, derivedVideoRows)).toBeNull();
		expect(resolveQueueVideo(live, derivedVideoRows)).toBeNull();
	}
	for (const wire of Object.keys(single)) {
		const live = request();
		delete live.draft.options[wire];
		expect(resolveHappyWanPair(live, derivedVideoRows)).toBeNull();
	}
	const live = request();
	const url = "https://example.com/input";
	for (const change of [
		{ prompt: " " },
		{ model: "happywan-prime" },
		{ operation: "first-frame-to-video" },
		{ frames: [] },
		{ references: [url] },
		{ referenceAudio: url },
		{ referenceVideo: url },
	] satisfies Partial<typeof live.draft>[]) {
		const draft = { ...live.draft, ...change };
		expect(resolveHappyWanPair({ ...live, draft }, derivedVideoRows)).toBeNull();
	}
});

test("pair refuses every other key and stale evidence before projection", () => {
	const live = request();
	for (const change of [
		{ model: "happywan-prime" },
		{ route: "POST /v1/videos" },
		{ provider: "poyo", route: "POST /api/generate/submit" },
		{ provider: "dashscope" },
		{ operation: "first-frame-to-video" },
		{ operation: "first-and-last-frame-to-video" },
		{ operation: "multimodal-reference-to-video" },
		{ operation: "video-extension" },
		{ extra: true },
	]) {
		const changed = { ...key, ...change };
		const draft = { ...live.draft, model: changed.model, operation: changed.operation };
		expect(
			resolveHappyWanPair({ ...live, key: changed, draft } as typeof live, derivedVideoRows),
		).toBeNull();
	}

	const row = derivedVideoRows.row(key);
	if (!row) throw Error("Missing HappyWan row");
	for (const change of [
		{ contract: "stale" },
		{ page: { accessed: "2026-12-18", sha256: "stale" } },
		{ fixed: { ...row.fixed, return_last_frame: true } },
		{ fixed: { ...row.fixed, output_format: "mov" } },
	] as const) {
		const rows = { ...derivedVideoRows, row: () => ({ ...row, ...change }) };
		expect(resolveHappyWanPair(live, rows)).toBeNull();
	}
});
