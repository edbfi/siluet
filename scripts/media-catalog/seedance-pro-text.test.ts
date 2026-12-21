import { expect, test } from "bun:test";
import poyo from "../../pricing/v1/poyo.json";
import poyoBasis from "../../pricing/v1/poyo-basis.json";
import { seedanceProTextCandidate } from "../../src/lib/server/providers/poyo/seedance-pro-text";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { largestOffered } from "../../src/lib/shared/media-catalog/largest-output";
import type { VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import { estimateDerivedPrice } from "../../src/lib/shared/pricing/derived-estimate";
import { decodePoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { type DerivedRow, deriveRows } from "./derive";
import {
	offlineSeedanceProText,
	seedanceProTextEvidence,
} from "./providers/poyo/seedance-pro-text";
import { composerRow, queueProjection } from "./queue";
import { rowSchemas, shippedRow } from "./queue-build";

const key = {
	provider: "poyo",
	model: "seedance-1.0-pro",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;
const source = deriveRows().find((row) => row.model === key.model);
const held = videoQueueRowFor(key);
const evidence = seedanceProTextEvidence();
if (!source || !held || !evidence) throw Error("Missing Seedance 1.0 Pro text evidence");

test("only the offline Pro text projection starts at 1080p for five seconds", () => {
	const candidate = offlineSeedanceProText(source);
	if (!candidate) throw Error("Missing candidate");
	expect(seedanceProTextCandidate(held, evidence)).toEqual(candidate);
	const start = createDerivedVideoDraft(composerRow(candidate)).options;
	expect(start).toEqual({ duration: 5, resolution: "1080p" });
	expect(largestOffered(candidate, start)[0]).toEqual(start);
	expect(candidate.cells).toEqual({
		fields: ["resolution"],
		offered: [{ resolution: "720p" }, { resolution: "1080p" }],
		held: [],
	});
	expect(held.contract).toBe("d1a2e15ec54125b57862c70232b25f165ac80cac6ebc26a3e43ee1abdaac4fd7");
	expect(candidate.contract).not.toBe(held.contract);
	expect(createDerivedVideoDraft(composerRow(held)).options).toEqual({
		duration: 5,
		resolution: "720p",
	});
	expect(held.cells?.offered).toEqual([{ resolution: "720p" }]);
	expect(queueProjection([source]).rows.map(shippedRow)).toEqual([held]);
});

test("each Pro text choice sends no ratio, keeps D4 and quotes its own price", () => {
	const candidate = offlineSeedanceProText(source);
	if (!candidate) throw Error("Missing candidate");
	const prompt = "Fog over the canal";
	const draft = createDerivedVideoDraft(composerRow(candidate), prompt);
	const feeds = { poyo: decodePoyoPricingFeed(poyo), poyoBasis };
	const now = Date.parse(poyo.confirmedAt);
	expect(candidate.save).toEqual(held.save);
	expect(candidate.save?.seconds).toBe(10);
	// Poyo.ai model page, lines 20–23. The 1080p estimate is per video.
	for (const [resolution, duration, perRequest] of [
		["720p", 5, "21"],
		["720p", 10, "42"],
		["1080p", 5, "43"],
		["1080p", 10, "86"],
	] as const) {
		const choice = { ...draft, options: { resolution, duration } };
		expect(validateDerivedVideoDraft(held, choice).ok).toBe(resolution === "720p");
		expect(validateDerivedVideoDraft(candidate, choice).ok).toBe(true);
		const body = buildDerivedVideoBody(candidate, choice);
		expect(JSON.stringify(body)).toBe(
			JSON.stringify({
				model: "seedance-1.0-pro",
				input: { prompt, duration, resolution, enable_safety_checker: false },
			}),
		);
		expect(validateBody(rowSchemas(source), body.input)).toEqual([]);
		expect(estimateDerivedPrice(feeds, candidate, body.input, now)).toMatchObject({
			status: "known",
			perRequest,
		});
		expect(estimateDerivedPrice({}, candidate, body.input, now).status).toBe("unknown");
	}
	for (const changes of [
		{ options: { ...draft.options, aspect_ratio: "16:9" } },
		{ options: { ...draft.options, duration: 6 } },
		{ options: { ...draft.options, resolution: "480p" } },
		{ frames: ["https://example.com/start.png"] },
	])
		expect(validateDerivedVideoDraft(candidate, { ...draft, ...changes }).ok).toBe(false);
});

test("the projection never overrides another eligibility decision", () => {
	const changes: Partial<DerivedRow>[] = [
		{ model: "seedance-2-fast" },
		{ model: "seedance-1.0-pro-fast" },
		{ route: "POST /other" },
		{ operations: ["first-frame-to-video"] },
		{ spec: null },
		{ rest: "stale" },
		{ catalog: "stale" },
		{ d4: { d4: "refused" } },
		{ counts: {} },
		{ pending: ["stale"] },
		{ operationPending: { "text-to-video": ["stale"] } },
		{ outputPending: { "text-to-video": "stale" } },
	];
	for (const change of changes)
		expect(offlineSeedanceProText({ ...source, ...change })).toBeUndefined();
});

test("changed sources, inferred bounds and copied 720p digests cannot unlock 1080p", () => {
	expect(evidence.bound).toMatchObject({
		model: key.model,
		tier: "1080p",
		edge: 2176,
		area: 2_088_960,
	});
	for (const pin of ["openapi", "modelPage", "bytePlus"])
		expect(seedanceProTextCandidate(held, { ...evidence, [pin]: "a".repeat(64) })).toBeUndefined();
	for (const changed of [{ edge: 2206 }, { area: 2_119_680 }, { sources: [] }])
		expect(
			seedanceProTextCandidate(held, { ...evidence, bound: { ...evidence.bound, ...changed } }),
		).toBeUndefined();
	const changes: Partial<VideoQueueRow>[] = [
		{ key: { ...key, model: "seedance-2-fast" } },
		{ key: { ...key, model: "seedance-1.0-pro-fast" } },
		{ key: { ...key, operation: "first-frame-to-video" } },
		{ contract: "a".repeat(64) },
		{ rateKey: "other" },
		{ save: undefined },
		{ fields: held.fields.map((field) => ({ ...field, preselect: "1080p" })) },
		{ cells: { fields: ["resolution"], offered: [], held: [] } },
	];
	for (const change of changes)
		expect(seedanceProTextCandidate({ ...held, ...change }, evidence)).toBeUndefined();
});
