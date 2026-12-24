import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { reviewedOverrides } from "../../src/lib/server/providers/poyo/catalog/overrides";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import { klingSubjectPins } from "../../src/lib/server/providers/poyo/catalog/video/kling30-subjects";
import { seedancePricingGuide } from "../../src/lib/server/providers/toapis/flash-edit";
import { klingOperationEvidence } from "../../src/lib/server/providers/toapis/kling-operation-evidence";
import { toapisVideoQueueRowFor } from "../../src/lib/server/providers/toapis/video-rows";
import { extensionHolds } from "../../src/lib/server/services/video-studio/extension-holds";
import { localGifClass } from "../../src/lib/shared/image-studio/bria-gif";
import { localWebpClass } from "../../src/lib/shared/image-studio/local-webp";
import { derivedVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import {
	manyReferencesClass,
	optionClass,
	qualifiedClasses,
	secondRoleClass,
} from "../../src/lib/shared/media-catalog/eligibility";
import { geminiOutput } from "../../src/lib/shared/media-catalog/gemini-output";
import { geminiSafety } from "../../src/lib/shared/media-catalog/gemini-safety";
import { geminiThinking } from "../../src/lib/shared/media-catalog/gemini-thinking";
import type { ToapisPage } from "../../src/lib/shared/media-catalog/toapis/descriptor";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import {
	klingV3TextKey,
	miniImageAudioKey,
	miniLocalFrameKey,
	toapisVideoRows,
	wan26Frame,
	wan26TextKey,
} from "../../src/lib/shared/media-catalog/toapis-video-rows";
import {
	geminiOutputModels,
	samplingModels,
	samplingRepresentative,
} from "../../tests/fixtures/gemini-sampling";
import {
	assignment,
	type CoverageItem,
	cellKind,
	contractOptions,
	coverage,
	coverageStates,
	expandKeys,
	inputObligations,
	inventoryPath,
	itemKind,
	offerGap,
	optionObligations,
	poyoFrameAdmissions,
	renderInventory,
	retiredPageFor,
	sameKey,
	summary,
	type TagItem,
	type TagKind,
	tally,
	toapisFrameAdmissions,
	untestedClasses,
} from "./coverage";
import { inventorySections } from "./coverage/inventory";
import { type DerivedOption, type DerivedRow, deriveRows } from "./derive";
import { narrowedDomain } from "./domains";
import { pickerRows } from "./picker";
import { queueRow } from "./queue-build";
import { toapisRows } from "./toapis-derive";
import { toapisVideoCoverageRows, toapisVideoOptions } from "./toapis-video-coverage";
import { type Offered, offeredToapisVideo, verifiedOptions as optionsOf } from "./verified";

const rows = deriveRows();
/** Orders tuples by their JSON, independent of the ledger's key order. */
const byJson = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
const verifiedOptions = optionsOf(rows);
const result = coverage({ rows });
test("Kling 2.5 Turbo Pro clears the text ratio and keeps question 11 on all three frame operations", () => {
	const model = "kling-2.5-turbo-pro";
	const frames = ["first-frame-to-video", "first-and-last-frame-to-video", "last-frame-to-video"];
	expect(
		result.items.filter((item) => item.model === model && item.option === "aspect_ratio"),
	).toMatchObject([
		{ operation: "text-to-video", state: "contract-covered", values: '"16:9", "9:16", "1:1"' },
		...frames.map((operation) => ({ operation, state: "unknown", question: 11 })),
	]);
	expect(result.tag.filter((item) => item.key?.model === model)).toMatchObject(
		frames.map((operation) => ({ kind: "A", key: { operation } })),
	);
});
test.each(["wan-2.7-image", "wan-2.7-image-pro"])(
	"%s covers both preset enums and holds only the custom ranges under C",
	(model) => {
		for (const operation of ["text-to-image", "reference-image-edit"]) {
			const items = result.items.filter(
				(item) => item.provider === "poyo" && item.model === model && item.operation === operation,
			);
			expect(items.find((item) => !item.option)?.state).toBe("contract-covered");
			expect(items.filter((item) => item.option === "size")).toMatchObject([
				{ values: "custom sizes", state: "unknown", question: 11 },
				{
					values: '"512x512", "1024x1024", "768x1024", "1024x768", "576x1024", "1024x576"',
					state: "contract-covered",
				},
			]);
			expect(
				result.tag.filter((item) => item.key?.model === model && item.key.operation === operation),
			).toMatchObject([{ kind: "C", reason: "custom sizes: no documented range" }]);
		}
	},
);

test.each(["flux-dev", "flux-schnell"])(
	"%s covers the text enum and keeps only its custom range open",
	(model) => {
		const items = result.items.filter((item) => item.provider === "poyo" && item.model === model);
		expect(
			items.filter((item) => !item.option).map(({ operation, state }) => [operation, state]),
		).toEqual([
			["text-to-image", "contract-covered"],
			...(model === "flux-dev" ? [["reference-image-edit", "contract-covered"]] : []),
		]);
		expect(items.filter((item) => item.option === "size")).toMatchObject([
			{ operation: "text-to-image", values: "custom sizes", state: "unknown", question: 11 },
			{
				operation: "text-to-image",
				values: '"1:1", "1:1 HD", "4:3", "3:4", "16:9", "9:16"',
				state: "contract-covered",
			},
		]);
		expect(result.tag.filter((item) => item.key?.model === model)).toMatchObject([
			{
				kind: "C",
				key: { operation: "text-to-image" },
				reason: "custom sizes: no documented range",
			},
		]);
	},
);

test("Queue qualifies Poyo.ai Layerize with only its documented cap above 15 still held", () => {
	const items = result.items.filter(({ model }) => model === "seedream-5.5-layerize");
	expect(items.filter(({ state }) => state !== "verified")).toMatchObject([
		{ option: "max_images", state: "pending", reason: "composer offers 2–15 of 2–100" },
	]);
	expect(items.filter(({ state }) => state === "verified")).toHaveLength(5);
});
/** The representatives registered before G6b's input classes. */
const g7Representatives = derivedVerifiedOperations.filter(
	({ classes }) => !classes.includes(manyReferencesClass) && !classes.includes(secondRoleClass),
);
const keyOf = (item: CoverageItem) =>
	JSON.stringify([item.provider, item.model, item.route, item.operation, item.option, item.values]);
/**
 * The items without a verified or contract-covered path, by state: pending ones, those a Siluet
 * envelope excludes, and unknown ones with their question. The tag counts blocking items separately.
 */
const uncovered = (items: readonly CoverageItem[]) => {
	const open = items.filter(
		(item) =>
			item.state !== "verified" &&
			item.state !== "contract-covered" &&
			!(item.state === "unsupported" && item.evidence),
	);
	return {
		pending: open.filter((item) => item.state === "pending" && !item.envelope).length,
		envelope: open.filter((item) => item.state === "pending" && item.envelope).length,
		withoutPath: open.filter((item) => item.state === "unknown").length,
		total: open.length,
	};
};

test("every expanded key and option has exactly one state", () => {
	const seen = new Set<string>();
	for (const item of result.items) {
		expect(coverageStates).toContain(item.state);
		expect(seen.has(keyOf(item))).toBe(false);
		seen.add(keyOf(item));
		if (item.state === "unknown") expect(item.question).toBeDefined();
		expect(item.reason).toBeTruthy();
	}
	const keys = result.items.filter((item) => item.option === undefined);
	expect(keys).toHaveLength(expandKeys().length);
	// 31c3c39 adds HappyWan and HappyWan Prime's seven keys each, MAGI-2's four and Nano Banana 3's
	// three (669 before). The ToAPIs ledger then adds HappyWan and HappyWan Prime's seven keys each,
	// Nano Banana 3's two and Nano Banana 3 Official's four, with its direct upscaling. On 2026-12-10
	// the Official page added layered SVG generation, its fifth key, and the docs index listed Flux
	// 3.1's four IDs, one key each. The 2026-12-12 Standard re-pin adds five Phase 3 keys.
	// Poyo.ai’s ecfa180 adds 15 Midjourney actions. Five ToAPIs IDs add 14 more keys.
	// 0460d4a adds 18 Poyo.ai operations.
	expect(keys).toHaveLength(829);
});

test("a route alias adds no key", () => {
	const imagine = expandKeys().filter((key) => key.operation === "imagine");
	expect(imagine).toEqual([
		{
			provider: "toapis",
			model: "midjourney",
			route: "POST /v1/midjourney/generations/imagine",
			operation: "imagine",
			verified: false,
		},
	]);
	const alias = ledger.providers.toapis.rows.find((row) => "aliases" in row);
	expect(alias && "aliases" in alias && alias.aliases).toEqual(["POST /v1/midjourney/generations"]);
	expect(expandKeys().some((key) => key.route === "POST /v1/midjourney/generations")).toBe(false);
});

/**
 * G7's text-to-video keys left Review-only only by an undocumented frame. A missing Save bound
 * (wan2.2-text-to-video-fast, measured since 2026-12-10) and the four WebM example outputs (lifted on
 * documentation the same day) no longer hold any.
 */
// Host documentation (2026-12-10) sizes Hailuo 02's and Kling O3 Standard's and Pro's text, so they
// queue.
const g7HeldKeys = ["grok-imagine", "hailuo-02-pro", "hailuo-03"];

/**
 * G8b's reference keys held by their frame or output hold. Wan 3.0's two queue on Alibaba Cloud's
 * reference-mode ratio. Veo 3.1 Fast's, retired on 2026-12-10, is provider unsupported. Host
 * documentation (2026-12-10) queues Seedance 2.0's, 2.0 Mini's and 2.5's, and lifts Kling O3 4K's
 * frame hold, leaving it pending on its queue row's reason. No source sizes Kling O3 Pro's or
 * Standard's reference-only request, so theirs stay.
 */
const g8bHeldKeys = [
	"hailuo-03",
	"kling-o3/pro",
	"kling-o3/standard",
	"omni-flash",
	"seedance-2.6",
	"seedance-2.6-flash",
	"vidu-q4",
];

const frameOperations = ["first-frame-to-video", "first-and-last-frame-to-video"];

test("the tag-blocking count matches the ledger", () => {
	const keys = expandKeys();
	const shipped = keys.filter((key) => key.verified);
	// The eleven shipped operations, and qwen-image-2.1, mai-image-2.7, wan3.0-text-to-video,
	// wan2.5-text-to-video, minimax-h3-image's edit and ideogram-v4.6-edit, verified on the
	// derived path, from G8 h3-max's two frame operations, and from G8b its reference mode.
	// G11c adds standard Mini's image-and-audio key, and the G11a admission review seedance-2-ext's
	// text key, the Ext wire's representative. The Wan 3.0 amendment adds wan3.0-video's text key,
	// the ratio wire's and uncorrelated recovery's representative. Rule 3 adds grok-video-1.5's, the
	// explicit generation mode's representative, and happyhorse-1.1's, the action wire's. Batch 2
	// adds kling-v3's, the representative of Kling's mode wire and the legacy Kling reply.
	// M6 adds Qwen Image 3.0's local still WebP edit on ToAPIs.
	// Its text-to-image operation qualifies ToAPIs image free text.
	// Wan 3.0 verifies Standard’s two frame operations and Poyo.ai’s single-video guidance.
	// Hailuo 02 verifies duration and resolution tiers without a ratio.
	// HappyWan Standard verifies text on both providers and both frame modes and references on ToAPIs.
	// ToAPIs MAGI-2 verifies the text and paired frame modes.
	// HappyHorse also verifies image references and a public starting frame.
	// H3 Standard, Kling v3 and Vidu Q3 Pro verify both public frame modes.
	// Layerize adds one verified Poyo.ai key.
	// Standard Recraft qualifies the palette and background color classes.
	// Gemini 3.1 Flash Official text qualifies ToAPIs image numbers.
	// Gemini Omni Flash qualifies ToAPIs video numbers.
	// The Kling edit qualifies image elements.
	// Standard adds one verified Poyo.ai reference operation.
	// Kling 4.0 adds a verified video reference operation.
	// Vidu Q3 Pro text verifies the optional metadata controls.
	// Seedance 2.5 Flash, Seedance 2 Standard, Hailuo 02 and Grok 1.5 verify paired public frames.
	// Gemini Omni 1.1 Official verifies one public starting image. Grok 1.5 verifies image references.
	// Kling 3.0 Standard verifies named subjects on its paired frames.
	expect(shipped).toHaveLength(77);
	const supportKeys = (["poyo", "toapis"] as const).flatMap((provider) =>
		ledger.providers[provider].rows.flatMap((row) =>
			Object.keys(("support" in row && row.support) || {}).flatMap((operation) =>
				row.ids.map((model) => `${provider} ${model} ${operation}`),
			),
		),
	);
	expect(shipped.map((key) => `${key.provider} ${key.model} ${key.operation}`).sort()).toEqual(
		supportKeys.sort(),
	);
	// Provider-unsupported pairs have evidence, and every unknown item has its question.
	// Twenty: two Kling, four retired VIP, Seedream 5.0 Pro's sequential set, retired sora-2-vvip's
	// three keys (G11a admission review), retired Seedance 1.5 Pro's three on Poyo.ai (31c3c39) and
	// the seven of Veo 3.1 Fast and Quality, retired on 2026-12-10.
	expect(result.items.filter((item) => item.state === "unsupported")).toHaveLength(20);
	expect(result.blocking.E).toBe(0);
	// The eight question-9 edits, and the four wan3.0-video keys held by an evidence question.
	const references = "file and webpage references (accepted types, who fetches)";
	// G8: every frame key without a frame record is held by the frame hold (question 11); H3 Max's
	// two are verified and each queued frame key is contract-covered.
	const heldFrames = result.items.filter(
		(item) =>
			item.option === undefined &&
			item.provider === "poyo" &&
			frameOperations.includes(item.operation),
	);
	// 96 from 31c3c39: HappyWan, HappyWan Prime and MAGI-2 add two each, all held. Flux 3.1's
	// first-frame key (2026-12-10) makes 97: pending while no catalog listed it, now covered on explicit ratios.
	expect(heldFrames).toHaveLength(104);
	expect(
		heldFrames
			.filter((item) => item.state !== "unknown")
			.map(({ model, state }) => [model, state])
			.sort(byJson),
	).toEqual(
		[
			["h3-max", "verified"],
			["h3-max", "verified"],
			// T5: the input-following rows without a ratio.
			["h3-max-turbo", "contract-covered"],
			["h3-max-turbo", "contract-covered"],
			["wan2.5-image-to-video", "pending"],
			// Kling 1.6's number class remains pending. Kling 4.0 covers both frame keys.
			["kling-1.6/pro", "pending"],
			["kling-1.6/pro", "pending"],
			["kling-1.6/standard", "pending"],
			["hailuo-2.3", "contract-covered"],
			["kling-2.1/standard", "contract-covered"],
			// Its paired frames verify named subjects.
			["kling-3.0/standard", "verified"],
			["kling-3.0-turbo/standard", "contract-covered"],
			["kling-o3/standard", "contract-covered"],
			["kling-o3/standard", "contract-covered"],
			["kling-4.0", "contract-covered"],
			["kling-4.0", "contract-covered"],
			// HappyWan queues public frames with a positive duration.
			["happywan", "contract-covered"],
			["happywan", "contract-covered"],
			["happywan-prime", "contract-covered"],
			["happywan-prime", "contract-covered"],
			["kling-4.0-flash", "contract-covered"],
			["kling-4.5-preview", "contract-covered"],
			["kling-4.5-preview", "contract-covered"],
			["muse-video-2", "contract-covered"],
			["pixverse-v6-max", "contract-covered"],
			["pixverse-v7", "contract-covered"],
			// Retired at 31c3c39.
			["seedance-1.5-pro", "unsupported"],
			["seedance-1.5-pro", "unsupported"],
			// Poyo.ai names both frame roles and BytePlus documents automatic framing.
			["seedance-2.5", "contract-covered"],
			["seedance-2.5", "contract-covered"],
			["seedance-2.5-flash", "contract-covered"],
			["seedance-2.5-flash", "contract-covered"],
			// Retired on 2026-12-10: their first-and-last-frame keys queued (T6), their first-frame keys
			// were frame-held.
			["veo3.1-fast", "unsupported"],
			["veo3.1-fast", "unsupported"],
			["veo3.1-fast-official", "contract-covered"],
			["veo3.1-quality-official", "contract-covered"],
			["veo3.1-quality", "unsupported"],
			["veo3.1-quality", "unsupported"],
		]
			// T6: the 21 input-following keys with a ratio, 19 since Veo 3.1 Fast and Quality retired on
			// 2026-12-10, and T7 the seven explicit-ratio keys.
			.concat(
				[
					"grok-imagine-video-1.5",
					"happy-horse",
					"happy-horse-1.1",
					...["gemini-omni-1.1-flash", "gemini-omni-1.1-flash"],
					...["gemini-omni-1.2-flash", "gemini-omni-1.2-flash"],
					"seedance-2",
					...["flux-3-max/image-to-video", "flux-3-max/image-to-video"],
					"flux-3/first-last-frame-to-video",
					"flux-3/image-to-video",
					"flux-3.1/image-to-video",
					...["ltx-2.5-fast", "ltx-2.5-fast", "ltx-2.5-pro", "ltx-2.5-pro"],
					"seedance-2",
					...["seedance-2-fast", "seedance-2-fast", "seedance-2-mini", "seedance-2-mini"],
					...["wan2.7-image-to-video", "wan2.7-image-to-video"],
					...["wan3.0-image-to-video", "wan3.0-image-to-video"],
					...["wan3.0-prime-image-to-video", "wan3.0-prime-image-to-video"],
				].map((model) => [model, "contract-covered"]),
			)
			.sort(byJson),
	);
	expect(heldFrames.every((item) => item.state !== "unknown" || item.question === 11)).toBe(true);
	expect(
		result.items
			.filter(
				(item) =>
					item.option === undefined &&
					item.state === "unknown" &&
					!frameOperations.includes(item.operation),
			)
			.map(({ model, operation, question }) => [model, operation, question])
			.sort(byJson),
	).toEqual(
		[
			...["2.5-fixed", "2.5-flare", "2.5-sunburst", "2.6-fixed", "2.6-flare", "2.6-sunburst"].map(
				(version) => [`gpt-image-${version}`, "reference-image-edit", 9],
			),
			["qwen-image-2.1", "reference-image-edit", 9],
			...["flux-kontext-max", "flux-kontext-pro"].flatMap((model) =>
				["text-to-image", "reference-image-edit"].map((operation) => [
					model,
					operation,
					"documented one output",
				]),
			),
			["kling-image-4.0-long", "text-to-webpage-image", "documented output bound"],
			["seedream-5.0-flash-edit", "reference-image-edit", 9],
			// G10a: ToAPIs pages that neither name nor link the status route (question 2).
			...["gpt-4o-image", "gpt-image-2", "gpt-image-2-official", "gpt-image-2-vip"].flatMap(
				(model) =>
					["text-to-image", "reference-image-edit"].map((operation) => [model, operation, 2]),
			),
			// G7: text-to-video keys held only by an undocumented frame or Save bound, or a WebM example
			// output (question 11).
			...g7HeldKeys.map((model) => [model, "text-to-video", 11]),
			...["wan3.0-video", "wan3.0-video-prime"].flatMap((model) =>
				["file-reference-to-video", "webpage-reference-to-video"].map((operation) => [
					model,
					operation,
					references,
				]),
			),
			// G8b: the reference keys held by their frame or output hold (question 11).
			...g8bHeldKeys.map((model) => [
				model,
				model.startsWith("kling-o3/") ? "image-reference-to-video" : "reference-to-video",
				11,
			]),
		].sort(byJson),
	);
	const envelope = result.items.filter((item) => item.envelope);
	const heldReferences = envelope.filter((item) => item.operation === "reference-to-video");
	expect(heldReferences.map(({ model, values }) => [model, values])).toEqual([
		...["21:9", "2:1", "16:9", "9:16", "9:21"].map((ratio) => [
			"flux-3.1/reference-to-video",
			`"${ratio}" × "1080p"`,
		]),
		["h3-max", '"21:9" × "1080p"'],
		...["happywan", "happywan-prime"].flatMap((model) =>
			['"mov"', "true"].map((value) => [model, value]),
		),
		["magi-2", '"21:9" × "1080p"'],
		["pixverse-v7", '"16:9" × "2k"'],
		["seedance-2", '"21:9" × "1080p"'],
		["seedance-2", '"4:3" × "1080p"'],
		["seedance-2", '"3:4" × "1080p"'],
	]);
	const kling4k = (model: string, operation: string) =>
		['"4k" × "16:9"', '"4k" × "9:16"', '"4k" × "1:1"'].map((values) => [
			model,
			operation,
			"mode × aspect_ratio",
			values,
			operation === "text-to-video"
				? "G11a"
				: operation === "image-reference-to-video"
					? "G11c"
					: "G11b",
		]);
	// G13d accounts for held 8K once per operation.
	expect(
		envelope
			.filter(({ provider }) => provider === "toapis")
			.map(({ model, operation, option, values, slice }) => [
				model,
				operation,
				option,
				values,
				slice,
			]),
	).toEqual([
		["gemini-nano-banana-3", "text-to-image", "metadata.resolution", '"8K"', "G13d"],
		["gemini-nano-banana-3", "reference-image-edit", "metadata.resolution", '"8K"', "G13d"],
		["gemini-nano-banana-3-official", "text-to-image", "quality", '"8K"', "G13d"],
		["gemini-nano-banana-3-official", "reference-image-edit", "quality", '"8K"', "G13d"],
		["kling-image-4.0", "text-to-image", "resolution", '"8K"', "G13d"],
		["kling-image-4.0", "reference-image-edit", "resolution", '"8K"', "G13d"],
		// Rule 3 holds Gemini Omni 1.1’s 4K and Grok’s and MiniMax-H3-Max’s 1080p at 21:9.
		...["text-to-video", "first-frame-to-video"].flatMap((operation) =>
			['"4K" × "16:9"', '"4K" × "9:16"'].map((values) => [
				"gemini-omni-1.1-flash-preview-official",
				operation,
				"resolution × aspect_ratio",
				values,
				operation === "text-to-video" ? "G11a" : "G11b",
			]),
		),
		...["text-to-video", ...frameOperations].map((operation) => [
			"grok-video-1.5",
			operation,
			"resolution × aspect_ratio",
			'"1080p" × "21:9"',
			operation === "text-to-video" ? "G11a" : "G11b",
		]),
		...['"1080P" × "9:21"', '"1080P" × "21:9"'].map((values) => [
			"happyhorse-1.1",
			"text-to-video",
			"resolution × aspect_ratio",
			values,
			"G11a",
		]),
		...['"1080P" × "9:21"', '"1080P" × "21:9"'].map((values) => [
			"happyhorse-1.1",
			"image-reference-to-video",
			"resolution × aspect_ratio",
			values,
			"G11c",
		]),
		...["happywan", "happywan-prime"].flatMap((model) =>
			["text-to-video", ...frameOperations, "multimodal-reference-to-video"].flatMap(
				(operation) => {
					const slice =
						operation === "text-to-video"
							? "G11a"
							: operation === "multimodal-reference-to-video"
								? "G11c"
								: "G11b";
					return [
						[model, operation, "output_format", '"mov"', slice],
						[model, operation, "return_last_frame", "true", slice],
						...(model === "happywan-prime"
							? [
									...[
										"adaptive",
										"16:9",
										"4:3",
										"1:1",
										"3:4",
										"9:16",
										"21:9",
										...(slice === "G11b" ? [] : ["UHD", "DCI"]),
									].map((ratio) => [
										model,
										operation,
										"resolution × ratio",
										`"4K" × "${ratio}"`,
										slice,
									]),
									[model, operation, "dynamic_range", '"hdr"', slice],
								]
							: []),
					];
				},
			),
		),
		["kling-3.0-turbo", "first-frame-to-video", "resolution", '"1080p"', "G11b"],
		...[
			["text-to-video", "G11a"],
			["image-reference-to-video", "G11c"],
		].flatMap(([operation, slice]) => [
			["kling-4.0", operation, "dynamic_range", '"hdr"', slice],
			...[
				'"1080p" × "21:9"',
				'"4k" × "16:9"',
				'"4k" × "9:16"',
				'"4k" × "1:1"',
				'"4k" × "21:9"',
			].map((values) => ["kling-4.0", operation, "resolution × aspect_ratio", values, slice]),
		]),
		["kling-v2-6", "first-frame-to-video", "mode", '"pro"', "G11b"],
		...kling4k("kling-v3", "text-to-video"),
		...frameOperations.flatMap((operation) =>
			['"pro"', '"4k"'].map((value) => ["kling-v3", operation, "mode", value, "G11b"]),
		),
		...["text-to-video", ...frameOperations, "image-reference-to-video"].flatMap((operation) =>
			kling4k("kling-v3-omni", operation),
		),
		...["text-to-video", ...frameOperations].map((operation) => [
			"magi-2",
			operation,
			"aspect_ratio",
			'"21:9"',
			"G11a",
		]),
		...frameOperations.map((operation) => ["MiniMax-H3", operation, "resolution", '"2K"', "G11b"]),
		["MiniMax-H3-Max", "text-to-video", "resolution × aspect_ratio", '"1080P" × "21:9"', "G11a"],
		...frameOperations.map((operation) => [
			"MiniMax-H3-Max",
			operation,
			"resolution",
			'"1080P"',
			"G11b",
		]),
		[
			"MiniMax-Hailuo-02",
			"first-and-last-frame-to-video",
			"resolution × duration",
			'"1080P" × 6',
			"G11b",
		],
		["seedance-2", "text-to-video", "return_last_frame", "true", "G11a"],
		...(
			[
				["1080p", ["21:9", "4:3", "3:4", "adaptive"]],
				["4k", ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"]],
			] as const
		).flatMap(([tier, ratios]) =>
			ratios.map((ratio) => [
				"seedance-2",
				"text-to-video",
				"resolution × aspect_ratio",
				`"${tier}" × "${ratio}"`,
				"G11a",
			]),
		),
		...frameOperations.flatMap((operation) => [
			["seedance-2", operation, "resolution", '"1080p", "4k"', "G11b"],
			["seedance-2", operation, "return_last_frame", "true", "G11b"],
		]),
		["seedance-2-fast", "text-to-video", "return_last_frame", "true", "G11a"],
		...frameOperations.map((operation) => [
			"seedance-2-fast",
			operation,
			"return_last_frame",
			"true",
			"G11b",
		]),
		["seedance-2-mini", "text-to-video", "return_last_frame", "true", "G11a"],
		["seedance-2-mini", "first-frame-to-video", "return_last_frame", "true", "G11a"],
		["seedance-2-mini", "first-and-last-frame-to-video", "return_last_frame", "true", "G11a"],
		["seedance-2-mini", "image-reference-to-video", "return_last_frame", "true", "G11a"],
		["seedance-2-mini", "video-reference-to-video", "return_last_frame", "true", "G11a"],
		["seedance-2-mini", "multimodal-reference-to-video", "return_last_frame", "true", "G11a"],
		...[
			["text-to-video", "G11a"],
			["first-frame-to-video", "G11b"],
			["first-and-last-frame-to-video", "G11b"],
			["video-edit", "G11d"],
		].flatMap(([operation, slice]) => [
			...(operation !== "text-to-video"
				? [["seedance-2-5", operation, "resolution", '"1080p", "4k"', slice]]
				: []),
			["seedance-2-5", operation, "output_format", '"mov"', slice],
			["seedance-2-5", operation, "return_last_frame", "true", slice],
		]),
		// The G11a admission review holds 2.5 flash's MOV and returned last frame.
		["seedance-2-5-flash", "text-to-video", "output_format", '"mov"', "G11a"],
		["seedance-2-5-flash", "text-to-video", "return_last_frame", "true", "G11a"],
		...frameOperations.flatMap((operation) => [
			["seedance-2-5-flash", operation, "output_format", '"mov"', "G11b"],
			["seedance-2-5-flash", operation, "return_last_frame", "true", "G11b"],
		]),
		["seedance-2-5-flash", "video-edit", "output_format", '"mov"', "G11d"],
		["seedance-2-5-flash", "video-edit", "return_last_frame", "true", "G11d"],
		...["viduq3-pro", "viduq3-turbo"].flatMap((model) =>
			frameOperations.flatMap((operation) =>
				["16:9", "9:16", "4:3", "3:4", "1:1"].map((ratio) => [
					model,
					operation,
					"resolution × aspect_ratio",
					`"1080p" × "${ratio}"`,
					"G11b",
				]),
			),
		),
		...["wan3.0-video", "wan3.0-video-prime"].flatMap((model) => [
			[model, "text-to-video", "resolution × ratio", '"1080p" × "21:9"', "G11a"],
			...frameOperations.flatMap((operation) =>
				["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].map((ratio) => [
					model,
					operation,
					"resolution × ratio",
					`"1080p" × "${ratio}"`,
					"G11b",
				]),
			),
		]),
	]);
	const frames = envelope.filter((item) => frameOperations.includes(item.operation));

	expect(frames).toHaveLength(144);
	expect(
		frames.filter(
			(item) =>
				item.slice === "G8" &&
				item.reason?.endsWith("(text-mode frame; image mode follows the starting frame)"),
		),
	).toHaveLength(19);
	const fluxHolds = ["21:9", "2:1", "16:9", "9:16", "9:21"].map((ratio) => `"${ratio}" × "1080p"`);
	const video = envelope.filter(
		(item) =>
			item.operation === "text-to-video" &&
			item.slice === "G7" &&
			!["output_format", "return_last_frame"].includes(item.option ?? ""),
	);
	expect(
		video.every(
			(item) => item.slice === "G7" && item.reason?.endsWith("over Gallery's video frame limits"),
		),
	).toBe(true);
	expect(
		Object.fromEntries(
			[...new Set(video.map(({ model }) => model))].map((model) => [
				model,
				video.filter((item) => item.model === model).map(({ values }) => values),
			]),
		),
	).toEqual({
		"flux-3.1/text-to-video": fluxHolds,
		"flux-3.1-fast/text-to-video": fluxHolds,
		"ltx-2.5-fast": [
			'"auto" × "1440p"',
			'"auto" × "4k"',
			'"16:9" × "1440p"',
			'"16:9" × "4k"',
			'"9:16" × "1440p"',
			'"9:16" × "4k"',
		],
		// MAGI-2 states its 21:9 frame, 2182 × 950, over the caps (2026-12-10).
		"magi-2": ['"21:9" × "1080p"'],
		"pixverse-v7": ['"16:9" × "2k"'],
		"seedance-1.0-pro": ['"1080p"'],
		"veo3.1-lite": ['"16:9" × "4k"'],
	});
	// The 4K tiers whose output size no source documents are offered with Gallery's statement
	// and stay without a covered path under question 11, on each text-to-image key and the edit
	// key that queues beside it.
	const undocumented = "4K: output size not documented; Review states Gallery's limit";
	expect(
		result.items
			.filter((item) => item.provider === "poyo" && item.reason === undocumented)
			.map(({ model, operation, option, values, state, question }) => [
				model,
				operation,
				option,
				values,
				state,
				question,
			])
			.sort(byJson),
	).toEqual(
		[
			...(
				[
					["gpt-image-2", "resolution"],
					["kling-o3-image", "resolution"],
					["nano-banana-2", "resolution"],
					["nano-banana-pro", "resolution"],
					["seedream-4", "resolution"],
					["seedream-4.5", "size"],
				] as const
			).flatMap(([model, option]) => [
				[model, "text-to-image", option, '"4K"', "unknown", 11],
				[`${model}-edit`, "reference-image-edit", option, '"4K"', "unknown", 11],
			]),
			// G6: the five gpt-image-2.5/2.6 text-to-image keys whose sources give no 4K size, and
			// kling-4.0-image's 4K, documented only as "5440x3072 at 16:9" (DocumentedTier has no ratio).
			...["2.5-fixed", "2.5-flare", "2.5-sunburst", "2.6-flare", "2.6-sunburst"].map((version) => [
				`gpt-image-${version}`,
				"text-to-image",
				"resolution",
				'"4K"',
				"unknown",
				11,
			]),
			["kling-4.0-image", "text-to-image", "resolution", '"4K"', "unknown", 11],
			["kling-4.0-image", "reference-image-edit", "resolution", '"4K"', "unknown", 11],
			// S9: the series offers 4K too.
			["kling-4.0-image", "sequential-image-set", "resolution", '"4K"', "unknown", 11],
			// FLUX gives approximate megapixels, without a size for every 4K ratio.
			...["flux-3.1-image", "flux-3.1-image-fast"].flatMap((model) =>
				["text-to-image", "reference-image-edit"].map((operation) => [
					model,
					operation,
					"resolution",
					'"4K"',
					"unknown",
					11,
				]),
			),
			// Nano Banana 3's text and edit queue on its docs page's one image (2026-12-10).
			["nano-banana-3", "text-to-image", "resolution", '"4K"', "unknown", 11],
			["nano-banana-3", "reference-image-edit", "resolution", '"4K"', "unknown", 11],
		].sort(byJson),
	);
});

test("G13 moves the image 4K tiers out of the envelope, and G13b offers kling-4.0-image's 8K", () => {
	const kling = (operation: string) =>
		result.items
			.filter(
				(item) =>
					item.model === "kling-4.0-image" &&
					item.operation === operation &&
					item.option === "resolution",
			)
			.map(({ slice, values, state, reason, envelope }) => [
				slice,
				values,
				state,
				reason,
				envelope,
			]);
	// From G6 both keys queue: 2K is offered in full, and 4K is offered with Gallery's statement.
	// G13b offers 8K with the 8K statement: covered at its documented 1:1, question 11 elsewhere.
	for (const operation of ["text-to-image", "reference-image-edit"])
		expect(kling(operation)).toEqual([
			["G6", '"8K" with size "1:1"', "contract-covered", "documented at this size", undefined],
			[
				"G6",
				'"8K" with size "auto", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"',
				"unknown",
				"8K: output size documented only at 1:1; Review states Gallery's limit",
				undefined,
			],
			[
				"G6",
				'"4K"',
				"unknown",
				"4K: output size not documented; Review states Gallery's limit",
				undefined,
			],
			["G6", '"2K"', "contract-covered", "offered in full", undefined],
		]);
	// S9 extends G13b to the series, which the representative verifies.
	const series = "P3 · multi-output and image sets";
	expect(kling("sequential-image-set")).toEqual([
		[series, '"8K" with size "1:1"', "verified", "documented at this size", undefined],
		[
			series,
			'"8K" with size "auto", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"',
			"unknown",
			"8K: output size documented only at 1:1; Review states Gallery's limit",
			undefined,
		],
		[
			series,
			'"4K"',
			"unknown",
			"4K: output size not documented; Review states Gallery's limit",
			undefined,
		],
		[series, '"2K"', "verified", "offered in full", undefined],
	]);
	const klein = result.items.filter(
		(item) => item.model.startsWith("flux-3-klein") && item.option === "resolution",
	);
	expect(klein.map(({ model, values, state }) => [model, values, state])).toEqual([
		["flux-3-klein", '"1K", "2K", "4K"', "contract-covered"],
		["flux-3-klein-edit", '"1K", "2K", "4K"', "contract-covered"],
	]);
});

test("ToAPIs stub verdicts: question 2 on four keys, and the retired VIP IDs unsupported with evidence", () => {
	const toapis = (operation: string) =>
		result.items.filter(
			(item) => item.provider === "toapis" && item.operation === operation && !item.option,
		);
	expect(
		toapis("text-to-image")
			.filter((item) => item.question === 2)
			.map(({ model, state, reason, slice }) => [model, state, reason, slice]),
	).toEqual(
		["gpt-4o-image", "gpt-image-2", "gpt-image-2-official", "gpt-image-2-vip"].map((model) => [
			model,
			"unknown",
			"the page neither names nor links the image status route",
			"G10a",
		]),
	);
	const vip = result.items.filter(
		(item) => item.state === "unsupported" && item.model.startsWith("gemini-"),
	);
	expect(vip.map(({ model, operation }) => `${model} ${operation}`).sort()).toEqual([
		"gemini-3-pro-image-preview-vip reference-image-edit",
		"gemini-3-pro-image-preview-vip text-to-image",
		"gemini-3.1-flash-image-preview-vip reference-image-edit",
		"gemini-3.1-flash-image-preview-vip text-to-image",
	]);
	const evidence = vip.find(
		(item) => item.model === "gemini-3-pro-image-preview-vip" && item.operation === "text-to-image",
	)?.evidence;
	expect(evidence).toContain(
		"https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-vip/generation.md",
	);
	expect(evidence).toContain("2b33d623a5244aa603cc77fc0e10e889864efd6cb8bb14b0ec6e38166fc84c4e");
	expect(evidence).toContain("line 13");
	expect(evidence).toContain("observed 2026-12-04");
	expect(evidence).toContain(
		"`gemini-3-pro-image-preview-vip` has been retired from the active model catalog.",
	);
	// Kontext and Kling long stay pending, now with the reason their page gives.
	expect(
		[...toapis("text-to-image"), ...toapis("text-to-webpage-image")]
			.filter((item) => /kontext|long/.test(item.model))
			.map(({ model, state, reason }) => [model, state, reason]),
	).toEqual([
		[
			"flux-kontext-max",
			"unknown",
			"one output not stated: “Maximum 1 image” (line 78) limits the input images",
		],
		[
			"flux-kontext-pro",
			"unknown",
			"one output not stated: “Maximum 1 image” (line 78) limits the input images",
		],
		[
			"kling-image-4.0-long",
			"unknown",
			"output size not documented; `n` is fixed at `1` (line 59)",
		],
	]);
});

test("reviewed ToAPIs pages with no status route list exact operations with evidence", () => {
	const missing = result.listed.filter(({ category }) => category === 2);
	expect(missing).toHaveLength(8);
	for (const { key, reason, evidence } of missing) {
		expect(key.provider).toBe("toapis");
		expect(reason).toBe("the page neither names nor links the image status route");
		expect(evidence).toMatch(/\.md \(sha256 [a-f0-9]{64}\), reviewed 2026-12-09$/);
		expect(
			result.tag.some(
				({ key: tagged }) =>
					tagged?.provider === key.provider &&
					tagged.model === key.model &&
					tagged.operation === key.operation &&
					tagged.route === key.route,
			),
		).toBe(false);
	}
	const pages = toapisPages.map((page) =>
		page.models.includes("gpt-image-2") ? { ...page, accessed: "" } : page,
	);
	const undated = coverage({ rows, pages });
	expect(undated.listed.filter(({ category }) => category === 2)).toHaveLength(6);
	expect(undated.blocking.A).toBe(result.blocking.A + 2);

	const sample = toapisRows().find((row) => row.operations.includes("text-to-image"));
	if (!sample) throw new Error("Missing typed ToAPIs image row for the second-hold fixture.");
	const held = { ...sample, model: "gpt-image-2", pending: ["independent submission hold"] };
	const blocked = coverage({ rows, toapis: [...toapisRows(), held] });
	expect(blocked.listed.filter(({ category }) => category === 2)).toHaveLength(7);
	expect(blocked.tag).toContainEqual(
		expect.objectContaining({ kind: "A", reason: "independent submission hold" }),
	);
});

test("Seedream 5.0 Pro's sequential-image-set is provider-unsupported with its own reason and page line", () => {
	const key = result.items.find(
		(item) =>
			item.provider === "toapis" &&
			item.model === "doubao-seedream-5-0-pro" &&
			item.operation === "sequential-image-set" &&
			!item.option,
	);
	expect(key).toMatchObject({
		state: "unsupported",
		reason: "provider-unsupported: ToAPIs says sequential multi-image generation is not supported",
	});
	expect(key?.evidence).toContain(
		"https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0-pro/generation.md",
	);
	expect(key?.evidence).toContain(
		"23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b",
	);
	expect(key?.evidence).toContain("line 174");
	expect(key?.evidence).toContain("observed 2026-12-04");
	expect(key?.evidence).toContain("`sequential_image_generation_options`), streaming");
	// The retired VIP IDs keep their own reason, and no unsupported item has an option row.
	const retired = result.items.filter(
		(item) => item.state === "unsupported" && item.model.startsWith("gemini-"),
	);
	expect(retired).toHaveLength(4);
	for (const item of retired)
		expect(item.reason).toBe("provider-unsupported: ToAPIs retired the ID");
	// The base Pro verdict applies to none of the four other sequential sets, including Lite.
	expect(
		result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.operation === "sequential-image-set" &&
				!item.option &&
				item.state !== "unsupported",
		),
	).toHaveLength(4);
});

test("a provider-unsupported verdict without its evidence blocks the tag", () => {
	const pages = toapisPages.map((page) =>
		page.models.includes("gemini-3-pro-image-preview-vip")
			? {
					...page,
					verdicts: {
						"text-to-image": {
							state: "unsupported",
							reason: "provider-unsupported: ToAPIs retired the ID",
							observedOn: "2026-12-04",
						},
					} as unknown as ToapisPage["verdicts"],
				}
			: page,
	);
	const without = coverage({ rows, pages });
	expect(without.blocking.E).toBe(1);
	// The edit key loses its verdict and returns to pending with G10b.
	expect(without.tagBlocking).toBe(result.tagBlocking + 2);
});

test("removing a genuine creator option from the composer leaves a blocker", () => {
	const without = verifiedOptions.map((entry) => {
		if (entry.key.model !== "seedream-5.5" || entry.key.provider !== "poyo") return entry;
		const { background: _removed, ...offered } = entry.offered;
		return { ...entry, offered };
	});
	const removed = coverage({ rows, offered: without });
	// Seedream 5.5's text-to-image and edit each become an incomplete composer (C).
	expect(removed.tagBlocking).toBe(result.tagBlocking + 2);
	const narrowed = verifiedOptions.map((entry) =>
		entry.key.model === "z-image" && entry.key.operation === "text-to-image"
			? { ...entry, offered: { ...entry.offered, size: { values: ["1:1"] } } }
			: entry,
	);
	// So does Z-Image's text-to-image with one size left.
	expect(coverage({ rows, offered: narrowed }).tagBlocking).toBe(result.tagBlocking + 1);
});

test("D4's fixed false, a pinned n: 1 and a fixed sentinel never block", () => {
	const options = result.items.filter((item) => item.option !== undefined);
	expect(options.some((item) => item.option === "enable_safety_checker")).toBe(false);
	// Seedream 5.5 has no `n`; Z-Image's verified rows offer every option they document.
	const verifiedRows = options.filter(
		(item) => item.provider === "poyo" && ["seedream-5.5", "z-image"].includes(item.model),
	);
	expect(
		verifiedRows
			.filter((item) => item.state !== "verified")
			.map((item) => [item.model, item.operation, item.option]),
	).toEqual([]);
	// A count whose only documented value is the pinned 1 adds no obligation, and a shared
	// count above 1 is the Phase 3 multi-output obligation, never `n: 1` itself.
	for (const item of options.filter(
		(option) => option.option === "n" && option.state !== "verified",
	))
		expect(item.values).toMatch(/^\d+–(\d+|…)$/);
	expect(
		options.filter((item) => item.option === "n").every((item) => !item.values?.startsWith("1")),
	).toBe(true);
	// A fixed sentinel is a value, not a choice: a domain of only the sentinel the composer
	// sends leaves nothing to offer.
	expect(offerGap({ values: [-1] }, { values: [-1] })).toBeNull();
	// A video frame field's case-only alias is offered with its first spelling; elsewhere it is not.
	expect(offerGap({ values: ["1080p", "1080P"] }, { values: ["1080p"] }, "enum", true)).toBeNull();
	expect(offerGap({ values: ["1080p", "1080P"] }, { values: ["1080p"] }, "enum")).toBe(
		'composer omits "1080P"',
	);
	// A boolean's domain is both values, though its schema lists none.
	expect(offerGap({}, { values: [false] }, "boolean")).toBe("composer omits true");
	expect(offerGap({}, { values: [false, true] }, "boolean")).toBeNull();
	expect(offerGap({ minimum: 5, maximum: 15 }, { minimum: 5, maximum: 10 })).toBe(
		"composer offers 5–10 of 5–15",
	);
	expect(offerGap({ maxLength: 1000 }, { maxBytes: 4000 })).toBeNull();
	expect(offerGap({ maxLength: 1001 }, { maxBytes: 4000 })).toStartWith(
		"Siluet's 4000-byte envelope",
	);
});

test("disputed values are their own unknown obligations", () => {
	const of = (model: string, option: string) =>
		result.items.filter(
			(item) =>
				item.model === model && item.option === option && item.operation === "text-to-image",
		);
	expect(
		of("seedream-4.5", "n").map(({ values, state, question }) => [values, state, question]),
	).toEqual([
		// S5 offers the page's 1–6; the catalog's 7–15 stay unknown with question 8.
		["2–6", "contract-covered", undefined],
		["7–15", "unknown", 8],
	]);
	expect(of("gpt-image-2.6-flare", "output_format")[0]).toMatchObject({
		values: '"gif"',
		state: "unknown",
		question: 8,
	});
});

test("the expanded operation keys partition into engine slices, Phase 3 and evidence questions", () => {
	const keys = result.items.filter((item) => item.option === undefined);
	// Vendor frame bounds move eleven text keys from the frame question to G7, and Wan 3.0's two
	// reference keys to G8b. 31c3c39's 21 keys add three to the slices (Nano Banana 3's two G6 and
	// MAGI-2's G7 text), seven to Phase 3 and eleven to questions. Its review moves HappyWan's eight
	// held keys from their questions to their slices: a blocker keeps each pending. The ToAPIs
	// ledger's 20 new keys add twelve to the slices (both Nano Banana 3 pages' G10a and G10b, and
	// HappyWan's G11a text, two G11b frame keys and G11d edit on both IDs) and eight to Phase 3
	// (the Official mask edit and direct upscaling, and HappyWan's last frame, references and
	// extension on both IDs). On 2026-12-10 the three frame-held keys of the retired Veo 3.1 Fast and
	// Quality leave the frame question for their slices, G8 and G8b, as provider unsupported, and the
	// Official page's layered SVG generation adds one Phase 3 key. Flux 3.1's four keys add four to the
	// slices: two G7 text keys, one G8 frame key and one G8b reference key. At c7d4ccd the catalog
	// lists them, so the frame and reference keys move to the frame-size question. The measured Save
	// limit moves wan2.2-text-to-video-fast's text key from the Save-bound question to G7, and the
	// lifted WebM example holds move four text keys from the MP4-output question to G7; their frame
	// and reference keys stay on the frame-size question. Host and maker documentation (2026-12-10)
	// moves nine keys from the frame-size question to their slices: Kling O3's two text and 4K
	// reference keys, Seedance 2.5's two frame and three Seedance reference keys, and Hailuo 02's text.
	// Kling 2.1 Standard also leaves the frame-size question for its first-frame slice.
	// Kling O3 Pro's and Standard's image reference keys stay: no source sizes a reference-only request.
	// ToAPIs adds 11 engine keys and three Phase 3 keys: a sequential set, layers and mixed media.
	// Seedance 2.6 Flash adds four engine keys and two Phase 3 keys.
	expect(keys.filter(({ slice }) => /^G\d/.test(slice))).toHaveLength(545);
	expect(keys.filter(({ slice }) => slice.startsWith("P3"))).toHaveLength(227);
	expect(keys.filter(({ slice }) => slice.startsWith("Q"))).toHaveLength(57);
	const toapisText = keys.filter(
		({ provider, operation }) => provider === "toapis" && operation === "text-to-image",
	);
	// Both Muse Image IDs have text keys.
	expect(toapisText.filter(({ slice }) => slice === "G10a")).toHaveLength(45);
	expect(toapisText.filter(({ slice }) => slice !== "G10a")).toHaveLength(2);
});

test("the December 12 ToAPIs placements retain their per-operation holds", () => {
	const image = ["text-to-image", "reference-image-edit"];
	const placements: Record<string, string[]> = {
		"doubao-seedream-5-0-lite": [...image, "sequential-image-set"],
		"doubao-seedream-5-0-pro-global": [...image, "image-layer-decomposition"],
		"muse-image": image,
		"muse-video": ["text-to-video", "image-reference-to-video"],
	};
	for (const [model, operations] of Object.entries(placements)) {
		const covered = (operation: string) =>
			model === "doubao-seedream-5-0-pro-global" && image.includes(operation);
		const route = operations.includes("text-to-image")
			? "POST /v1/images/generations"
			: "POST /v1/videos/generations";
		const keys = result.items.filter(
			(item) => item.provider === "toapis" && item.model === model && item.option === undefined,
		);
		expect(keys.map((item) => [item.route, item.operation, item.state])).toEqual(
			operations.map((operation) => [
				route,
				operation,
				covered(operation) ? "contract-covered" : "pending",
			]),
		);
		expect(
			result.tag
				.filter(({ key }) => key?.provider === "toapis" && key.model === model)
				.map(({ kind, key }) => [kind, key?.operation]),
		).toEqual(operations.map((operation) => [covered(operation) ? "C" : "A", operation]));
	}
});

test("Nano Banana 3 Standard's nonordinary modes are pending Phase 3 tag blockers", () => {
	const model = "gemini-nano-banana-3";
	const pending = [
		["image-upscaling", "P3 · image upscaling"],
		["text-to-layered-image", "P3 · layer decomposition"],
		["image-layer-decomposition", "P3 · layer decomposition"],
		["text-to-svg", "P3 · GIF and SVG output"],
		["image-to-svg", "P3 · GIF and SVG output"],
	];
	const keys = result.items.filter(
		({ provider, model: id, option, state }) =>
			provider === "toapis" && id === model && option === undefined && state === "pending",
	);
	expect(keys.map(({ operation, slice }) => [operation, slice])).toEqual(pending);
	expect(
		result.tag
			.filter(({ kind, key }) => kind === "A" && key?.model === model)
			.map(({ key }) => key?.operation),
	).toEqual(pending.map(([operation]) => operation));
});

test("Standard covers output format and limits media resolution to reference edits", () => {
	const shared = ["metadata.grounding", "metadata.thinkingConfig"];
	const media = "metadata.media_resolution";
	for (const operation of ["text-to-image", "reference-image-edit"]) {
		const covered = operation === "text-to-image" ? shared : [...shared, media];
		const options = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.model === "gemini-nano-banana-3" &&
				item.operation === operation &&
				item.option !== undefined &&
				(shared.includes(item.option) || item.option === media || item.option === "output_format"),
		);
		expect(options.map(({ option, state }) => [option, state]).sort()).toEqual(
			[...covered, "output_format"].map((option) => [option, "contract-covered"]).sort(),
		);
	}
});

test("Nano Banana 3 Official text and edits each block delivery while Standard stays available", () => {
	const standard = "gemini-nano-banana-3";
	const model = `${standard}-official`;
	for (const operation of ["text-to-image", "reference-image-edit"]) {
		const held = (key?: { model: string; operation: string }) =>
			key?.model === model && key.operation === operation;
		expect(result.tag.filter(({ key }) => held(key)).map(({ kind }) => kind)).toEqual(["A"]);
		expect(result.listed.some(({ key }) => held(key))).toBe(false);
		const item = result.items.find((item) => held(item) && !item.option);
		expect(item?.state).toBe("pending");
		expect(item?.reason).toContain("api.toapis.com");
		if (operation === "reference-image-edit")
			expect(item?.reason).toContain("several images even for one reference");
		expect(
			result.items.find((item) => held(item) && item.option === "metadata.personGeneration")?.state,
		).toBe("pending");
		expect(
			result.items.find(
				(item) => item.model === standard && item.operation === operation && !item.option,
			)?.state,
		).toBe("contract-covered");
	}
});

test("Nano Banana 3 Official's mask editing, direct upscaling and SVG stay pending Phase 3 keys", () => {
	const official = result.items.filter(
		(item) =>
			item.provider === "toapis" &&
			item.model === "gemini-nano-banana-3-official" &&
			item.option === undefined,
	);
	// Multi-turn `previous_task_id` is an option of the standard mode, so it adds no key. Layered SVG
	// generation (`task: "svg_layering"`, documented since 2026-12-10) is a mode of its own.
	expect(official.map(({ operation }) => operation)).toEqual([
		"text-to-image",
		"reference-image-edit",
		"mask-image-edit",
		"image-upscaling",
		"text-to-svg",
	]);
	expect(official.find(({ operation }) => operation === "text-to-svg")).toMatchObject({
		route: "POST /v1/images/generations",
		slice: "P3 · GIF and SVG output",
		state: "pending",
	});
	expect(official.find(({ operation }) => operation === "image-upscaling")).toMatchObject({
		route: "POST /v1/images/generations",
		slice: "P3 · image upscaling",
		state: "pending",
	});
	expect(official.find(({ operation }) => operation === "mask-image-edit")).toMatchObject({
		route: "POST /v1/images/generations",
		slice: "P3 · mask, markup and localized edits",
		state: "pending",
	});
	expect(
		result.tag.filter(
			({ kind, key }) =>
				kind === "A" &&
				key?.model === "gemini-nano-banana-3-official" &&
				["mask-image-edit", "image-upscaling", "text-to-svg"].includes(key.operation),
		),
	).toHaveLength(3);
});

test("Nano Banana 3 Official's nested options and continuation stay pending on both ordinary operations", () => {
	const held = [
		"metadata.imageOutputOptions",
		"metadata.safetySettings",
		"metadata.thinkingConfig",
		"previous_task_id",
	];
	for (const operation of ["text-to-image", "reference-image-edit"]) {
		const options = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.model === "gemini-nano-banana-3-official" &&
				item.operation === operation &&
				item.option !== undefined &&
				held.includes(item.option),
		);
		expect(options.map(({ option, state }) => [option, state]).sort()).toEqual(
			held.map((option) => [option, "pending"]),
		);
	}
});

test("Kling v2.6 and v3 account for aliases, unsupported pairs and Phase 3", () => {
	const route = "POST /v1/videos/generations";
	const frames = ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"];
	const alias = "image-reference-to-video";
	const combination = "frame-and-image-reference-to-video";
	const modelKeys = (model: string) =>
		result.items.filter(
			(item) => item.provider === "toapis" && item.model === model && !item.option,
		);
	for (const [model, aliasLines, unsupportedLine] of [
		["kling-v2-6", [102, 106, 151], 81],
		["kling-v3", [103, 107, 203], 82],
	] as const) {
		const keys = modelKeys(model);
		// Kling v3 represents all three keys. The v2.6 pair forces pro.
		for (const operation of frames)
			expect(keys.find((item) => item.operation === operation)).toMatchObject({
				route,
				state:
					model === "kling-v2-6" && operation === "first-and-last-frame-to-video"
						? "pending"
						: model === "kling-v3"
							? "verified"
							: "contract-covered",
			});
		expect(
			expandKeys().some(
				(key) => key.provider === "toapis" && key.model === model && key.operation === alias,
			),
		).toBe(false);
		const unsupported = keys.find((item) => item.operation === combination);
		expect(unsupported).toMatchObject({ route, state: "unsupported", slice: "G11c" });
		expect(unsupported?.reason).toMatch(
			/^For ordinary frame generation, .*start(?:ing)? and end(?:ing)? frames/,
		);
		expect(unsupported?.evidence).toContain(`line ${unsupportedLine}`);
		expect(
			result.tag.some(
				({ key }) =>
					key?.provider === "toapis" &&
					key.model === model &&
					[alias, combination].includes(key.operation),
			),
		).toBe(false);
		const aliasRecord = result.aliases.find(({ key }) => key.model === model);
		expect(aliasRecord).toMatchObject({
			key: { provider: "toapis", model, route, operation: alias },
			target: { provider: "toapis", model, route, operation: "first-frame-to-video" },
		});
		expect(aliasRecord?.excerpts.map(({ line }) => line).sort((a, b) => a - b)).toEqual([
			...aliasLines,
		]);
	}
	expect(result.aliases).toHaveLength(2);
	expect(modelKeys("kling-v2-6").map(({ operation }) => operation)).toEqual([
		...frames,
		combination,
	]);
	const v3 = modelKeys("kling-v3");
	expect(v3).toHaveLength(6);
	for (const [operation, slice, lines] of [
		["image-and-motion-video-to-video", "P3 · video or audio references", [111, 205]],
		["multi-shot-video-generation", "P3 · multi-shot", [129, 133, 135, 136]],
	] as const) {
		const pending = v3.find((item) => item.operation === operation);
		expect(pending).toMatchObject({ route, state: "pending", slice });
		expect(pending?.reason).toStartWith(slice);
		expect(
			[...(pending?.evidence ?? "").matchAll(/; line (\d+):/g)].map(([, line]) => Number(line)),
		).toEqual([...lines]);
		expect(
			result.tag
				.filter(
					({ key }) =>
						key?.provider === "toapis" && key.model === "kling-v3" && key.operation === operation,
				)
				.map(({ kind }) => kind),
		).toEqual(["A"]);
	}
	expect(modelKeys("kling-v3-omni").map(({ operation, state }) => [operation, state])).toEqual([
		["text-to-video", "contract-covered"],
		["first-frame-to-video", "contract-covered"],
		["first-and-last-frame-to-video", "verified"],
		["image-reference-to-video", "contract-covered"],
		["video-reference-to-video", "pending"],
		["video-edit", "pending"],
		["subject-and-motion-reference-to-video", "pending"],
	]);
	expect(
		result.items
			.filter(
				(item) =>
					item.model === "kling-v3-omni" &&
					item.operation === "image-reference-to-video" &&
					item.option === "metadata.image_list",
			)
			.map(({ values, state, question }) => [values, state, question]),
	).toEqual([
		["1–7", "contract-covered", undefined],
		["8–…", "unknown", 11],
	]);
	// G11c verifies standard Mini's image-and-audio key; T1 moves Seedream 5.0 Pro's sequential set to unsupported.
	// Vendor frame bounds leave eight text keys pending on their output evidence; three more queue.
	// Model-page notes then queue two of the eight, and Seedream 5.0 Pro's text and edit.
	// The G11a admission review moves sora-2-vvip's three keys to provider unsupported.
	// It also covers the three text keys it admits, and the Wan 3.0 amendment both Wan text keys.
	// 31c3c39 adds ten: Nano Banana 3's three, HappyWan's last frame, edit and extension on both IDs,
	// and MAGI-2's text. Seedance 1.5 Pro's three were never pending. Its review adds HappyWan's
	// eight held keys, which its anyOf duration keeps pending. The ToAPIs ledger's 20 new HappyWan
	// and Nano Banana 3 keys are pending until the owner admits them. Rule 3 verifies
	// grok-video-1.5's and happyhorse-1.1's text keys and covers the four MiniMax H3 and both
	// Gemini Omni Official text keys. T3 queues Seedream 4.0's, 4.5's and 5.0's sequential sets.
	// Batch 2 covers both Vidu Q3 text keys, verifies kling-v3's and covers the other three Kling
	// text keys. One-output notes queue Nano Banana 3's text and edit, MAGI-2's text and Kling 3.0's
	// and 3.0 Turbo's Standard and Pro text keys (−7, 2026-12-10). Rule 7 covers Kling 4.0's and 4.0 Flash's.
	// The 2026-12-10 re-pin adds Nano Banana 3 Official's text-to-svg; the retired Veo 3.1 keys were
	// never pending. Flux 3.1's four keys join pending: the catalog does not list them. Once c7d4ccd
	// lists them, the frame and reference keys are held on their frame size (−2). The measured Save
	// limit leaves wan2.2-text-to-video-fast's text key pending on one-output evidence (+1). Host and
	// maker documentation lifts the frame hold of Seedance 2.5's two frame keys, pending on their role
	// notes, and Kling O3 4K's reference key, pending on no offered cell (+3).
	// Four ToAPIs Nano Banana 3 keys become contract-covered. C1 leaves Wan 2.5 pending.
	// Frame roles clear both Seedance 2.5 keys on Poyo.ai and both Flash keys on ToAPIs (−4).
	// Seedance 2 Standard and Fast each qualify both public frame keys (−4). Hailuo qualifies three (−3).
	// HappyHorse qualifies one starting frame (−1), Gemini Omni Official two (−2).
	expect(result.items.filter((item) => !item.option && item.state === "pending")).toHaveLength(361);
});

test("coverage refuses malformed Kling verdicts before counting unsupported operations", () => {
	const alias = klingOperationEvidence.find(
		(record) => record.key.model === "kling-v2-6" && record.state === "alias",
	);
	const unsupported = klingOperationEvidence.find(
		(record) => record.key.model === "kling-v2-6" && record.state === "unsupported",
	);
	if (alias?.state !== "alias" || !unsupported)
		throw new Error("Missing Kling regression fixtures.");
	for (const [klingEvidence, message] of [
		[klingOperationEvidence.filter((record) => record !== alias), "missing Kling operation key"],
		[
			klingOperationEvidence.map((record) => (record === unsupported ? alias : record)),
			"duplicate Kling operation key",
		],
		[
			klingOperationEvidence.map((record) =>
				record === alias
					? { ...alias, target: { ...alias.target, model: "kling-v3" as const } }
					: record,
			),
			"alias must target",
		],
		[
			klingOperationEvidence.map((record) =>
				record === unsupported ? { ...unsupported, excerpts: [] } : record,
			),
			"missing required evidence line 81",
		],
		[
			klingOperationEvidence.map((record) =>
				record === unsupported
					? { ...unsupported, excerpts: [{ line: 81, quote: "first-frame" }] }
					: record,
			),
			"line 81",
		],
	] as const) {
		const input = { rows, klingEvidence };
		expect(() => coverage(input)).toThrow(message);
	}
});

test("the inventory shows both Kling aliases and unsupported combinations with evidence", () => {
	const current = readFileSync(inventoryPath, "utf8");
	const rendered = renderInventory(current, result);
	const section = rendered
		.split("<!-- catalog:coverage unsupported-pairs -->")[1]
		?.split("<!-- /catalog:coverage -->")[0];
	for (const [model, slug, sha, aliasLine, unsupportedLine] of [
		[
			"kling-v2-6",
			"kling-2-6",
			"891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
			151,
			81,
		],
		[
			"kling-v3",
			"kling-v3",
			"ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
			203,
			82,
		],
	] as const) {
		const lines = section?.split("\n").filter((line) => line.includes(`\`${model}\``));
		expect(lines).toHaveLength(2);
		const alias = lines?.find((line) => line.includes("| `image-reference-to-video` |"));
		const unsupported = lines?.find((line) =>
			line.includes("| `frame-and-image-reference-to-video` |"),
		);
		expect(alias).toContain("`first-frame-to-video`");
		expect(alias).toContain(`line ${aliasLine}`);
		expect(unsupported).toMatch(
			/\| For ordinary frame generation, .*start(?:ing)? and end(?:ing)? frames.* \|/,
		);
		expect(unsupported).toContain(`line ${unsupportedLine}`);
		for (const line of [alias, unsupported]) {
			expect(line).toContain(
				`https://docs.toapis.com/docs/en/api-reference/videos/${slug}/generation.md`,
			);
			expect(line).toContain(sha);
			expect(line).toContain("2026-12-06");
		}
	}
});

test("each key has an assignment and the inventory regenerates unchanged", () => {
	for (const key of expandKeys()) expect(assignment(key)).toBeTruthy();
	const inventory = readFileSync(inventoryPath, "utf8");
	expect(renderInventory(inventory, result)).toBe(inventory);
	expect(inventory).not.toContain("](/docs/en/api-reference/");
	const names = Array.from(
		inventory.matchAll(/<!-- catalog:coverage (\S+) -->/g),
		(match) => match[1],
	);
	expect(names.sort()).toEqual(Object.keys(inventorySections(result)).sort());
});

test("Mini's local Starting frame admission keeps public links and other slots independent", () => {
	const dispositions = toapisFrameAdmissions(result.items);
	expect(dispositions.filter(({ files }) => files.startsWith("Queue"))).toEqual([
		{ ...miniLocalFrameKey, slot: "start", links: "Queue", files: "Queue (JPEG or PNG)" },
	]);
	const paired = { ...miniLocalFrameKey, operation: "first-and-last-frame-to-video" } as const;
	expect(dispositions.filter(({ files }) => files === "Held (follow-on)")).toEqual([
		{ ...paired, slot: "start", links: "Queue", files: "Held (follow-on)" },
		{ ...paired, slot: "end", links: "Queue", files: "Held (follow-on)" },
	]);
	expect(dispositions.some(({ model }) => model === "seedance-2-mini-global")).toBe(false);
	expect(
		result.tag
			.filter(
				({ key }) =>
					key?.provider === miniLocalFrameKey.provider &&
					key.model === miniLocalFrameKey.model &&
					key.route === miniLocalFrameKey.route &&
					key.operation === miniLocalFrameKey.operation,
			)
			.map(({ kind }) => kind),
	).toEqual(["C", "D"]);
});

test("G5 translation reuses G6’s closed-absent acknowledgement", () => {
	const closed = rows.filter((row) => row.media === "image" && row.d4.d4 === "closed-absent");
	expect(closed.length).toBeGreaterThan(0);
	// Translation stays in G5, second-role references take their own slice, and a held tier takes G13d.
	for (const row of closed)
		for (const item of result.items.filter((candidate) => candidate.model === row.model))
			if (/^G[45]$/.test(assignment(item)))
				expect(item.slice).toBe(
					item.operation === "image-translation"
						? "G5"
						: item.option === "reference_image_urls"
							? "G6b"
							: item.envelope
								? "G13d"
								: "G6",
				);
	const key = (model: string, operation: string) =>
		result.items.find(
			(item) => item.model === model && item.operation === operation && !item.option,
		);
	expect(key("gpt-image-2.6-fixed", "text-to-image")).toMatchObject({
		slice: "G6",
		state: "contract-covered",
	});
	expect(key("gpt-image-2.6-fixed", "reference-image-edit")).toMatchObject({
		slice: "G6",
		state: "unknown",
		question: 9,
	});
	expect(key("poyo-ai/image-translator", "image-translation")).toMatchObject({
		slice: "G5",
		state: "contract-covered",
	});
	expect(key("bria-rmbg-3.0", "image-background-removal")).toMatchObject({ slice: "G6" });
	expect(key("flux-dev", "text-to-image")).toMatchObject({ slice: "G4" });
	expect(
		assignment(key("gpt-image-2.6-fixed", "text-to-image") as CoverageItem, "closed-absent"),
	).toBe("G6");
	// Video and non-engine assignments keep their labels whatever the D4 state.
	expect(
		assignment(
			{
				provider: "poyo",
				model: "m",
				route: "POST /api/generate/submit",
				operation: "text-to-video",
			},
			"closed-absent",
		),
	).toBe("G7");
});

test("gpt-image-2's typed size and its documented custom sizes are covered once the class qualifies", () => {
	const size = result.items.filter(
		(item) =>
			item.model === "gpt-image-2" && item.option === "size" && item.operation === "text-to-image",
	);
	expect(size.map(({ values, state, question }) => [values, state, question])).toEqual([
		[
			'"auto", "1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9"',
			"contract-covered",
			undefined,
		],
	]);
	const edit = result.items.filter(
		(item) =>
			item.model === "gpt-image-2-edit" &&
			item.option === "size" &&
			item.operation === "reference-image-edit",
	);
	expect(edit.map(({ state, reason }) => [state, reason])).toEqual([
		["contract-covered", "offered in full"],
	]);
	// The edit key is eligible, and its references above 10 are unknown under question 11.
	expect(
		result.items.find(
			(item) =>
				item.model === "gpt-image-2-edit" &&
				item.operation === "reference-image-edit" &&
				item.option === undefined,
		)?.state,
	).toBe("contract-covered");
});

test("a covered option states an offered undocumented 4K tier under question 11 and leaves custom sizes to their own state", () => {
	const key = (model: string) => ({
		provider: "poyo" as const,
		model,
		route: "POST /api/generate/submit",
		operation: "text-to-image",
		verified: true,
	});
	const items = (model: string, values: readonly unknown[]) => {
		const row = rows.find((candidate) => candidate.model === model) as DerivedRow;
		const option = row.options.find(({ field }) => field === "size") as DerivedOption;
		return optionObligations(key(model), row, option, { size: { values } }, "G4").map(
			({ values, state, reason, question, envelope }) => [
				values,
				state,
				reason,
				question,
				envelope,
			],
		);
	};
	const ratios = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"];
	const listed = ["2K", "4K", ...ratios];
	const quoted = (values: string[]) => values.map((value) => JSON.stringify(value)).join(", ");
	const wan = ["512x512", "1024x1024", "768x1024", "1024x768", "576x1024", "1024x576"];
	expect(items("wan-2.7-image", wan.slice(1))).toEqual([
		["custom sizes", "unknown", "custom sizes: no documented range", 11, undefined],
		[quoted(wan), "pending", 'composer omits "512x512"', undefined, undefined],
	]);
	const undocumented = "4K: output size not documented; Review states Gallery's limit";
	expect(items("seedream-4.5", listed)).toEqual([
		['"4K"', "unknown", undocumented, 11, undefined],
		["custom sizes", "unknown", "custom sizes: no documented range or tier", 11, undefined],
		[quoted(["2K", ...ratios]), "verified", "offered in full", undefined, undefined],
	]);
	// A composer that leaves the tier out omits it, like any other value.
	expect(items("seedream-4.5", ["2K", ...ratios])).toEqual([
		["custom sizes", "unknown", "custom sizes: no documented range or tier", 11, undefined],
		[quoted(listed), "pending", 'composer omits "4K"', undefined, undefined],
	]);
	expect(items("flux-3-klein", ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"])).toEqual([
		["custom sizes", "pending", "class not yet qualified: custom size", undefined, undefined],
		[
			'"1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"',
			"verified",
			"offered in full",
			undefined,
			undefined,
		],
	]);
	// A row still in its slice keeps one item for the whole option.
	const pending = rows.find((candidate) => candidate.model === "seedream-4.5") as DerivedRow;
	expect(
		optionObligations(
			{ ...key("seedream-4.5"), verified: false },
			pending,
			pending.options.find(({ field }) => field === "size") as DerivedOption,
			undefined,
			"G4",
		),
	).toHaveLength(1);
});

test("from T7 the projected text-to-video keys and their offered options are contract-covered", () => {
	// Poyo.ai queues 45 derived text rows, including verified Wan 3.0, Wan 2.5 and HappyWan. The exact
	// ToAPIs Mini text row is also verified after the seed and watermark slice. The G11a admission
	// review adds three ToAPIs text rows, of which seedance-2-ext is the Ext wire's verified
	// representative. The Wan 3.0 amendment adds two, of which wan3.0-video is verified.
	// Seedance 1.5 Pro's row left at its retirement (31c3c39). Rule 3 adds the four MiniMax H3 rows
	// and both Gemini Omni Official rows, and batch 2 both Vidu Q3 rows and three Kling rows beside
	// the verified kling-v3. One-output notes add MAGI-2 and Kling 3.0's and 3.0 Turbo's Standard
	// and Pro (2026-12-10). Rule 7 adds Kling 4.0 and 4.0 Flash. Veo 3.1 Fast's and Quality's rows
	// left at their retirement (2026-12-10), and the lifted WebM example holds add Veo 3.1 Fast,
	// Quality and Lite Official and Omni Flash the same day, and host documentation adds Kling O3
	// Standard and Pro and Hailuo 02. Wan 2.2 Fast and Flux 3.1 add three text keys.
	const contractText = contractOptions(rows).filter(({ key }) => key.operation === "text-to-video");
	// Hailuo 2.3 follows verified 02. HappyWan Prime follows verified Standard on Poyo.ai.
	expect(contractText).toHaveLength(64);
	expect(
		contractText.filter(({ key }) => key.provider === "toapis").map(({ key }) => key.model),
	).toEqual([
		"seedance-2-5-flash",
		"seedance-2.5-ext",
		"wan3.0-video-prime",
		"MiniMax-H3",
		"MiniMax-H3-Highspeed",
		"MiniMax-H3-Lite",
		"MiniMax-H3-Max",
		"MiniMax-Hailuo-2.3",
		"gemini-omni-1.1-flash-preview-official",
		"viduq3-turbo",
		"kling-v2-6",
		"kling-3.0-turbo",
		"kling-v3-omni",
		"kling-4.0",
		"kling-4.0-flash",
		"seedance-2-fast",
		"happywan-prime",
	]);
	const items = (model: string) =>
		result.items.filter((item) => item.model === model && item.operation === "text-to-video");
	for (const model of ["h3-max-turbo", "gemini-omni-1.2-flash"]) {
		expect(items(model).find((item) => !item.option)).toMatchObject({ state: "contract-covered" });
		expect(items(model).find((item) => item.option === "duration")).toMatchObject({
			state: "contract-covered",
		});
	}
	// Held cells stay their own items.
	expect(
		items("veo3.1-lite").filter((item) => item.option === "aspect_ratio × resolution"),
	).not.toHaveLength(0);
	expect(items("ltx-2.5-fast").find((item) => !item.option)).toMatchObject({
		state: "contract-covered",
	});
});

test("Queue-eligible keys and their fully offered options are contract-covered", () => {
	const key = (model: string) =>
		result.items.find(
			(item) => item.model === model && item.operation === "text-to-image" && !item.option,
		);
	for (const model of ["flux-dev", "seedream-4.5", "nano-banana-pro", "wan-2.7-image"])
		expect(key(model)).toMatchObject({ state: "contract-covered" });
	expect(key("qwen-image-2.1")).toMatchObject({ state: "verified" });
	expect(key("flux-2-pro")).toMatchObject({ state: "pending" });
	const option = (model: string, field: string) =>
		result.items
			.filter(
				(item) =>
					item.model === model && item.option === field && item.operation === "text-to-image",
			)
			.map(({ values, state, reason, question, envelope }) => [
				values,
				state,
				reason,
				question,
				envelope,
			]);
	expect(option("flux-dev", "output_format")).toEqual([
		['"jpeg", "png"', "contract-covered", "offered in full", undefined, undefined],
	]);
	// An undocumented 4K tier is offered under question 11, and a custom size keeps its own state.
	expect(option("kling-o3-image", "resolution")).toEqual([
		[
			'"4K"',
			"unknown",
			"4K: output size not documented; Review states Gallery's limit",
			11,
			undefined,
		],
		['"1K", "2K"', "contract-covered", "offered in full", undefined, undefined],
	]);
	// Its custom sizes are offered with the class (G6), each with its matching tier.
	expect(option("flux-3-klein", "size").map(([values]) => values)).not.toContain("custom sizes");
	// A prompt whose limit no source documents stays unknown under question 10.
	expect(option("flux-dev", "prompt")[0]?.[3]).toBe(10);
});

// nano-banana-2-official's seed joins them once its page shows one output; until then the row is
// pending for want of that evidence.
test("an integer without a documented maximum is unknown under question 11, even when offered", () => {
	for (const model of ["qwen-image-2.1", "wan-2.7-image", "wan-2.7-image-pro"]) {
		const seed = result.items.filter(
			(item) =>
				item.model === model && item.option === "seed" && item.operation === "text-to-image",
		);
		expect(seed.map(({ state, question, reason }) => [state, question, reason])).toEqual([
			["unknown", 11, "no documented maximum"],
		]);
	}
});

test("an operation's own output reason holds only that key: question 9 is unknown, others pending", () => {
	const key = (model: string, operation: string) =>
		result.items.find(
			(item) => item.model === model && item.operation === operation && item.option === undefined,
		);
	// qwen-image-2.1's edit has no evidence of one output, while its text-to-image stays verified.
	expect(key("qwen-image-2.1", "text-to-image")?.state).toBe("verified");
	expect(key("qwen-image-2.1", "reference-image-edit")).toMatchObject({
		state: "unknown",
		question: 9,
		reason: "no evidence of one output: question 9",
	});
	// A question-6 output reason, a silent page or a reviewed hold waits for its slice.
	expect(key("qwen-image-3", "reference-image-edit")).toMatchObject({
		state: "pending",
		reason: "G5; no evidence of one output: question 6",
	});
	expect(key("nano-banana-edit", "reference-image-edit")).toMatchObject({
		state: "pending",
		reason: "G5; no evidence of one output (page reviewed, silent)",
	});
	// An option on a key with an output reason is pending with it, not unknown.
	for (const model of ["qwen-image-2.1", "nano-banana-2-official-edit"])
		expect(
			result.items
				.filter(
					(item) =>
						item.model === model &&
						item.option === "seed" &&
						item.operation === "reference-image-edit",
				)
				.map(({ state, reason }) => [state, reason]),
		).toEqual([
			[
				"pending",
				model === "qwen-image-2.1"
					? "no evidence of one output: question 9"
					: "no evidence of one output (page reviewed, silent)",
			],
		]);
	// The derived-verified text-to-image options of qwen-image-2.1 stay verified.
	expect(
		result.items
			.filter(
				(item) =>
					item.model === "qwen-image-2.1" &&
					item.operation === "text-to-image" &&
					item.option !== undefined,
			)
			.every((item) => item.state === "verified" || item.question === 11),
	).toBe(true);
});

test("removing an option from a contract-covered composer leaves a blocker; fixed values add none", () => {
	const contract = contractOptions(rows).map((entry) =>
		entry.key.model === "seedream-4.5"
			? {
					...entry,
					offered: Object.fromEntries(Object.entries(entry.offered).filter(([f]) => f !== "size")),
				}
			: entry,
	);
	const removed = coverage({ rows, contract });
	// The listed sizes become a blocker, and the offered 4K tier joins them, no longer offered.
	expect(uncovered(removed.items).pending).toBe(uncovered(result.items).pending + 1);
	expect(uncovered(removed.items).withoutPath).toBe(uncovered(result.items).withoutPath - 1);
	expect(
		removed.items
			.filter(
				(item) =>
					item.model === "seedream-4.5" &&
					item.operation === "text-to-image" &&
					item.option === "size" &&
					item.state === "pending",
			)
			.map(({ values, reason }) => [values, reason]),
	).toEqual([
		[
			'"2K", "4K", "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"',
			"not offered by the composer",
		],
	]);
	const fixed = result.items.filter(
		(item) =>
			["flux-dev", "seedream-4.5", "nano-banana-2"].includes(item.model) &&
			item.operation === "text-to-image",
	);
	expect(fixed.some((item) => item.option === "enable_safety_checker")).toBe(false);
	expect(fixed.some((item) => item.option === "n" && item.values?.startsWith("1"))).toBe(false);
	// An excluded field is no obligation.
	expect(
		fixed.some((item) => item.model === "nano-banana-2" && item.option === "enable_web_search"),
	).toBe(false);
});

const itemsOf = (model: string, option: string, operation?: string) =>
	result.items
		.filter(
			(item) =>
				item.model === model &&
				item.option === option &&
				(operation === undefined || item.operation === operation),
		)
		.map(({ values, state, question }) => [values, state, question]);

test("a count takes its maximum from its enum, and a count without one is unknown", () => {
	// S4 offers the enum 1–4 in full; the mask edit, which cannot queue, keeps it pending.
	expect(itemsOf("gpt-4o-image", "n", "text-to-image")).toEqual([
		["2–4", "contract-covered", undefined],
	]);
	expect(itemsOf("gpt-4o-image-edit", "n", "mask-image-edit")).toEqual([
		["2–4", "pending", undefined],
	]);
	expect(itemsOf("flux-dev", "n", "text-to-image")).toEqual([["2–…", "unknown", 11]]);
	expect(itemsOf("nano-banana-2", "n")).toEqual([]);
});

test("only the description convention or a reviewed note makes a count", () => {
	const option = (model: string, field: string) =>
		rows.find((row) => row.model === model)?.options.find((item) => item.field === field);
	expect(option("seedream-5.5-layerize", "max_images")?.kind).toBe("integer");
	expect(option("kling-4.0-image", "n")?.kind).toBe("count");
	expect(option("ideogram-vector-1.0/text-to-vector", "n")?.kind).toBe("count");
	expect(option("seedream-4.5", "n")?.kind).toBe("count");
});

test("a disputed range tail is its own unknown item on any option", () => {
	const key = {
		provider: "poyo",
		model: "fixture",
		route: "POST /api/generate/submit",
		operation: "text-to-video",
		verified: false,
	} as const;
	const row = { model: "fixture", catalog: null, pending: [] } as unknown as DerivedRow;
	const option = (
		field: string,
		kind: DerivedOption["kind"],
		catalog: object,
		api: object,
		domain: object,
	) =>
		({
			field,
			kind,
			domain,
			disputed: { catalog, api },
			default: { state: "resolved", value: 1 },
		}) as DerivedOption;
	const items = (o: DerivedOption) =>
		optionObligations(key, row, o, undefined, "G7").map(({ values, state, question }) => [
			values,
			state,
			question,
		]);
	expect(
		items(
			option(
				"duration",
				"integer",
				{ minimum: 3, maximum: 15 },
				{ minimum: 5, maximum: 10 },
				{ minimum: 5, maximum: 10 },
			),
		),
	).toEqual([
		["3–4", "unknown", 8],
		["11–15", "unknown", 8],
		["5–10", "pending", undefined],
	]);
	expect(
		items(
			option("prompt", "free-text", { maxLength: 5000 }, { maxLength: 2000 }, { maxLength: 2000 }),
		),
	).toEqual([
		["2001–5000 characters", "unknown", 8],
		["up to 2000 characters", "pending", undefined],
	]);
	expect(items(option("strength", "number", { maximum: 1 }, {}, { maximum: 1 }))).toEqual([
		["above 1", "unknown", 8],
		["…–1", "pending", undefined],
	]);
});

test("verified composer facts: Z-Image edit offers size, and H3 Max text mode excludes adaptive", () => {
	expect(itemsOf("z-image", "size", "reference-image-edit")).toEqual([
		['"1:1", "4:3", "3:4", "16:9", "9:16"', "verified", undefined],
	]);
	expect(itemsOf("h3-max", "aspect_ratio", "text-to-video")).toEqual([
		['"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"', "verified", undefined],
	]);
	const h3 = rows.find((row) => row.model === "h3-max");
	const override = reviewedOverrides.find((item) => item.model === "h3-max");
	expect(override).toMatchObject({
		operation: "text-to-video",
		field: "aspect_ratio",
		excludes: ["adaptive"],
		schemaSha256: h3?.catalog,
	});
	expect(override?.quote).toBe("Text mode defaults to 16:9 and does not accept adaptive.");
	// A stale hash no longer narrows the row.
	const stale = coverage({
		rows: rows.map((row) => (row.model === "h3-max" ? { ...row, catalog: "0".repeat(64) } : row)),
	});
	expect(
		stale.items.find(
			(item) =>
				item.model === "h3-max" &&
				item.option === "aspect_ratio × resolution" &&
				item.operation === "text-to-video" &&
				item.values?.startsWith('"adaptive"'),
		)?.reason,
	).toBe("not offered by the composer");
});

test("H3 Max text clears its last delivery blocker with G14a while references still hold 21:9", () => {
	const operation = "text-to-video";
	const key = {
		provider: "poyo",
		model: "h3-max",
		route: "POST /api/generate/submit",
		operation,
		verified: true,
	} as const;
	const entry = verifiedOptions.find(
		({ key: item }) =>
			item.provider === key.provider &&
			item.model === key.model &&
			item.route === key.route &&
			item.operation === key.operation,
	);
	const cell = { resolution: "1080p", aspect_ratio: "21:9" };
	const sameCell = ({ resolution, aspect_ratio }: Readonly<Record<string, unknown>>) =>
		resolution === cell.resolution && aspect_ratio === cell.aspect_ratio;
	if (!entry?.cells) throw new Error("Missing H3 Max text cells");
	const current = entry.cells;
	expect(current.offered.filter(sameCell)).toEqual([cell]);
	expect(current.held.some(({ cell }) => sameCell(cell))).toBe(false);
	const reason = "1080p × 21:9: over Gallery's video frame limits";
	const prior = coverage({
		rows,
		offered: verifiedOptions.map((item) =>
			item === entry
				? {
						...entry,
						cells: {
							...current,
							offered: current.offered.filter((cell) => !sameCell(cell)),
							held: [{ cell, state: "pending", reason, envelope: true }, ...current.held],
						},
					}
				: item,
		),
	});
	const keys = new Set(result.items.map(keyOf));
	expect(prior.items.filter((item) => !keys.has(keyOf(item)))).toEqual([
		{
			...key,
			slice: "G7",
			option: "aspect_ratio × resolution",
			values: '"21:9" × "1080p"',
			state: "pending",
			reason,
			envelope: true,
		},
	]);
	expect(result.items).toHaveLength(prior.items.length - 1);
	expect(result.blocking).toEqual({ ...prior.blocking, D: prior.blocking.D - 1 });
	expect(result.tagBlocking).toBe(prior.tagBlocking - 1);
	expect(
		result.tag
			.filter(({ kind, key }) => kind === "D" && key?.provider === "poyo" && key.model === "h3-max")
			.map(({ key, reason }) => [key?.operation, reason]),
	).toEqual([
		[
			"first-frame-to-video",
			"1080p × no ratio: no starting-frame shape fits Gallery's limits at this tier",
		],
		[
			"first-and-last-frame-to-video",
			"1080p × no ratio: no starting-frame shape fits Gallery's limits at this tier",
		],
		["reference-to-video", reason],
	]);
});

test("the summary counts typed options for every verified operation", () => {
	expect(result.items.filter((item) => item.option === "*")).toEqual([]);
	const options = (provider: string) =>
		result.items.filter(
			(item) => item.option !== undefined && item.option !== "*" && item.provider === provider,
		).length;
	const text = summary(result);
	expect(text).toContain(
		`Option obligations of the derived Poyo.ai rows and the typed ToAPIs rows: ${options("poyo") + options("toapis")} (Poyo.ai ${options("poyo")}, ToAPIs ${options("toapis")});`,
	);
	expect(text).not.toContain("placeholder");
});

test("the operations table sorts labels by code unit", () => {
	const table = renderInventory(readFileSync(inventoryPath, "utf8"), result);
	expect(table.indexOf("| P3 · GIF and SVG output |")).toBeLessThan(
		table.indexOf("| P3 · audio and avatar inputs |"),
	);
});

test("a count passes through its option's gap and its row's pending reasons first", () => {
	// Images offers Ideogram 4.6's whole documented count.
	expect(itemsOf("ideogram-v4.6", "n", "text-to-image")).toEqual([
		["2–8", "contract-covered", undefined],
	]);
	for (const operation of ["reference-image-edit", "localized-mask-image-edit"])
		expect(itemsOf("ideogram-v4.6-edit", "n", operation)).toEqual([["2–8", "verified", undefined]]);
	const reasons = (model: string, operation?: string) =>
		result.items
			.filter(
				(item) =>
					item.model === model &&
					item.option === "n" &&
					(!operation || item.operation === operation),
			)
			.map(({ reason }) => reason);
	expect(reasons("ideogram-v4.6")).toEqual(["offered in full"]);
	// S2 offers each documented count in full on Flux 3 Klein, Grok Imagine 2.0 and Ideogram 4.5.
	for (const model of ["ideogram-v4.5", "flux-3-klein", "flux-3-klein-edit"])
		expect([model, reasons(model)]).toEqual([model, ["offered in full"]]);
	expect(reasons("grok-imagine-image-2.0")).toEqual(["offered in full", "offered in full"]);
	expect(reasons("ideogram-v4.5-edit", "reference-image-edit")).toEqual(["offered in full"]);
	expect(itemsOf("flux-3-klein", "n", "text-to-image")).toEqual([
		["2–4", "contract-covered", undefined],
	]);
	// S3: Kling 4.0's text and edit offer 1–9 in full; the reviewed rule leaves 10 to the series,
	// which S9 offers from 2 to 10 in full.
	for (const operation of ["text-to-image", "reference-image-edit"]) {
		expect([operation, itemsOf("kling-4.0-image", "n", operation)]).toEqual([
			operation,
			[["2–9", "contract-covered", undefined]],
		]);
		expect(reasons("kling-4.0-image", operation)).toEqual(["offered in full"]);
	}
	expect(itemsOf("kling-4.0-image", "n", "sequential-image-set")).toEqual([
		["2–10", "verified", undefined],
	]);
	expect(reasons("kling-4.0-image", "sequential-image-set")).toEqual(["offered in full"]);
	for (const model of ["ideogram-v4.5-edit", "ideogram-v4.6-edit"])
		for (const reason of reasons(model))
			expect(reason).toStartWith(
				(rows.find((row) => row.model === model) as DerivedRow).pending.join("; "),
			);
	const key = {
		provider: "poyo",
		model: "fixture",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
		verified: false,
	} as const;
	const count = (domain: object, gap?: DerivedOption["gap"]) =>
		({
			field: "n",
			kind: "count",
			domain,
			default: { state: "resolved", value: 1 },
			...(gap && { gap }),
		}) as DerivedOption;
	const items = (row: object, option: DerivedOption) =>
		optionObligations(
			key,
			{ model: "fixture", catalog: null, pending: [], ...row } as unknown as DerivedRow,
			option,
			undefined,
			"G7",
		).map(({ values, state, reason, question }) => [values, state, reason, question]);
	const onlyCatalog = {
		state: "unknown",
		reason: "only the catalog lists it",
		question: 7,
	} as const;
	expect(items({}, count({ maximum: 4 }, onlyCatalog))).toEqual([
		["2–4", "unknown", "only the catalog lists it", 7],
	]);
	expect(items({ pending: ["schema uses const in allOf"] }, count({}))).toEqual([
		["2–…", "pending", "schema uses const in allOf", undefined],
	]);
	// A pinned `n: 1` still adds nothing, whatever blocks the row.
	expect(items({ pending: ["D4 unknown"] }, count({ values: [1] }, onlyCatalog))).toEqual([]);
	// A covered key's Images covers what it offers; a shorter offer leaves its tail pending.
	const offered = (maximum: number) =>
		optionObligations(
			key,
			{ model: "fixture", catalog: null, pending: [] } as unknown as DerivedRow,
			count({ minimum: 1, maximum: 8 }),
			{ n: { minimum: 1, maximum } },
			"G7",
			"contract-covered",
		).map(({ values, state, reason }) => [values, state, reason]);
	expect(offered(8)).toEqual([["2–8", "contract-covered", "offered in full"]]);
	expect(offered(4)).toEqual([
		["2–4", "contract-covered", "offered by Images"],
		["5–8", "pending", "P3 · multi-output and image sets"],
	]);
	expect(offered(1)).toEqual([["2–8", "pending", "P3 · multi-output and image sets"]]);
});

test("each reference edit key carries one reference-count item: its tail when eligible, its range when not", () => {
	const editKey = (model: string) =>
		expandKeys().find((key) => key.model === model && key.operation === "reference-image-edit");
	const eligible = ["nano-banana-2-edit", "nano-banana-pro-edit", "flux-3-klein-edit"].map(
		(model) => ({ key: editKey(model) as CoverageItem & { verified: boolean }, offered: {} }),
	);
	// Before minimax's registration (T5) qualifies more than 10 references.
	const unqualified = qualifiedClasses().filter((name) => name !== manyReferencesClass);
	const injected = coverage({
		rows,
		qualified: unqualified,
		contract: [
			...contractOptions(rows),
			...eligible.map(({ key: { provider, model, route, operation }, offered }) => ({
				key: { provider, model, route, operation } as never,
				offered,
			})),
		],
	});
	const references = (
		items: readonly CoverageItem[],
		model: string,
		operation = "reference-image-edit",
	) =>
		items
			.filter(
				(item) =>
					item.model === model && item.operation === operation && item.option === "image_urls",
			)
			.map(({ values, state, reason, question }) => [values, state, reason, question]);
	// No documented maximum: 1–10 are offered, and more is unknown under question 11.
	expect(references(injected.items, "nano-banana-2-edit")).toEqual([
		["11–…", "unknown", "Poyo.ai does not document how many references this model accepts", 11],
	]);
	// A documented maximum above 10 is offered whole, and 11–14 stay pending until a
	// representative qualifies the class (G6b).
	expect(references(injected.items, "nano-banana-pro-edit")).toEqual([
		["11–14", "pending", "G6b: more than 10 references", undefined],
	]);
	const pendingTails = coverage({ rows, qualified: unqualified });
	expect(references(pendingTails.items, "minimax-h3-image")).toEqual([
		["11–16", "pending", "G6b: more than 10 references", undefined],
	]);
	// Qualified (T5), a bound row's tail leaves; a row still capped below its maximum keeps it.
	const qualified = [...unqualified, manyReferencesClass];
	const leaves = coverage({ rows, qualified });
	expect(references(leaves.items, "minimax-h3-image")).toEqual([]);
	expect(references(leaves.items, "nano-banana-pro-edit")).toEqual([]);
	// Both tails were one untested class of the image family (B).
	expect(leaves.tagBlocking).toBe(pendingTails.tagBlocking - 1);
	const capped = rows.map((row) =>
		row.model === "minimax-h3-image" && row.references
			? { ...row, references: { ...row.references, max: 10 } }
			: row,
	);
	expect(references(coverage({ rows: capped, qualified }).items, "minimax-h3-image")).toEqual([
		["11–16", "pending", "G6b: more than 10 references", undefined],
	]);
	// The nine rows outside G6b's slice keep their whole ranges, pending with their reasons.
	for (const model of ["gpt-image-2.5-fixed", "gpt-image-2.6-sunburst"])
		expect(references(result.items, model)).toEqual([
			["1–16", "pending", "no evidence of one output: question 9", undefined],
		]);
	for (const model of ["nano-banana-2-new-edit", "nano-banana-2-official-edit"])
		expect(references(result.items, model)).toEqual([
			["1–14", "pending", "no evidence of one output (page reviewed, silent)", undefined],
		]);
	// A documented maximum of 10 or less is offered whole: no item.
	expect(references(injected.items, "flux-3-klein-edit")).toEqual([]);
	// A key that is not eligible gets one pending item for its range, with its key's reasons.
	expect(references(result.items, "flux-2-flex-edit")).toEqual([
		["1–8", "pending", "no evidence of one output (page reviewed, silent)", undefined],
	]);
	expect(references(result.items, "nano-banana-edit")).toEqual([
		["1–…", "pending", "no evidence of one output (page reviewed, silent)", undefined],
	]);
	// A closed-absent edit covered from G6 offers its documented 1–5 whole: no item.
	expect(references(result.items, "mai-image-2.7")).toEqual([]);
	// Until ideogram-v4.6-edit qualifies it (T8), Ideogram's second-role reference input waits,
	// one item per edit key.
	const beforeT8 = coverage({
		rows,
		qualified: qualifiedClasses().filter((name) => name !== secondRoleClass),
	});
	expect(
		beforeT8.items
			.filter(
				(item) =>
					item.option === "reference_image_urls" &&
					item.provider === "poyo" &&
					item.operation === "reference-image-edit",
			)
			.map(({ model, operation, slice, state, reason }) => [
				model,
				operation,
				slice,
				state,
				reason,
			]),
	).toEqual(
		["ideogram-v4.5-edit", "ideogram-v4.6-edit"].map((model) => [
			model,
			"reference-image-edit",
			"G6b",
			"pending",
			"class not yet qualified: second-role reference",
		]),
	);
	// Bound by its role notes (T6), the input still waits for its class; once qualified it leaves,
	// and a row whose notes no longer bind keeps it.
	const second = (items: readonly CoverageItem[]) =>
		items.filter(
			(item) =>
				item.option === "reference_image_urls" &&
				item.provider === "poyo" &&
				item.operation === "reference-image-edit",
		);
	const roles = qualifiedClasses();
	expect(roles).toContain(secondRoleClass);
	expect(second(result.items)).toEqual([]);
	const unbound = rows.map(({ guides: _guides, ...row }) => row);
	expect(second(coverage({ rows: unbound, qualified: roles }).items)).toHaveLength(2);
	// Verified keys offer their documented maximum, and mask edits stay with Phase 3.
	for (const model of ["seedream-5.5", "z-image"])
		expect(references(result.items, model)).toEqual([]);
	expect(references(result.items, "gpt-4o-image-edit", "mask-image-edit")).toEqual([]);
	expect(references(result.items, "flux-3-klein", "text-to-image")).toEqual([]);
});

test("a stale Kling edit price basis reopens the image elements class and its entire range", () => {
	const changed = rows.map((row) =>
		row.model === "kling-4.0-image" ? { ...row, basis: "changed" } : row,
	);
	const stale = coverage({ rows: changed });
	expect(stale.tag).toContainEqual(
		expect.objectContaining({ kind: "B", family: "Poyo.ai image", class: "elements" }),
	);
	const edit = stale.items.find(
		(item) =>
			item.model === "kling-4.0-image" &&
			item.operation === "reference-image-edit" &&
			item.option === "kling_elements",
	);
	expect(edit).toBeDefined();
	expect(edit?.values).toBeUndefined();
	expect(stale.items).toContainEqual(
		expect.objectContaining({
			model: "kling-4.0-image",
			operation: "sequential-image-set",
			option: "kling_elements",
			state: "pending",
		}),
	);
	const key = expandKeys().find(
		(key) => key.model === "kling-4.0-image" && key.operation === "reference-image-edit",
	);
	const kling = changed.find((row) => row.model === key?.model);
	if (!key || !kling || !edit) throw new Error("Missing Kling edit.");
	expect(inputObligations(key, kling, edit.slice)).toContainEqual(edit);
});

test.each(["page", "guide"] as const)(
	"a changed Kling %s withdraws pair subjects alone",
	(source) => {
		const pages = klingSubjectPins.pages as Record<string, string>;
		const guide = klingSubjectPins.guide as { section: string };
		const [url] = Object.keys(pages);
		const [digest, section] = [pages[url], guide.section];
		const pairRow = () => {
			const row = deriveRows().find(({ model }) => model === "kling-3.0/standard");
			const queued = row && queueRow(row, "first-and-last-frame-to-video");
			if (!queued || typeof queued === "string") throw new Error("Missing pair.");
			return queued;
		};
		const { subjects, ...before } = pairRow();
		expect(subjects).toBeTrue();
		try {
			if (source === "page") pages[url] = "0".repeat(64);
			else guide.section = "0".repeat(64);
			// The pair itself keeps every field and its digest.
			expect(pairRow()).toStrictEqual(before);
			const next = coverage({ rows: deriveRows() });
			const items = next.items.filter(
				(item) =>
					item.model === "kling-3.0/standard" && item.operation === "first-and-last-frame-to-video",
			);
			expect(items.find((item) => !item.option)?.state).toBe("contract-covered");
			expect(items.filter((item) => item.state === "verified")).toEqual([]);
			expect(items.find((item) => item.option === "kling_elements")?.state).toBe("pending");
			expect(next.tagBlocking).toBe(result.tagBlocking + 1);
		} finally {
			pages[url] = digest;
			guide.section = section;
		}
	},
);

test.each(["series-elements-rest", "series-elements-catalog", "elements-rest"])(
	"withdrawing the Kling %s rule reopens grouped series but preserves ordinary generation",
	(suffix) => {
		const rule = reviewedRules.find((item) => item.id === `kling-4.0-image-${suffix}`);
		const kling = rows.find((row) => row.model === "kling-4.0-image");
		if (!rule || !kling) throw new Error("Missing Kling rule or row");
		const { operations } = rule;
		try {
			Object.assign(rule, { operations: [] });
			const series = queueRow(kling, "sequential-image-set");
			if (typeof series === "string") throw new Error(series);
			const next = coverage({ rows });
			const item = next.items.find(
				(item) =>
					item.model === kling.model &&
					item.operation === "sequential-image-set" &&
					item.option === "kling_elements",
			);
			expect(series.references?.elements).toBeUndefined();
			expect(item?.state).toBe("pending");
			// Losing the edit representative reopens the entire class instead of one option.
			expect(next.tag).toContainEqual(
				expect.objectContaining(
					suffix === "elements-rest"
						? { kind: "B", family: "Poyo.ai image", class: "elements" }
						: { kind: "C", key: expect.objectContaining(series.key) },
				),
			);
		} finally {
			Object.assign(rule, { operations });
		}
	},
);

test("Kling image elements leave no key pending", () => {
	const all = result.items.filter(
		(item) => item.option === "elements" || item.option === "kling_elements",
	);
	const elements = all.filter(
		(item) => item.model.endsWith("-image") || item.model.endsWith("-image-edit"),
	);
	const pair = all.filter(
		(item) =>
			item.model === "kling-3.0/standard" && item.operation === "first-and-last-frame-to-video",
	);
	expect(pair.map(({ state, values }) => [state, values])).toEqual([
		["verified", "1–3 public subjects with both frames, 2–4 image views or one video each"],
		["unknown", "above 3 subjects"],
	]);
	const video = all.filter(
		(item) => !elements.includes(item) && !pair.includes(item) && item.state !== "verified",
	);
	// Each source limits elements to other modes on text-to-video, so the 8 text keys emit none.
	expect(video.filter((item) => item.operation === "text-to-video")).toEqual([]);
	// Kling O3's six frame keys and Kling 4.0's three across base and Flash narrow them too.
	expect(video).toHaveLength(20);
	expect(
		video.every(
			(item) => item.state === "pending" && item.reason === "P3 · character and object elements",
		),
	).toBe(true);
	expect([...new Set(video.map((item) => item.model))].sort()).toEqual([
		"kling-3.0-motion-control",
		"kling-3.0/4K",
		"kling-3.0/pro",
		"kling-3.0/standard",
		"kling-4.0",
		"kling-4.0-flash",
		"kling-o3/4K",
		"kling-o3/pro",
		"kling-o3/standard",
	]);
	expect(
		elements.map(({ model, operation, option, state, reason }) => [
			model,
			operation,
			option,
			state,
			reason,
		]),
	).toEqual([
		[
			"kling-4.0-image",
			"reference-image-edit",
			"kling_elements",
			"verified",
			"Kling Image 4.0 edit fixtures through position 31",
		],
		[
			"kling-4.0-image",
			"sequential-image-set",
			"kling_elements",
			"contract-covered",
			"Kling Image 4.0 edit elements with the ordered series through position 31",
		],
		[
			"kling-o1-image-edit",
			"reference-image-edit",
			"elements",
			"contract-covered",
			"Kling Image 4.0 edit elements, sent with named views",
		],
		[
			"kling-o1-image-edit",
			"reference-image-edit",
			"elements",
			"unknown",
			"Poyo.ai does not document how many elements this model accepts",
		],
		[
			"kling-o3-image",
			"text-to-image",
			"elements",
			"contract-covered",
			"Kling Image 4.0 edit elements, sent with named views",
		],
		[
			"kling-o3-image",
			"text-to-image",
			"elements",
			"unknown",
			"Poyo.ai does not document how many elements this model accepts",
		],
		[
			"kling-o3-image-edit",
			"reference-image-edit",
			"elements",
			"contract-covered",
			"Kling Image 4.0 edit elements, sent with named views",
		],
		[
			"kling-o3-image-edit",
			"reference-image-edit",
			"elements",
			"unknown",
			"Poyo.ai does not document how many elements this model accepts",
		],
	]);
});

test("a disputed pair is one question-8 item, emitted only once its key has a covered path", () => {
	const flare = rows.find((row) => row.model === "gpt-image-2.5-flare") as DerivedRow;
	const size = flare.options.find((option) => option.field === "size") as DerivedOption;
	const key = {
		provider: "poyo" as const,
		model: "gpt-image-2.5-flare",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
		verified: false,
	};
	// Before the row projects, the size option is one pending item, with no question-8 item.
	expect(
		optionObligations(key, flare, size, undefined, "G6").map(({ state, question }) => [
			state,
			question,
		]),
	).toEqual([["pending", undefined]]);
	// An injected covered path emits the pair beside the offered values and the custom branch.
	const offered = { size: { values: size.domain.values ?? [] } };
	const items = optionObligations(key, flare, size, offered, "G6", "contract-covered");
	expect(items.map(({ values, state, question }) => [values, state, question])).toEqual([
		["custom sizes", "pending", undefined],
		['size "auto" with resolution "2K", "4K"', "unknown", 8],
		[range(size), "contract-covered", undefined],
	]);
	const pair = items.find((item) => item.question === 8);
	expect(pair?.evidence).toContain("schema: auto lets the model choose the size at any resolution");
	expect(pair?.evidence).toContain("billing: auto size only supports 1K");
});
const range = (option: DerivedOption) =>
	(option.domain.values ?? []).map((value) => JSON.stringify(value)).join(", ");

test("a boolean narrowed to one value and an excluded option add no obligation on that operation", () => {
	const kling = result.items.filter(
		(item) => item.model === "kling-4.0-image" && item.option === "enable_sequential",
	);
	expect(kling).toEqual([]);
	const excluded = (model: string, option: string) =>
		result.items.filter(
			(item) =>
				item.model === model && item.option === option && item.operation === "reference-image-edit",
		);
	expect(excluded("minimax-h3-image", "enable_prompt_expansion")).toEqual([]);
	expect(excluded("mai-image-2.6", "size")).toEqual([]);
	expect(excluded("mai-image-2.6-flash", "resolution")).toEqual([]);
	expect(
		result.items.filter(
			(item) => item.model === "minimax-h3-image" && item.option === "enable_prompt_expansion",
		).length,
	).toBe(1);
});

test("each gpt Flare and Sunburst text-to-image key, now covered, holds its question-8 auto pair", () => {
	const pairs = result.items.filter((item) => item.question === 8 && item.option === "size");
	expect(
		pairs.map(({ model, operation, values, state }) => [model, operation, values, state]),
	).toEqual(
		[
			"gpt-image-2.5-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.6-sunburst",
		].map((model) => [model, "text-to-image", 'size "auto" with resolution "2K", "4K"', "unknown"]),
	);
	for (const pair of pairs) {
		expect(pair.evidence).toContain("billing: auto size only supports 1K");
		expect(pair.evidence).toContain(
			"schema: auto lets the model choose the size at any resolution",
		);
	}
});

test("mai-image-2.7 text-to-image is verified for custom sizes, and the released ranges add no item", () => {
	const key = result.items.find(
		(item) => item.model === "mai-image-2.7" && item.operation === "text-to-image" && !item.option,
	);
	expect(key).toMatchObject({ state: "verified", reason: "shipped operation" });
	// Seedream, FLUX.1 and Wan 2.7 leave their custom ranges unknown under question 11.
	const custom = result.items.filter(
		(item) => item.provider === "poyo" && item.option === "size" && item.values === "custom sizes",
	);
	expect(
		custom.every(
			(item) =>
				(item.model.startsWith("seedream-") ||
					["flux-dev", "flux-schnell", "wan-2.7-image", "wan-2.7-image-pro"].includes(
						item.model,
					)) &&
				item.question === 11,
		),
	).toBe(true);
});

test("the catalog snapshot pins uncovered items and release blockers by kind", () => {
	expect(uncovered(result.items)).toEqual({
		pending: 1489,
		envelope: 278,
		withoutPath: 776,
		total: 2543,
	});
	expect(result.tagBlocking).toBe(646);
	expect(result.blocking).toEqual({ A: 390, B: 0, "B-local": 0, C: 100, D: 156, E: 0 });
	expect(result.listed.filter((gap) => gap.category === 1)).toHaveLength(36);
});

test("localized Ideogram verifies public links and leaves local files as its only blocker", () => {
	const key = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route: "POST /api/generate/submit",
		operation: "localized-mask-image-edit",
	} as const;
	const profile = derivedVerifiedOperations.find((entry) => sameKey(entry.key, key));
	expect(profile?.classes).toEqual(["mask"]);
	expect(qualifiedClasses()).toContain("mask");
	expect(qualifiedClasses(undefined, "toapis")).not.toContain("mask");
	const items = result.items.filter((item) => sameKey(item, key));
	expect(items.filter(({ state }) => state === "verified").map(({ option }) => option)).toEqual([
		undefined,
		"n",
		"prompt",
		"quality",
		"seed",
		"size",
		"image_urls",
		"mask_url",
		"reference_image_urls",
	]);
	const local = items.filter(({ state }) => state === "pending");
	expect(local).toMatchObject([{ option: "mask_url", values: "local files" }]);
	expect(result.tag.filter((item) => item.key && sameKey(item.key, key))).toMatchObject([
		{ kind: "C", reason: local[0].reason },
	]);
	for (const model of ["ideogram-v4.5-edit", "ideogram-v4.6-edit"])
		expect(
			result.tag.find(
				(item) => item.key?.model === model && item.key.operation === "mask-image-edit",
			)?.kind,
		).toBe("A");
	const withdrawn = coverage({
		rows,
		qualified: qualifiedClasses().filter((name) => name !== "mask"),
	});
	expect(withdrawn.tag.filter((item) => item.kind === "B")).toMatchObject([
		{ family: "Poyo.ai image", class: "mask", key },
	]);
});

test("localized coverage withdraws on missing evidence and detects omitted controls", () => {
	const operation = "localized-mask-image-edit";
	const changed = rows.map((row) =>
		row.model === "ideogram-v4.6-edit" ? { ...row, guides: undefined } : row,
	);
	const held = coverage({ rows: changed });
	expect(held.tag.filter((item) => item.key?.operation === operation)).toMatchObject([
		{ kind: "A", reason: expect.stringContaining("Ideogram mask evidence changed") },
	]);
	expect(
		held.items.filter((item) => item.operation === operation && item.state === "verified"),
	).toEqual([]);
	const reduced = coverage({
		rows,
		offered: verifiedOptions.map((entry) =>
			entry.key.operation === operation
				? { ...entry, offered: { size: entry.offered.size } }
				: entry,
		),
	});
	expect(
		reduced.items
			.filter((item) => item.operation === operation && item.state === "pending")
			.map(({ option }) => option),
	).toEqual(["n", "prompt", "quality", "seed", "mask_url"]);
});

test("the release count increases when either G6b registration is removed", () => {
	const unqualified = coverage({
		rows,
		qualified: qualifiedClasses().filter((name) => name !== secondRoleClass),
	});
	// Both Ideogram edits' items are one untested class of the image family.
	expect(unqualified.tagBlocking).toBe(result.tagBlocking + 1);
	expect(
		unqualified.items
			.filter(
				(item) =>
					item.option === "reference_image_urls" &&
					item.provider === "poyo" &&
					item.operation === "reference-image-edit",
			)
			.map(({ model }) => model),
	).toEqual(["ideogram-v4.5-edit", "ideogram-v4.6-edit"]);
	const unregistered = coverage({
		rows,
		qualified: qualifiedClasses().filter((name) => name !== manyReferencesClass),
	});
	expect(unregistered.tagBlocking).toBe(result.tagBlocking + 1);
	expect(
		unregistered.items
			.filter((item) => item.reason === "G6b: more than 10 references")
			.map(({ model, values }) => [model, values]),
	).toEqual([
		["minimax-h3-image", "11–16"],
		["nano-banana-3", "11–14"],
		["nano-banana-pro-edit", "11–14"],
	]);
});

test("the G7 representatives leave both G6b classes unqualified", () => {
	const g7 = coverage({ rows, qualified: qualifiedClasses(g7Representatives) });
	expect(uncovered(g7.items)).toEqual({
		envelope: 278,
		pending: 1495,
		withoutPath: 776,
		total: 2549,
	});
	// Without G6b's two registrations, each class is one more B item.
	expect(g7.tagBlocking).toBe(result.tagBlocking + 2);
	// Question 9 holds eight edit keys: G5's two and the six gpt-image-2.5/2.6 edits.
	expect(
		result.items.filter((item) => !item.option && item.question === 9).map(({ model }) => model),
	).toHaveLength(8);
	// The inventory lists the four disputed auto pairs, each with the schema and billing quotes.
	const inventory = readFileSync(inventoryPath, "utf8");
	const section = inventory
		.split("<!-- catalog:coverage disputed-combinations -->")[1]
		?.split("<!-- /catalog:coverage -->")[0];
	const lines = (section ?? "").split("\n").filter((line) => line.startsWith("| `"));
	expect(lines.map((line) => line.split(" | ")[0].slice(3, -1))).toEqual([
		"gpt-image-2.5-flare",
		"gpt-image-2.5-sunburst",
		"gpt-image-2.6-flare",
		"gpt-image-2.6-sunburst",
	]);
	for (const line of lines) {
		expect(line).toContain('size "auto" with resolution "2K", "4K"');
		expect(line).toContain(
			"schema: auto lets the model choose the size at any resolution and is billed at 1K",
		);
		expect(line).toContain("billing: auto size only supports 1K");
	}
});

test("a custom range that crosses Gallery's limit is one envelope item for the whole range", () => {
	const minimax = rows.find((row) => row.model === "minimax-h3-image") as DerivedRow;
	const size = minimax.options.find((option) => option.field === "size") as DerivedOption;
	const over: DerivedOption = {
		...size,
		custom: {
			state: "pending",
			reason: "custom sizes cross Gallery's image limits",
			envelope: true,
		},
	};
	const key = {
		provider: "poyo" as const,
		model: "minimax-h3-image",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
		verified: false,
	};
	const items = optionObligations(
		key,
		minimax,
		over,
		{ size: { values: size.domain.values ?? [] } },
		"G6",
		"contract-covered",
	);
	const custom = items.find((item) => item.values === "custom sizes");
	expect(custom).toMatchObject({ state: "pending", envelope: true });
	expect(items.filter((item) => item.envelope)).toHaveLength(1);
	expect(itemKind(custom as CoverageItem, minimax, () => true)).toEqual({ kind: "D" });
});

describe("G14's obligations on text-to-video (G7 T11; G14 §8 tests 2, 3 and 7, Appendix A3)", () => {
	const text = (model: string) =>
		result.items.filter(
			(item) =>
				item.provider === "poyo" && item.model === model && item.operation === "text-to-video",
		);
	const cell = (ratio: string | null, tier: string) =>
		ratio ? `"${ratio}" × "${tier}"` : `"${tier}"`;
	/** A3's bucket for one item: E, P (the D6 codec reason), R (another pending reason) or W. */
	const bucket = (item: CoverageItem | undefined) => {
		if (!item) return "none";
		if (item.state === "unknown" && item.question === 11) return "W";
		if (item.state !== "pending") return item.state;
		if (item.envelope) return "E";
		return item.reason?.startsWith("D6 codec") ? "P" : "R";
	};
	const cells = (model: string, pairs: readonly (readonly [string | null, string])[]) =>
		pairs.map(([ratio, tier]) =>
			bucket(
				text(model).find(
					(item) =>
						item.option === (ratio ? "aspect_ratio × resolution" : "resolution") &&
						item.values?.startsWith(cell(ratio, tier)),
				),
			),
		);
	const every = (ratios: readonly string[], tiers: readonly string[]) =>
		tiers.flatMap((tier) => ratios.map((ratio) => [ratio, tier] as const));
	const all = ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];

	test("test 2: the G14b and G14c text qualifications remove their exact envelope items", () => {
		expect(
			cells("flux-3/text-to-video", every(["16:9", "9:16", "21:9", "2:1"], ["1080p"])),
		).toEqual(Array(4).fill("none"));
		expect(cells("seedance-2", every(["21:9", "4:3", "3:4"], ["1080p"]))).toEqual(
			Array(3).fill("none"),
		);
	});

	test("test 3: D6 codec cells are pending with the codec reason, never envelope or unknown", () => {
		expect(cells("seedance-2.5", every(all, ["1080p", "4k"]))).toEqual(Array(14).fill("P"));
		expect(cells("seedance-2", every(all, ["4k"]))).toEqual(Array(7).fill("P"));
		const hdr = text("kling-4.0").filter(
			(item) => item.option?.includes(" × ") && item.values?.includes('"hdr"'),
		);
		expect(hdr).toHaveLength(15);
		expect(
			hdr.every(
				(item) => item.state === "pending" && item.reason === "D6 codec: 10-bit HEVC or HDR",
			),
		).toBe(true);
	});

	test("test 7: each A3 line reports its After G8b bucket on the text operation", () => {
		// Lines 1, 3 and 4: over the frame caps, envelope. G14c qualifies line 5.
		expect(cells("ltx-2.5-fast", every(["16:9", "9:16", "auto"], ["4k", "1440p"]))).toEqual(
			Array(6).fill("E"),
		);
		expect(cells("veo3.1-lite", [["16:9", "4k"]])).toEqual(["E"]);
		expect(cells("seedance-2", every(["21:9"], ["1080p"]))).toEqual(["none"]);
		// Lines 6 and 7: codec cells (test 3). Lines 8 and 9: Kling 4.0 offers SDR only.
		expect(bucket(text("kling-4.0").find((item) => !item.option))).toBe("contract-covered");
		// Lines 10 to 13: no stated 4K frame, W; line 13's text cells are W once G7's disposition
		// clears the text key.
		expect(cells("veo3.1-lite", [["9:16", "4k"]])).toEqual(["W"]);
		for (const model of ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash"])
			expect([model, ...cells(model, every(["16:9", "9:16"], ["4k"]))]).toEqual([model, "W", "W"]);
		// Veo 3.1 Fast's and Quality's lines left with their keys, provider unsupported since their
		// retirement (2026-12-10).
		for (const model of ["veo3.1-fast", "veo3.1-quality"]) {
			expect([model, ...cells(model, every(["16:9", "9:16"], ["4k"]))]).toEqual([
				model,
				"none",
				"none",
			]);
			expect(text(model).find((item) => !item.option)).toMatchObject({ state: "unsupported" });
		}
		// The rows whose WebM example hold lifted on documentation (2026-12-10) queue, and their 4k
		// cells have no stated frame: W.
		for (const model of ["veo3.1-fast-official", "veo3.1-quality-official", "omni-flash"])
			expect([model, ...cells(model, every(["16:9", "9:16"], ["4k"]))]).toEqual([model, "W", "W"]);
		// Line 14: Poyo.ai documents the 4K rows' native 4K, over the caps on every cell. Their model
		// pages record one output (2026-12-10), and still neither key queues (no offered cell).
		for (const model of ["kling-3.0/4K", "kling-o3/4K"]) {
			expect(text(model).find((item) => !item.option)).toMatchObject({
				state: "pending",
				reason: "G7",
			});
			const derived = rows.find((candidate) => candidate.model === model) as DerivedRow;
			expect(derived.outputPending?.["text-to-video"]).toBeUndefined();
			expect([model, queueRow(derived, "text-to-video")]).toEqual([model, "no offered cell"]);
		}
		expect(bucket(text("kling-o3/4K").find((item) => item.option === "aspect_ratio"))).toBe("R");
		// Line 15: hailuo-03's 2K is not found.
		expect(bucket(text("hailuo-03").find((item) => item.option === "resolution"))).toBe("W");
		// Line 17a: seedance-1.0-pro's recorded 1.0-series bound holds its text 1080p over the caps.
		expect(cells("seedance-1.0-pro", [[null, "1080p"]])).toEqual(["E"]);
		// Lines 18 to 20: no stated frame.
		expect(cells("flux-3-max/text-to-video", every(["21:9", "2:1"], ["1080p"]))).toEqual([
			"W",
			"W",
		]);
		expect(cells("h3-max-turbo", [["21:9", "1080p"]])).toEqual(["W"]);
		expect(
			text("h3-max-turbo").find((item) => item.values?.startsWith('"21:9" × "1080p"'))?.values,
		).toBe('"21:9" × "1080p", "1080P"');
		expect(cells("h3-max", every(["21:9", "4:3", "3:4"], ["1080p"]))).toEqual([
			"none",
			"none",
			"none",
		]);
		expect(cells("happy-horse-1.1", every(["21:9", "9:21"], ["1080p"]))).toEqual(["W", "W"]);
		expect(cells("pixverse-v6-max", [["21:9", "1080p"]])).toEqual(["W"]);
		// seedance-1.5-pro's line left with its keys, provider unsupported since its retirement (31c3c39).
		expect(cells("seedance-1.5-pro", [["21:9", "1080p"]])).toEqual(["none"]);
		// Line 21: Standard has measured limits for Auto at the two lower tiers.
		expect(cells("seedance-2", every(["auto"], ["480p", "720p", "1080p"]))).toEqual([
			"none",
			"none",
			"W",
		]);
		expect(cells("wan3.0-text-to-video", every(["adaptive"], ["480p", "720p", "1080p"]))).toEqual([
			"W",
			"W",
			"W",
		]);
		for (const model of ["ltx-2.5-fast", "ltx-2.5-pro", "kling-4.0-flash"])
			expect([model, ...cells(model, every(["auto"], ["720p", "1080p"]))]).toEqual([
				model,
				"none",
				"none",
			]);
		// Lines 23 and 23a: excluded by reviewed overrides, no item.
		expect(cells("seedance-2-fast", every(all, ["1080p", "4k"]))).toEqual(Array(14).fill("none"));
		expect(cells("veo3.1-lite-official", every(["16:9", "9:16"], ["4k"]))).toEqual([
			"none",
			"none",
		]);
	});

	test("held keys: W only when the hold is the only blocker, R for kling-1.6, and no offered key holds", () => {
		for (const model of ["hailuo-02-pro", "grok-imagine"])
			expect(text(model).find((item) => !item.option)).toMatchObject({
				state: "unknown",
				question: 11,
			});
		expect(text("wan2.2-text-to-video-fast")).toMatchObject([
			{ state: "contract-covered" },
			{ option: "aspect_ratio", state: "contract-covered" },
			{ option: "prompt", state: "contract-covered" },
			{ option: "resolution", state: "contract-covered" },
			{ option: "seed", state: "unknown", question: 11, reason: "no documented maximum" },
		]);
		for (const model of ["kling-1.6/pro", "kling-1.6/standard"])
			for (const item of text(model)) {
				expect(item).toMatchObject({ state: "pending", reason: "G7" });
				expect(item.reason).not.toContain("no evidence of one output");
			}
		const offered = new Set(
			contractOptions(rows)
				.filter(({ key }) => key.provider === "poyo" && key.operation === "text-to-video")
				.map(({ key }) => key.model),
		);
		for (const model of offered)
			expect([model, text(model).find((item) => !item.option)?.state]).toEqual([
				model,
				"contract-covered",
			]);
	});

	test("holds take text-to-video and, from G8 T4, the frame operations: later slices keep their own state", () => {
		expect(
			result.items
				.filter((item) => item.model === "runway-gen-4.5" && !item.option)
				.map((item) => [item.operation, item.state]),
		).toEqual([
			["text-to-video", "contract-covered"],
			["reference-to-video", "contract-covered"],
		]);
		const frames = ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"];
		for (const model of ["grok-imagine", "kling-2.6", "kling-2.5-turbo-pro"])
			for (const item of result.items.filter(
				(candidate) =>
					candidate.model === model && !frames.includes(candidate.operation) && !candidate.option,
			))
				expect(item.question).toBeUndefined();
		// T5 queues PixVerse's first frame beside its text-to-video.
		const pixverse = pickerRows(rows).find((entry) => entry.model === "pixverse-v6-max");
		expect(pixverse?.queue).toEqual(["text-to-video", "first-frame-to-video"]);
		expect(pickerRows(rows).find((entry) => entry.model === "kling-1.6/pro")?.reason).toBe(
			"Poyo.ai does not document this model's video frame size",
		);
	});

	test("Kling 4.0 verifies just the two reference subsets and keeps the remaining holds", () => {
		const references = result.items.filter(
			(i) => i.provider === "poyo" && i.operation === "reference-to-video",
		);
		const standard = references.filter((i) => i.model === "kling-4.0");
		expect(
			standard.filter((i) => i.option && i.state === "verified").map((i) => [i.option, i.values]),
		).toEqual([
			["image_urls", "one start with references, up to ten links including views"],
			["kling_elements", "1–4 image subjects with references, 2–4 views each, up to ten links"],
		]);
		expect(standard.filter((i) => i.state === "contract-covered").map((i) => i.option)).toEqual([
			"aspect_ratio",
			"duration",
			"prompt",
			"resolution",
		]);
		for (const model of ["kling-4.0", "kling-4.0-flash"]) {
			for (const option of ["image_urls", "kling_elements", "reference_video_urls"])
				expect(references).toContainEqual(
					expect.objectContaining({ model, option, state: "pending" }),
				);
		}
		expect(
			references.filter(
				(i) => i.model.startsWith("kling-") && i.model !== "kling-4.0" && i.state === "verified",
			),
		).toEqual([]);
		expect(
			result.tag
				.filter((t) => t.key?.model === "kling-4.0" && t.key.operation === "reference-to-video")
				.map((t) => [t.kind, t.reason]),
		).toEqual([
			["C", "P3 · video or audio references"],
			["D", "1080p × auto: no stated frame"],
		]);
	});

	test("exactly 20 pending video kling_elements items, none on the eight narrowed text keys", () => {
		const elements = result.items.filter(
			(item) =>
				item.option === "kling_elements" &&
				item.state === "pending" &&
				item.operation !== "text-to-image",
		);
		const video = elements.filter(
			(item) => rows.find((row) => row.model === item.model)?.media === "video",
		);
		// G8 T3 narrows kling-o3's frame keys and Kling 4.0 Flash's first frame (30 → 23).
		// Kling 3.0 Standard pairs offer named subjects.
		expect(video).toHaveLength(20);
		expect(video.filter((item) => item.operation === "text-to-video")).toEqual([]);
	});
});

describe("typed ToAPIs rows in coverage (G10a T4)", () => {
	const toapis = toapisRows();
	const toapisRow = (model: string) => toapis.find((row) => row.model === model) as DerivedRow;
	const toapisKey = (model: string, operation = "text-to-image") => ({
		provider: "toapis" as const,
		model,
		route: "POST /v1/images/generations",
		operation,
		verified: false,
	});
	const ofToapis = (model: string, option?: string) =>
		result.items.filter(
			(item) => item.provider === "toapis" && item.model === model && item.option === option,
		);

	test("ToAPIs Muse Image 2 covers both text and ordered edits", () => {
		const model = "muse-image-2";
		const edit = "reference-image-edit";
		const text = "text-to-image";
		const items = result.items.filter((item) => item.provider === "toapis" && item.model === model);
		expect(items.map(({ operation, option, state }) => [operation, option, state])).toEqual([
			[text, undefined, "contract-covered"],
			[text, "prompt", "unknown"],
			[text, "resolution", "contract-covered"],
			[text, "size", "unknown"],
			[text, "size", "contract-covered"],
			[edit, undefined, "contract-covered"],
			[edit, "prompt", "unknown"],
			[edit, "resolution", "contract-covered"],
			[edit, "size", "unknown"],
			[edit, "size", "contract-covered"],
		]);
	});

	test("Muse Image 2 keeps pixels outside Gallery’s bounds under C", () => {
		const model = "muse-image-2";
		expect(ofToapis(model, "size").filter((item) => item.state === "unknown")).toMatchObject([
			{ values: "custom sizes beyond Gallery limits", question: 11 },
			{ values: "custom sizes beyond Gallery limits", question: 11 },
		]);
		const holds = (report: typeof result) =>
			report.tag
				.filter(({ key }) => key?.provider === "toapis" && key.model === model)
				.map(({ kind, key }) => [kind, key?.operation]);
		expect(holds(result)).toEqual([
			["C", "text-to-image"],
			["C", "reference-image-edit"],
		]);
		const rows = toapisRows().map((row) =>
			row.model !== model
				? row
				: {
						...row,
						options: row.options.map((option) =>
							option.field === "size" ? { ...option, custom: undefined } : option,
						),
					},
		);
		expect(holds(coverage({ toapis: [...rows, ...toapisVideoCoverageRows()] }))).toEqual([]);
		// A tier Gallery cannot save stays a Gallery hold.
		expect(
			result.tag.filter(
				({ kind, key }) =>
					kind === "D" && key?.provider === "toapis" && key.model === "kling-image-4.0",
			),
		).toHaveLength(2);
	});

	test("ordinary edits have their own options and other operations stay untyped", () => {
		expect(ofToapis("minimax-h3-image", "size").map(({ operation }) => operation)).toEqual([
			"text-to-image",
			"reference-image-edit",
		]);
		expect(
			ofToapis("minimax-h3-image", "disable_prompt_enhanced").map(({ operation }) => operation),
		).toEqual(["text-to-image"]);
		expect(
			ofToapis("kling-image-4.0", "resolution")
				.filter(({ envelope }) => envelope)
				.map(({ operation }) => operation),
		).toEqual(["text-to-image", "reference-image-edit"]);
	});

	test("ToAPIs 8K output holds and one-output gaps are counted by exact operation", () => {
		const kling = result.tag.filter(
			({ key, kind }) =>
				kind === "D" && key?.provider === "toapis" && key.model === "kling-image-4.0",
		);
		expect(kling.map(({ key }) => key?.operation)).toEqual([
			"text-to-image",
			"reference-image-edit",
		]);
		const kontext = result.listed.filter(
			({ key }) => key.provider === "toapis" && key.model.startsWith("flux-kontext"),
		);
		expect(kontext.map(({ category, key }) => [category, key.model, key.operation])).toEqual([
			[1, "flux-kontext-max", "text-to-image"],
			[1, "flux-kontext-max", "reference-image-edit"],
			[1, "flux-kontext-pro", "text-to-image"],
			[1, "flux-kontext-pro", "reference-image-edit"],
		]);
	});

	test("Standard keeps a Gallery delivery hold on both keys even if 8K clears", () => {
		const model = "gemini-nano-banana-3";
		const cleared = toapis.map((row) =>
			row.model !== model
				? row
				: {
						...row,
						options: row.options.map((option) =>
							option.field === "metadata.resolution" ? { ...option, held: undefined } : option,
						),
					},
		);
		const after = coverage({ rows, toapis: [...cleared, ...toapisVideoCoverageRows()] });
		for (const report of [result, after]) {
			const holds = report.tag.filter(({ kind, key }) => kind === "D" && key?.model === model);
			expect(holds.map(({ key }) => key?.operation)).toEqual([
				"text-to-image",
				"reference-image-edit",
			]);
			for (const { reason } of holds) {
				expect(reason).toContain("multiple deliveries");
				expect(reason.includes("8K")).toBe(report === result);
			}
		}
	});

	test("an unknown provider cannot inherit a reference qualification or slice", () => {
		const key = toapisKey("minimax-h3-image", "reference-image-edit");
		const unknown = { ...key, provider: "unregistered" } as unknown as typeof key;
		expect(() =>
			inputObligations(unknown, toapisRow(key.model), "G10b", "contract-covered", []),
		).toThrow("No coverage policy for unregistered");
	});

	test("ToAPIs and Poyo qualify their larger reference counts independently", () => {
		const noLarge = (provider: "poyo" | "toapis") =>
			qualifiedClasses(undefined, provider).filter((name) => name !== manyReferencesClass);
		const noToapis = coverage({ rows, toapisQualified: noLarge("toapis") });
		const newBlockers = noToapis.items.filter(
			({ reason }) => reason === "G10b: more than 10 references",
		);
		expect(newBlockers).toHaveLength(18);
		expect(newBlockers.every(({ provider }) => provider === "toapis")).toBe(true);
		expect(
			noToapis.tag
				.filter(({ kind, class: name }) => kind === "B" && name === manyReferencesClass)
				.map(({ family }) => family),
		).toEqual(["ToAPIs image"]);
		const noPoyo = coverage({ rows, qualified: noLarge("poyo") });
		expect(
			noPoyo.items
				.filter(({ reason }) => reason === "G10b: more than 10 references")
				.map(({ provider, model }) => [provider, model]),
		).toEqual([]);
	});

	test("standard Qwen text verifies negative prompt; the other three operations inherit contract coverage", () => {
		const wire = "metadata.negative_prompt";
		expect(
			ofToapis("qwen-image-3.0", wire).map(({ operation, state, question }) => [
				operation,
				state,
				question,
			]),
		).toEqual([
			["text-to-image", "verified", undefined],
			["reference-image-edit", "contract-covered", undefined],
		]);
		expect(
			ofToapis("qwen-image-3.0-pro", wire).map(({ operation, state }) => [operation, state]),
		).toEqual([
			["text-to-image", "contract-covered"],
			["reference-image-edit", "contract-covered"],
		]);
		expect(
			ofToapis("qwen-image-3.0", "watermark").find(({ operation }) => operation === "text-to-image")
				?.state,
		).toBe("contract-covered");
		expect(
			result.tag
				.filter(({ kind, class: name }) => kind === "B" && name === "free text")
				.map(({ family }) => family),
		).toEqual([]);
	});
	test("only Gemini 3.1 Flash Official text verifies sampling", () => {
		for (const model of samplingModels) {
			for (const wire of ["metadata.temperature", "metadata.topP"])
				expect(ofToapis(model, wire).map(({ operation, state }) => [operation, state])).toEqual([
					["text-to-image", model === samplingRepresentative ? "verified" : "contract-covered"],
					["reference-image-edit", "contract-covered"],
				]);
			for (const op of ["text-to-image", "reference-image-edit"]) {
				const items = result.items.filter(
					(item) => item.provider === "toapis" && item.model === model && item.operation === op,
				);
				expect(items.filter((item) => item.state === "pending")).toEqual([]);
				expect(items.find((item) => item.option === "size")?.state).toBe("contract-covered");
				expect(
					result.tag
						.filter(
							({ key }) =>
								key?.provider === "toapis" && key.model === model && key.operation === op,
						)
						.map(({ kind }) => kind),
				).toEqual([]);
			}
		}
	});
	test("Gemini Official covers two nested reasoning fields on exactly six keys", () => {
		const { level, budget } = geminiThinking;
		for (const model of [
			"gemini-3-pro-image-official",
			samplingRepresentative,
			"gemini-nano-banana-2.1-official",
		]) {
			const flash = model === samplingRepresentative;
			const levels = flash ? '"MINIMAL", "HIGH"' : '"MINIMAL", "LOW", "MEDIUM", "HIGH"';
			const paths = [
				{ operation: "text-to-image", state: flash ? "verified" : "contract-covered" },
				{ operation: "reference-image-edit", state: "contract-covered" },
			];
			expect(ofToapis(model, "metadata.thinkingConfig")).toEqual([]);
			expect(ofToapis(model, level).filter((item) => item.question !== 8)).toMatchObject(
				paths.map((path) => ({ ...path, values: levels })),
			);
			expect(ofToapis(model, budget)).toMatchObject(
				paths.map((path) => ({ ...path, values: "0–24576" })),
			);
		}
		for (const model of [
			"gemini-2.5-flash-image-official",
			"gemini-nano-banana-3",
			"gemini-nano-banana-3-official",
		]) {
			expect(ofToapis(model, level)).toEqual([]);
			expect(ofToapis(model, budget)).toEqual([]);
		}
	});
	test("Flash disputes Low and Medium together on one guide line per operation", () => {
		const disputed = result.items.filter(
			(item) => item.option === geminiThinking.level && item.question === 8,
		);
		expect(disputed.map((item) => item.operation)).toEqual([
			"text-to-image",
			"reference-image-edit",
		]);
		for (const item of disputed) {
			expect(item).toMatchObject({
				provider: "toapis",
				model: samplingRepresentative,
				state: "unknown",
				values: '"LOW", "MEDIUM"',
			});
			expect(item.evidence).toContain("gemini-3.1-flash-official/generation");
			expect(item.evidence).toContain(
				"6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
			);
			expect(item.evidence).toContain("line 177");
			expect(item.evidence).toContain(
				"Options: `MINIMAL`, `LOW`, `MEDIUM`, `HIGH` (Gemini 3.1 Flash Image supports `MINIMAL` / `HIGH`)",
			);
			expect(itemKind(item, toapisRow(item.model), () => false)).toEqual({ kind: "none" });
		}
	});

	test("Gemini Official splits each output object into format and JPEG quality obligations", () => {
		const values = '"image/png", "image/jpeg", "image/webp"';
		for (const model of geminiOutputModels) {
			expect(ofToapis(model, "metadata.imageOutputOptions")).toEqual([]);
			expect(ofToapis(model, geminiOutput.mime)).toMatchObject([
				{
					operation: "text-to-image",
					state: model === samplingRepresentative ? "verified" : "contract-covered",
					values,
				},
				{ operation: "reference-image-edit", state: "contract-covered", values },
			]);
			expect(ofToapis(model, geminiOutput.quality)).toMatchObject([
				{ operation: "text-to-image", state: "unknown", question: 11, values: "JPEG only" },
				{ operation: "reference-image-edit", state: "unknown", question: 11, values: "JPEG only" },
			]);
		}
	});

	test("Gemini Official replaces eight held arrays with ten verified and seventy contract-covered choices", () => {
		for (const model of geminiOutputModels) {
			expect(ofToapis(model, "metadata.safetySettings")).toEqual([]);
			for (const { threshold, method } of geminiSafety) {
				for (const wire of [threshold, method])
					expect(ofToapis(model, wire).map(({ operation, state }) => [operation, state])).toEqual([
						["text-to-image", model === samplingRepresentative ? "verified" : "contract-covered"],
						["reference-image-edit", "contract-covered"],
					]);
			}
		}
	});

	test("Nano continuation verifies both 2.1 Official operations and loses coverage with its evidence", () => {
		const model = "gemini-nano-banana-2.1-official";
		const wire = "previous_task_id";
		expect(ofToapis(model, wire)).toMatchObject([
			{ operation: "text-to-image", state: "verified" },
			{ operation: "reference-image-edit", state: "verified" },
		]);
		const held = (report: typeof result) =>
			report.tag
				.filter(
					({ kind, key }) => kind === "C" && key?.provider === "toapis" && key.model === model,
				)
				.map(({ key }) => key?.operation);
		expect(held(result)).toEqual([]);
		const withdrawn = coverage({
			rows,
			toapis: [
				...toapis.map((row) => (row.model === model ? { ...row, catalog: "0".repeat(64) } : row)),
				...toapisVideoCoverageRows(),
			],
		});
		expect(held(withdrawn)).toEqual(["text-to-image", "reference-image-edit"]);
		expect(withdrawn.tagBlocking).toBe(result.tagBlocking + 2);
	});

	// Change the same control on verified text and contract-covered edits.
	function geminiStatesAfterChange(wire: string, choice: Offered | undefined) {
		const replace = (entries: typeof verifiedOptions) =>
			entries.map((entry) => {
				if (entry.key.provider !== "toapis" || entry.key.model !== samplingRepresentative)
					return entry;
				const offered = { ...entry.offered };
				if (choice) offered[wire] = choice;
				else delete offered[wire];
				return { ...entry, offered };
			});
		const reduced = coverage({
			rows,
			offered: replace(verifiedOptions),
			contract: replace(contractOptions(rows)),
		});
		return (field: string) =>
			reduced.items
				.filter(
					(item) =>
						item.provider === "toapis" &&
						item.model === samplingRepresentative &&
						item.option === field,
				)
				.map((item) => item.state);
	}

	test("missing and partial category controls lose coverage on both paths", () => {
		const { threshold, method } = geminiSafety[0];
		for (const wire of [threshold, method]) {
			for (const choice of [
				undefined,
				{ values: [wire === threshold ? "OFF" : "SEVERITY"] },
				{ values: ["SEVERITY", "PROBABILITY", "OTHER"] },
			]) {
				const states = geminiStatesAfterChange(wire, choice);
				expect(states(wire)).toEqual(["pending", "pending"]);
				if (wire === threshold && !choice) expect(states(method)).toEqual(["pending", "pending"]);
				if (wire === method) expect(states(threshold)).toEqual(["verified", "contract-covered"]);
			}
		}
	});

	test("withdrawing one Flash reasoning control leaves its sibling and the dispute intact", () => {
		const { level, budget } = geminiThinking;
		for (const choice of [
			undefined,
			{ values: ["HIGH"] },
			{ values: ["MINIMAL", "LOW", "HIGH"] },
		]) {
			const states = geminiStatesAfterChange(level, choice);
			expect(states(level)).toEqual(["unknown", "pending", "unknown", "pending"]);
			expect(states(budget)).toEqual(["verified", "contract-covered"]);
		}
		for (const choice of [
			undefined,
			{ minimum: 1, maximum: 24576 },
			{ minimum: 0, maximum: 24575 },
			{ minimum: 0, maximum: 24576, decimal: true as const },
		]) {
			const states = geminiStatesAfterChange(budget, choice);
			expect(states(level)).toEqual(["unknown", "verified", "unknown", "contract-covered"]);
			expect(states(budget)).toEqual(["pending", "pending"]);
		}
	});

	test("losing JPEG also withdraws quality while losing WebP leaves quality available", () => {
		for (const formats of [undefined, { values: ["image/png", "image/webp"] }]) {
			const states = geminiStatesAfterChange(geminiOutput.mime, formats);
			expect(states(geminiOutput.mime)).toEqual(["pending", "pending"]);
			expect(states(geminiOutput.quality)).toEqual(["pending", "pending"]);
		}
		const states = geminiStatesAfterChange(geminiOutput.mime, {
			values: ["image/png", "image/jpeg"],
		});
		expect(states(geminiOutput.mime)).toEqual(["pending", "pending"]);
		expect(states(geminiOutput.quality)).toEqual(["unknown", "unknown"]);
	});

	test("Gemini JPEG quality requires the full integer control and leaves MIME independent", () => {
		for (const choice of [
			undefined,
			{ minimum: 1, maximum: 100 },
			{ minimum: 0, maximum: 99 },
			{ minimum: 0, maximum: 100, decimal: true as const },
		]) {
			const states = geminiStatesAfterChange(geminiOutput.quality, choice);
			expect(states(geminiOutput.mime)).toEqual(["verified", "contract-covered"]);
			expect(states(geminiOutput.quality)).toEqual(["pending", "pending"]);
		}
	});

	test("withdrawal, integer substitution and narrowed decimals lose sampling coverage", () => {
		const wire = "metadata.topP";
		for (const choice of [
			undefined,
			{ minimum: 0, maximum: 1 },
			{ decimal: true as const, minimum: 0, maximum: 0.99 },
		]) {
			const states = geminiStatesAfterChange(wire, choice);
			expect(states(wire)).toEqual(["pending", "pending"]);
		}
	});
	const beforeNested = () =>
		coverage({
			rows,
			toapisQualified: qualifiedClasses(undefined, "toapis").filter(
				(name) => name !== "nested object",
			),
		});
	test("Seedream 5.0 covers both nested options for text, edits and sets", () => {
		const wire = "metadata.optimize_prompt_options";
		const representative = "doubao-seedream-5-0";
		const ordinary = ["text-to-image", "reference-image-edit"];
		const withSet = [...ordinary, "sequential-image-set"];
		for (const field of [wire, "metadata.tools"])
			expect(
				ofToapis(representative, field).map(({ operation, state }) => [operation, state]),
			).toEqual([
				["text-to-image", "verified"],
				["reference-image-edit", "contract-covered"],
				["sequential-image-set", "contract-covered"],
			]);
		for (const model of ["doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-global"]) {
			expect(ofToapis(model, wire).map(({ operation, state }) => [operation, state])).toEqual(
				ordinary.map((operation) => [operation, "contract-covered"]),
			);
		}
		for (const model of ["doubao-seedream-4-5", "doubao-seedream-5-0-lite"]) {
			expect(ofToapis(model, wire).map(({ operation, state }) => [operation, state])).toEqual(
				withSet.map((operation) => [operation, "pending"]),
			);
		}
		expect(ofToapis(representative, "metadata.watermark").map((item) => item.state)).toEqual(
			withSet.map(() => "contract-covered"),
		);
		// No uncovered Seedream tools remain to become a class blocker.
		expect(beforeNested().blocking.B).toBe(result.blocking.B);
		const incomplete = (report: typeof result) =>
			report.tag
				.filter((item) => item.kind === "C" && item.family === "ToAPIs image")
				.map(({ key }) => [key?.model, key?.operation].join(" "));
		for (const operation of ["reference-image-edit", "sequential-image-set"]) {
			const name = `${representative} ${operation}`;
			expect(incomplete(result)).not.toContain(name);
			for (const field of [wire, "metadata.tools"]) {
				const contract = contractOptions(rows).map((entry) => {
					if (
						entry.key.provider !== "toapis" ||
						entry.key.model !== representative ||
						entry.key.operation !== operation
					)
						return entry;
					const { [field]: _removed, ...offered } = entry.offered;
					return { ...entry, offered };
				});
				const withdrawn = coverage({ rows, contract });
				expect(withdrawn.blocking.C).toBe(result.blocking.C + 1);
				expect(incomplete(withdrawn)).toContain(name);
			}
		}
	});

	test("only offered Official instructions retain the unknown limit", () => {
		const wire = "metadata.systemInstruction";
		const older = "gemini-nano-banana-2.1-official";
		const newer = "gemini-nano-banana-3-official";
		for (const model of [older, newer]) {
			expect(ofToapis(model, wire).map(({ state, question }) => [state, question])).toEqual([
				["unknown", model === newer ? 6 : 10],
				["unknown", model === newer ? 6 : 10],
			]);
		}
		// Withdrawing the control or narrowing the local cap restores the omission.
		const contract = contractOptions(rows).map((entry) => {
			if (entry.key.provider !== "toapis" || entry.key.model !== older) return entry;
			const { [wire]: _instruction, ...offered } = entry.offered;
			if (entry.key.operation === "reference-image-edit") offered[wire] = { maxCodePoints: 4999 };
			return { ...entry, offered };
		});
		const withdrawn = coverage({ rows, contract });
		expect(
			withdrawn.items
				.filter((item) => item.model === older && item.option === wire)
				.map((item) => item.question),
		).toEqual([6, 6]);
		expect(
			withdrawn.tag
				.filter((item) => item.kind === "C" && item.key?.model === older)
				.map((item) => item.reason),
		).toEqual(["free text: question 6", "free text: question 6"]);
	});

	test("Poyo.ai's H3 rules never reach ToAPIs H3", () => {
		// Poyo.ai's H3 size is a reviewed rule kind; ToAPIs H3's size keeps its page's one value.
		expect(
			rows.find((row) => row.model === "minimax-h3-image")?.options.find((o) => o.field === "size")
				?.kind,
		).toBe("rule");
		const size = toapisRow("minimax-h3-image").options.find(
			(o) => o.field === "size",
		) as DerivedOption;
		expect(narrowedDomain(toapisRow("minimax-h3-image"), size, "text-to-image")).toEqual({
			values: ["auto"],
		});
		expect(ofToapis("minimax-h3-image", "size").map(({ values }) => values)).toEqual([
			'"auto"',
			'"auto"',
		]);
	});

	test("Qwen's seven named ratios are covered, and dropping one still blocks the tag", () => {
		const ratios = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
		const listed = ratios.map((ratio) => JSON.stringify(ratio)).join(", ");
		for (const model of ["qwen-image-3.0", "qwen-image-3.0-pro"])
			expect(ofToapis(model, "size").map(({ operation, values }) => [operation, values])).toEqual([
				["text-to-image", listed],
				["reference-image-edit", listed],
			]);
		const row = toapisRow("qwen-image-3.0-pro");
		const size = row.options.find((option) => option.field === "size") as DerivedOption;
		const items = optionObligations(
			toapisKey(row.model),
			row,
			size,
			{ size: { values: ratios.slice(0, -1), custom: true } },
			"G10a",
			"contract-covered",
		);
		expect(items.map(({ reason }) => reason)).toEqual(['composer omits "2:3"']);
		expect(itemKind(items[0], row, () => true)).toEqual({ kind: "C" });
		// GPT Image 2.5 gives examples only. Its domain remains open on both operations.
		expect(
			ofToapis("gpt-image-2.5-flare", "size").filter((item) => item.question === 11),
		).toHaveLength(2);
	});

	test("the prior Seedream 4.5 page bounds 4K while 4.0 leaves its dimensions unknown", () => {
		const tierItems = (model: string) => {
			const row = { ...toapisRow(model), pending: [] };
			const option = row.options.find((o) => o.field === "metadata.resolution") as DerivedOption;
			return optionObligations(
				toapisKey(model),
				row,
				option,
				{ "metadata.resolution": { values: option.domain.values ?? [] } },
				"G10a",
				"contract-covered",
			).filter((item) => item.question === 11);
		};
		expect(tierItems("doubao-seedream-4-5")).toEqual([]);
		expect(tierItems("doubao-seedream-4-0").map(({ values }) => values)).toEqual(['"4K"']);
		// Lowercase tiers match too: gpt-image-2.6 Official's 4k.
		const gpt = toapisRow("gpt-image-2.6-flare-official");
		const resolution = gpt.options.find((o) => o.field === "resolution") as DerivedOption;
		expect(
			optionObligations(
				toapisKey("gpt-image-2.6-flare-official"),
				gpt,
				resolution,
				{ resolution: { values: ["1k", "2k", "4k"] } },
				"G10a",
				"contract-covered",
			)
				.filter((item) => item.question === 11)
				.map(({ values }) => values),
		).toEqual(['"4k"']);
	});

	test("the inventory lists ToAPIs rows apart from Poyo.ai rows of the same ID", () => {
		const inventory = renderInventory(readFileSync(inventoryPath, "utf8"), coverage({ rows }));
		expect(inventory).toContain("| ToAPIs `flux-2-pro` |");
		expect(inventory).toContain("| Poyo.ai `flux-2-pro` |");
		expect(inventory).toMatch(
			/\| ToAPIs \| 5,000 code points \| [^|]*`gemini-nano-banana-2\.1`[^|]* \| `prompt` \|/,
		);
		expect(inventory).toMatch(/\| Poyo\.ai \| 5,000 code points \| [^|]* \| `prompt` \|/);
	});
});

describe("the six kinds of tag-blocking items (docs-first rule)", () => {
	const ofKind = (from: typeof result, kind: TagKind) =>
		from.tag.filter((item) => item.kind === kind);
	/** A Poyo.ai operation's tag items; ToAPIs keys of the same name are their own operations. */
	const kindsOf = (
		model: string,
		operation: string,
		from: typeof result = result,
		provider = "poyo",
	) =>
		from.tag
			.filter(
				(item) =>
					item.key?.provider === provider &&
					item.key.model === model &&
					item.key.operation === operation,
			)
			.map(({ kind }) => kind);
	const key = (model: string, operation: string) =>
		({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as const;
	const unknownCell = (cell: Record<string, string>, reason: string) =>
		({ cell, state: "unknown", reason, question: 11 }) as const;

	test("FLUX 3.1 text Auto resolves only the composer hold on each text operation", () => {
		const models = ["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"];
		const withdrawn = coverage({
			rows: rows.map((row) => (models.includes(row.model) ? { ...row, textAuto: undefined } : row)),
		});
		for (const model of models) {
			expect(kindsOf(model, "text-to-video", withdrawn)).toEqual(["C", "D"]);
			expect(kindsOf(model, "text-to-video")).toEqual(["D"]);
		}
		expect(kindsOf("flux-3.1/image-to-video", "first-frame-to-video")).toEqual(["C", "D"]);
		expect(kindsOf("flux-3.1/reference-to-video", "reference-to-video")).toEqual(["C", "D"]);
	});

	test("the count is the sum of the six kinds", () => {
		expect(Object.keys(result.blocking)).toEqual(["A", "B", "B-local", "C", "D", "E"]);
		expect(Object.values(result.blocking).reduce((a, b) => a + b, 0)).toBe(result.tagBlocking);
		expect(result.tagBlocking).toBe(result.tag.length);
		expect(result.blocking.E).toBe(0);
	});

	test("A: a Blocking operation is one item, and its options add none", () => {
		// Both the edit and the series now offer their full element limits.
		expect(kindsOf("kling-4.0-image", "sequential-image-set")).toEqual([]);
		expect(kindsOf("kling-4.0-image", "reference-image-edit")).toEqual([]);
		expect(kindsOf("kling-4.0-image", "text-to-image")).toEqual([]);
		// Every operation that cannot queue is A, provider-unsupported or a listed gap.
		const blocked = result.items.filter(
			(item) =>
				item.option === undefined &&
				item.state !== "verified" &&
				item.state !== "contract-covered" &&
				item.state !== "unsupported",
		);
		// Gap 3 is a value on an operation that can queue, so it is not one of them.
		const operations = result.listed.filter(({ category }) => category !== 3);
		expect(ofKind(result, "A").length + operations.length).toBe(blocked.length);
		// A video operation without output evidence is Blocking, and so is a file reference key.
		expect(kindsOf("grok-imagine", "text-to-video")).toEqual(["A"]);
		expect(kindsOf("wan3.0-video", "file-reference-to-video", result, "toapis")).toEqual([
			"A",
			"A",
		]);
	});

	test("listed gap 1: an image operation held only by its output count never blocks", () => {
		const gaps = result.listed.filter((gap) => gap.category === 1);
		expect(
			gaps.some(({ key }) => key.model === "flux-2-pro" && key.operation === "text-to-image"),
		).toBe(true);
		expect(kindsOf("flux-2-pro", "text-to-image")).toEqual([]);
		// Question 9's eight edits, and question 6's Qwen rows with the free text they send.
		expect(gaps.filter(({ reason }) => reason.endsWith("question 9"))).toHaveLength(8);
		expect(
			gaps.filter(({ reason }) => reason.endsWith("question 6")).map(({ key }) => key.model),
		).toEqual(["qwen-image-3", "qwen-image-3", "qwen-image-3-pro", "qwen-image-3-pro"]);
	});

	test("listed gap 3: a queued operation's count with no documented maximum leaves out 2 and above", () => {
		const poyoCounts = (from: typeof result) =>
			from.listed.filter(({ category, key }) => category === 3 && key.provider === "poyo");
		// The five no-maximum rows queue with `n: 1`; each lists its count tail, not C.
		expect(
			poyoCounts(result).map(({ key, reason }) => `${key.model} ${key.operation}: ${reason}`),
		).toEqual(
			[
				["flux-dev", "text-to-image"],
				["flux-dev", "reference-image-edit"],
				["flux-schnell", "text-to-image"],
				["grok-imagine-image-quality", "text-to-image"],
				["grok-imagine-image-quality", "reference-image-edit"],
			].map(([model, operation]) => `${model} ${operation}: \`n\` 2–…: no documented maximum`),
		);
		for (const { key } of poyoCounts(result)) {
			const custom = key.model.startsWith("flux-") && key.operation === "text-to-image";
			expect(kindsOf(key.model, key.operation)).toEqual(custom ? ["C"] : []);
		}
		// The rule reads the option, not the model. Every bounded count has its Images once S6 and
		// S7 land, so a synthetic one stands in: Grok Quality’s count given a maximum it does not
		// offer is an incomplete composer (C), and the same count without it is gap 3 again.
		const bounded = coverage({
			rows: rows.map((row) =>
				row.model === "grok-imagine-image-quality"
					? {
							...row,
							options: row.options.map((option) =>
								option.field === "n" ? { ...option, domain: { minimum: 1, maximum: 4 } } : option,
							),
						}
					: row,
			),
		});
		for (const operation of ["text-to-image", "reference-image-edit"]) {
			expect(kindsOf("grok-imagine-image-quality", operation, bounded)).toEqual(["C"]);
			expect(kindsOf("grok-imagine-image-quality", operation)).toEqual([]);
		}
		expect(poyoCounts(bounded).some(({ key }) => key.model === "grok-imagine-image-quality")).toBe(
			false,
		);
		expect(poyoCounts(bounded)).toHaveLength(3);
		expect(bounded.tagBlocking).toBe(result.tagBlocking + 2);
		// A family that has not qualified more than one output keeps the class B and lists no gap.
		const unqualified = coverage({
			rows,
			qualified: qualifiedClasses().filter((name) => name !== untestedClasses.outputs),
		});
		expect(poyoCounts(unqualified)).toEqual([]);
		// Its count item claims no gap; the class decides how it counts.
		expect(
			unqualified.items.find((item) => item.model === "flux-schnell" && item.option === "n")
				?.reason,
		).not.toContain("gap");
		expect(
			ofKind(unqualified, "B").some(
				(item) => item.family === "Poyo.ai image" && item.class === untestedClasses.outputs,
			),
		).toBe(true);
		// An operation that cannot queue stays Blocking: its count is no gap.
		const held = coverage({
			rows: rows.map((row) =>
				row.model === "flux-schnell" ? { ...row, pending: ["schema uses oneOf"] } : row,
			),
		});
		expect(kindsOf("flux-schnell", "text-to-image", held)).toEqual(["A"]);
		expect(poyoCounts(held).some(({ key }) => key.model === "flux-schnell")).toBe(false);
	});

	test("video numbers verify seven choices and cover six", () => {
		const numbers = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.operation.endsWith("-to-video") &&
				["metadata.temperature", "metadata.topP", "metadata.cfg_scale"].includes(item.option ?? ""),
		);
		expect(numbers).toHaveLength(13);
		expect(numbers.filter((item) => item.state === "verified")).toHaveLength(7);
		for (const { model, operation, state } of numbers) {
			expect(state).toBe(
				model === "kling-v3" ||
					(model === "gemini-omni-flash-preview-official" && operation === "text-to-video") ||
					(model === "gemini-omni-1.1-flash-preview-official" &&
						operation === "first-frame-to-video")
					? "verified"
					: "contract-covered",
			);
		}
		for (const change of [
			undefined,
			{ minimum: 0, maximum: 2 },
			{ minimum: 0, maximum: 0.99, decimal: true as const },
		]) {
			const replace = (entries: typeof verifiedOptions) =>
				entries.map((entry) => {
					const offered = { ...entry.offered };
					for (const item of numbers) {
						if (
							item.model !== entry.key.model ||
							item.operation !== entry.key.operation ||
							!item.option
						)
							continue;
						if (change) offered[item.option] = change;
						else delete offered[item.option];
					}
					return { ...entry, offered };
				});
			const reduced = coverage({
				rows,
				offered: replace(verifiedOptions),
				contract: replace(contractOptions(rows)),
			});
			for (const { model, operation, option } of numbers)
				expect(
					reduced.items.find(
						(item) =>
							item.model === model && item.operation === operation && item.option === option,
					)?.state,
				).toBe("pending");
		}
	});
	test.each([
		["gemini-omni-flash-preview-official", "contract-covered", ["C"]],
		["gemini-omni-1.1-flash-preview-official", "verified", ["C", "D"]],
	] as const)(
		"%s opens one public starting image and holds the interaction ID on text and image",
		(model, state, kinds) => {
			const items = result.items.filter(
				(item) =>
					item.provider === "toapis" &&
					item.model === model &&
					item.route === "POST /v1/videos/generations",
			);
			const frame = "first-frame-to-video";
			expect(items.find((item) => item.operation === frame && !item.option)).toMatchObject({
				state,
				slice: "G11b",
			});
			expect(toapisFrameAdmissions(items)).toMatchObject([
				{ slot: "start", links: "Queue", files: "Held" },
			]);
			if (model === "gemini-omni-flash-preview-official")
				expect(
					toapisVideoOptions.find(({ key }) => key.model === model && key.operation === frame)
						?.offered.resolution,
				).toEqual({ values: ["720p"] });
			expect(items.some((item) => item.option === "metadata.task")).toBeFalse();
			for (const operation of ["text-to-video", frame]) {
				expect(
					items.filter(
						(item) =>
							item.operation === operation && item.option === "metadata.previous_interaction_id",
					),
				).toMatchObject([
					{
						state: "pending",
						reason: "the source and scope of an interaction ID are undocumented",
					},
				]);
				expect(kindsOf(model, operation, result, "toapis")).toEqual([...kinds]);
			}
			for (const operation of ["multimodal-reference-to-video", "video-edit", "video-extension"])
				expect(kindsOf(model, operation, result, "toapis")).toEqual(["A"]);
		},
	);

	test("listed gap 3 covers only Gemini Omni Flash’s omitted text and image durations on ToAPIs", () => {
		const model = "gemini-omni-flash-preview-official";
		const gaps = result.listed.filter(({ category }) => category === 3);
		expect(gaps).toHaveLength(7);
		const toapis = gaps.filter((gap) => gap.key.provider === "toapis");
		expect(toapis).toHaveLength(2);
		for (const operation of ["text-to-video", "first-frame-to-video"]) {
			const key = { provider: "toapis", model, route: "POST /v1/videos/generations", operation };
			const durations = result.items.filter(
				(item) =>
					item.model === model && item.operation === operation && item.option === "duration",
			);
			expect(durations).toMatchObject([
				{ ...key, state: "unknown", values: "omitted", question: 11 },
				{ ...key, state: "contract-covered", values: "3, 4, 5, 6, 7, 8, 9, 10" },
			]);
			expect(toapis.find((gap) => gap.key.operation === operation)).toMatchObject({
				key,
				reason: "`duration` omitted: no documented maximum",
			});
			for (const patch of [
				{ provider: "poyo" },
				{ model: "gemini-omni-1.1-flash-preview-official" },
				{ route: "POST /another" },
				{ operation: "multimodal-reference-to-video" },
				{ option: "size" },
				{ values: "-1" },
				{ state: "pending" },
			] as const) {
				expect(itemKind({ ...durations[0], ...patch }, undefined, () => true)).toEqual({
					kind: "C",
				});
			}
		}
	});

	test("Blocking wins over a listed gap: a second hold falls through to its own state", () => {
		const held = rows.map((row) =>
			row.model === "flux-2-pro" ? { ...row, pending: ["schema uses oneOf"] } : row,
		);
		const blocked = coverage({ rows: held });
		expect(kindsOf("flux-2-pro", "text-to-image", blocked)).toEqual(["A"]);
		expect(blocked.listed.some(({ key }) => key.model === "flux-2-pro")).toBe(false);
		expect(blocked.tagBlocking).toBe(result.tagBlocking + 1);
	});

	test("a class counts through its operations: on Blocking or listed ones it adds no B", () => {
		const classes = ofKind(result, "B");
		const names = classes
			.filter((item) => item.family.startsWith("Poyo.ai"))
			.map((item) => item.class);
		// Kling 1.6's number class keeps its keys Blocking, and Qwen's free text goes with its gap.
		expect(names).not.toContain(untestedClasses.number);
		expect(names).not.toContain(untestedClasses.freeText);
		// Every B class is on the closed list, or is a count class a family has not qualified, such as
		// Seedance 2.5's up to 30 references, capped at ten.
		for (const item of classes)
			expect([
				...Object.values<string | undefined>(untestedClasses),
				manyReferencesClass,
			]).toContain(item.class);
	});

	test("B: an untested class counts once per family, and C once its family qualifies it", () => {
		expect(ofKind(result, "B")).toEqual([]);
		// Without G6b's registration, more than 10 references is one B item for both edits.
		const unregistered = coverage({
			rows,
			qualified: qualifiedClasses().filter((name) => name !== manyReferencesClass),
		});
		expect(
			ofKind(unregistered, "B")
				.filter((item) => item.class === manyReferencesClass)
				.map((item) => item.family),
		).toEqual(["Poyo.ai image"]);
		expect(unregistered.tagBlocking).toBe(result.tagBlocking + 1);
		// Registered, a row capped below its documented maximum leaves out values: C.
		const capped = rows.map((row) =>
			row.model === "minimax-h3-image" && row.references
				? { ...row, references: { ...row.references, max: 10 } }
				: row,
		);
		expect(kindsOf("minimax-h3-image", "reference-image-edit", coverage({ rows: capped }))).toEqual(
			["C"],
		);
	});

	test("only missing construct classes block qualification; qualified but omitted choices count under C", () => {
		const item: CoverageItem = {
			...key("flux-dev", "text-to-image"),
			slice: "G4",
			option: "size",
			state: "pending",
			reason: "uses oneOf, nested object",
		};
		expect(itemKind(item, undefined, (name) => name === "oneOf")).toEqual({
			kind: "B",
			classes: ["nested object"],
		});
		expect(itemKind(item, undefined, () => true)).toEqual({ kind: "C" });
	});

	test("a decimal input requires its family's number qualification", () => {
		const model = "kling-1.6/pro";
		const item: CoverageItem = {
			...key(model, "text-to-video"),
			slice: "G7",
			option: "cfg_scale",
			state: "pending",
			reason: "not offered by the composer",
		};
		const row = rows.find((candidate) => candidate.model === model);
		expect(itemKind(item, row, () => false)).toEqual({ kind: "B", classes: ["number"] });
		expect(itemKind(item, row, () => true)).toEqual({ kind: "C" });
	});

	test("automatic ratios need a Gallery bound at the chosen tier", () => {
		expect(
			cellKind(
				key("kling-4.0", "text-to-video"),
				unknownCell({ resolution: "1080p", aspect_ratio: "auto" }, "no stated frame"),
			),
		).toBe("C");
		expect(
			cellKind(
				key("kling-4.0", "reference-to-video"),
				unknownCell({ resolution: "1080p", aspect_ratio: "auto" }, "no stated frame"),
			),
		).toBe("D");
		expect(
			cellKind(key("wan3.0-text-to-video", "text-to-video"), {
				cell: { resolution: "1080p", aspect_ratio: "adaptive" },
				state: "pending",
				reason: "not offered by the composer",
			}),
		).toBe("D");
		for (const [model, resolution, aspect_ratio] of [
			["kling-4.0", "4k", "auto"],
			["wan3.0-text-to-video", "1080p", "adaptive"],
		]) {
			expect(
				cellKind(
					key(model, "text-to-video"),
					unknownCell({ resolution, aspect_ratio }, "no stated frame"),
				),
			).toBe("D");
		}
	});

	test("B-local: each required local-file kind its family has not qualified", () => {
		// G8c and G11b qualified local frames. Blocking operations keep their individual holds.
		expect(ofKind(result, "B-local")).toEqual([]);
		const toapisQualified = qualifiedClasses(undefined, "toapis");
		expect(toapisQualified).not.toContain(localGifClass);
		const withoutQwenWebp = coverage({
			rows,
			toapisQualified: toapisQualified.filter((name) => name !== localWebpClass),
		});
		expect(ofKind(withoutQwenWebp, "B-local")).toEqual([
			expect.objectContaining({ family: "ToAPIs image", class: localWebpClass }),
		]);
		const withoutBriaGif = coverage({
			rows,
			qualified: qualifiedClasses().filter((name) => name !== localGifClass),
		});
		expect(withoutBriaGif.tagBlocking).toBe(result.tagBlocking + 1);
		expect(withoutBriaGif.blocking).toEqual({ ...result.blocking, "B-local": 1 });
		expect(
			withoutBriaGif.tag.filter(
				(item) =>
					item.kind !== "B-local" ||
					item.family !== "Poyo.ai image" ||
					item.class !== localGifClass,
			),
		).toEqual(result.tag);
	});

	test("C: an operation that can queue but leaves out a documented value counts once", () => {
		// Flash, Standard and Fast text offer Smart and Adaptive. Both Wan 3.0 text keys still hold those choices.
		// T2 qualifies multiple outputs, so each held ToAPIs `n` is C. Rule 3 adds
		// MiniMax-H3's 2K tier and Gemini Omni Flash's omitted duration (+2). T3 pins Seedream 4.0's,
		// 4.5's and 5.0's `n` to 1 (−6).
		// Rule 7 adds Kling 4.0's and 4.0 Flash's `auto` (+2).
		// One output by default offers Kling Image 4.0's `n` on text and edit (−2).
		// Standard now covers all three settings on the applicable keys. Official stays held.
		// Qualifying image free text moves two incomplete composers to C (+2).
		// Qwen’s seven named ratios cover both IDs on text and edit (−4).
		// Seedream qualifies nested objects and adds Global (+14). Wan free text exposes Kling v2.6 and v3 (+2).
		// Gemini Omni Flash keeps every explicit duration and lists omission as gap 3 (−1).
		// Hailuo 02 keeps the refused 512P at 6 s setting (+1). The Flash edit holds public links (+1).
		// Five legacy Kling keys omit camera control with no documented values (question 11).
		// Flash, Standard and Fast omit likeness groups and Auto on both frame keys.
		// Wan 2.6 text still holds tier and ratio. Image mode has no remaining C.
		// Muse Image 2 documents pixel sizes on both keys (+2).
		expect(ofKind(result, "C").filter((item) => item.key?.provider === "toapis")).toHaveLength(60);
		// Custom sizes with no documented range set the saved file's size.
		expect(kindsOf("seedream-5.0-lite-edit", "reference-image-edit")).toEqual(["C"]);
		// wan2.5-text-to-video's prompt limit (question 10), and its seed and audio with no documented
		// maximum or domain (question 11), add no item: the shipped caps apply, or the field is refused.
		expect(
			result.items.filter(
				(item) =>
					item.model === "wan2.5-text-to-video" &&
					item.state === "unknown" &&
					item.operation === "text-to-video",
			),
		).toHaveLength(3);
		expect(kindsOf("wan2.5-text-to-video", "text-to-video")).toEqual([]);
	});

	test("T2: ToAPIs qualifies more than one output, so a held `n` counts as C, and B without the registration", () => {
		const outputs = "P3 · multi-output and image sets";
		const nOf = (model: string, operation: string) =>
			result.items.find(
				(item) =>
					item.provider === "toapis" &&
					item.model === model &&
					item.operation === operation &&
					item.option === "n",
			);
		// H3 Image's, both Official IDs' and Kling Image 4.0's counts are offered in full, so `n` adds
		// no item. Kling Image 4.0's page opened `n` to 1–9 on 2026-12-09, after the spec counted; its
		// two stayed C until one output by default offered them (2026-12-10).
		for (const [model, max, state] of [
			["minimax-h3-image", 10, "verified"],
			["gpt-image-2.6-flare-official", 4, "contract-covered"],
			["gpt-image-2.6-sunburst-official", 4, "contract-covered"],
			["kling-image-4.0", 9, "contract-covered"],
		] as const)
			for (const operation of ["text-to-image", "reference-image-edit"]) {
				expect(nOf(model, operation)).toMatchObject({ values: `2–${max}`, state });
				expect(
					ofKind(result, "C").filter(
						(item) =>
							item.key?.provider === "toapis" &&
							item.key.model === model &&
							item.key.operation === operation &&
							item.reason === outputs,
					),
				).toEqual([]);
			}
		expect(ofKind(result, "C").filter((item) => item.reason === outputs)).toEqual([]);
		expect(ofKind(result, "B").filter((item) => item.class === untestedClasses.outputs)).toEqual(
			[],
		);
		// Guard: hold Kling Image 4.0's counts again by taking `n` out of its two offered contracts.
		// With H3's registration each is one C item; without it the class is one B item for the
		// family, so a lost registration or a broken B-to-C classification moves the figure.
		const contract = contractOptions(rows).map((entry) => {
			if (entry.key.provider !== "toapis" || entry.key.model !== "kling-image-4.0") return entry;
			const { n: _n, ...offered } = entry.offered;
			return { ...entry, offered };
		});
		const held = coverage({ rows, contract });
		expect(held.tagBlocking).toBe(result.tagBlocking + 2);
		const heldC = ofKind(held, "C").filter((item) => item.reason === outputs);
		expect(heldC.map((item) => [item.key?.provider, item.key?.model, item.key?.operation])).toEqual(
			[
				["toapis", "kling-image-4.0", "text-to-image"],
				["toapis", "kling-image-4.0", "reference-image-edit"],
			],
		);
		expect(ofKind(held, "B").filter((item) => item.class === untestedClasses.outputs)).toEqual([]);
		const unregistered = coverage({
			rows,
			contract,
			toapisQualified: qualifiedClasses(undefined, "toapis").filter(
				(name) => name !== untestedClasses.outputs,
			),
		});
		expect(
			ofKind(unregistered, "B")
				.filter((item) => item.class === untestedClasses.outputs)
				.map((item) => item.family),
		).toEqual(["ToAPIs image"]);
		expect(ofKind(unregistered, "C").filter((item) => item.reason === outputs)).toEqual([]);
		expect(unregistered.tagBlocking).toBe(held.tagBlocking - 1);
	});

	test("T3 keeps the original set limits while only Seedream 5.0 can queue", () => {
		const own = (model: string, operation: string) =>
			result.items.filter(
				(item) =>
					item.provider === "toapis" && item.model === model && item.operation === operation,
			);
		for (const model of [
			"doubao-seedream-4-0",
			"doubao-seedream-4-5",
			"doubao-seedream-5-0",
			"doubao-seedream-5-0-lite",
		]) {
			const held = model !== "doubao-seedream-5-0";
			for (const operation of ["text-to-image", "reference-image-edit", "sequential-image-set"]) {
				const items = own(model, operation);
				const state = held ? "pending" : "contract-covered";
				expect(items[0]).toMatchObject({
					state: !held && operation === "text-to-image" ? "verified" : state,
				});
				if (held) expect(items[0]?.reason).toContain("availability is unconfirmed");
				expect(kindsOf(model, operation, result, "toapis")).toEqual(held ? ["A"] : []);
				const counts = items.filter(({ option }) => option === "n");
				if (operation === "sequential-image-set") {
					expect(counts).toMatchObject([{ values: "2–15", state }]);
					if (!held) expect(counts[0]?.reason).toBe("offered in full");
				} else expect(counts).toEqual([]);
			}
		}
		// Seedream 5.0 Pro's set stays provider unsupported (T1).
		expect(own("doubao-seedream-5-0-pro", "sequential-image-set")).toMatchObject([
			{ state: "unsupported" },
		]);
	});

	test("D: output Gallery cannot save yet, on operations that can queue; never A and D", () => {
		// A stated frame over the limits, and a 10-bit HEVC or HDR codec.
		expect(kindsOf("veo3.1-lite", "text-to-video")).toContain("D");
		expect(kindsOf("seedance-2.5", "text-to-video")).toContain("D");
		expect(kindsOf("seedance-2", "text-to-video").filter((kind) => kind === "D")).toEqual(["D"]);
		// A key whose WebM example hold lifted (2026-12-10) queues, and its 4k cells are D.
		expect(kindsOf("omni-flash", "text-to-video")).toEqual(["D"]);
		const sameKey = (a: TagItem, b: TagItem) => JSON.stringify(a.key) === JSON.stringify(b.key);
		for (const item of ofKind(result, "A"))
			expect(ofKind(result, "D").some((other) => sameKey(item, other))).toBe(false);
	});

	test("an over-cap cell without a stated frame is D and an auto one C, by its recomputed frame", () => {
		const veo = key("veo3.1-quality", "text-to-video");
		expect(
			cellKind(
				veo,
				unknownCell({ aspect_ratio: "16:9", resolution: "4k" }, "4k × 16:9: no stated frame"),
			),
		).toBe("D");
		// The same words on a frame within the limits are C.
		expect(
			cellKind(
				veo,
				unknownCell({ aspect_ratio: "16:9", resolution: "720p" }, "4k × 16:9: no stated frame"),
			),
		).toBe("C");
		expect(
			cellKind(
				key("seedance-2.5-flash", "reference-to-video"),
				unknownCell({ aspect_ratio: "auto", resolution: "720p" }, "720p × auto: no stated frame"),
			),
		).toBe("C");
	});

	test("ToAPIs does not inherit Poyo.ai's starting-frame rules for the same model", () => {
		const gap = unknownCell({ resolution: "1080p", aspect_ratio: "16:9" }, "no stated frame");
		expect(cellKind(key(miniLocalFrameKey.model, miniLocalFrameKey.operation), gap)).toBe("D");
		expect(cellKind(miniLocalFrameKey, gap)).toBe("C");
	});

	test("on an input-following operation, any cell at 1080p and above is D, whatever its reason", () => {
		expect(
			cellKind(
				key("seedance-2", "first-frame-to-video"),
				unknownCell(
					{ aspect_ratio: "16:9", resolution: "1080p" },
					"1080p × 16:9: the stated frame is the text mode's",
				),
			),
		).toBe("D");
		const mini = key("seedance-2-mini", "first-and-last-frame-to-video");
		const follows = "Poyo.ai does not say this value follows the starting frame";
		expect(
			cellKind(mini, unknownCell({ aspect_ratio: "auto", resolution: "1080p" }, follows)),
		).toBe("D");
		expect(cellKind(mini, unknownCell({ aspect_ratio: "auto", resolution: "720p" }, follows))).toBe(
			"C",
		);
	});

	test("E: a guard catches an unsupported item without evidence or an unknown one without a question", () => {
		const item = {
			provider: "poyo",
			model: "m",
			route: "POST /x",
			operation: "o",
			slice: "G4",
		} as const;
		const any = () => true;
		expect(
			itemKind(
				{ ...item, state: "unsupported", reason: "refused", evidence: "https://docs.example/x" },
				undefined,
				any,
			),
		).toEqual({ kind: "none" });
		expect(itemKind({ ...item, state: "unsupported", reason: "said so" }, undefined, any)).toEqual({
			kind: "E",
		});
		expect(itemKind({ ...item, state: "unknown", reason: "no evidence" }, undefined, any)).toEqual({
			kind: "E",
		});
		expect(tally([{ kind: "E", family: "Poyo.ai image", reason: "said so" }])).toEqual({
			blocking: { A: 0, B: 0, "B-local": 0, C: 0, D: 0, E: 1 },
			tagBlocking: 1,
		});
	});

	test("the inventory counts a shared composer and Gallery hold once per operation", () => {
		const key = {
			provider: "toapis",
			model: "m",
			route: "POST /video",
			operation: "text-to-video",
		} as const;
		const item = { key, family: "ToAPIs video", reason: "held" };
		const text = summary({
			items: [],
			listed: [],
			tag: [
				{ ...item, kind: "C" },
				{ ...item, kind: "D", key: { ...key } },
				{ ...item, kind: "A", key: { ...key, operation: "first-frame-to-video" } },
				{ ...item, kind: "B", class: "example", key: { ...key, model: "other" } },
			],
		});
		expect(text).toContain("Tag-blocking count: 4.");
		expect(text).toContain("A, C and D affect 2 distinct operations");
	});

	test("the summary prints the counts and names the v0.1.0 local GIF deferral", () => {
		expect(summary({ items: [], tag: [], listed: [] })).toContain(
			"Untested classes: none. Local-file kinds: none.",
		);
		const text = summary(result);
		expect(text).toContain(`**Tag-blocking count: ${result.tagBlocking}.**`);
		expect(text).toContain(`Blocking operations (A) ${result.blocking.A};`);
		expect(text).toContain(
			`image operations whose docs don't state their output count ${result.listed.filter((gap) => gap.category === 1).length}`,
		);
		expect(text).toContain(
			"**D11 deferral for v0.1.0.** Local single-frame GIF input on ToAPIs image models remains unqualified.",
		);
	});
});

test("G11 admits standard Seedance 2 Mini text and frame keys with their documented gaps", () => {
	const mini = result.items.filter(
		(item) => item.provider === "toapis" && item.model === "seedance-2-mini",
	);
	expect(mini.filter((item) => item.option === undefined)).toEqual([
		expect.objectContaining({ operation: "text-to-video", state: "verified" }),
		expect.objectContaining({ operation: "first-frame-to-video", state: "contract-covered" }),
		expect.objectContaining({
			operation: "first-and-last-frame-to-video",
			state: "contract-covered",
		}),
		expect.objectContaining({ operation: "image-reference-to-video", state: "verified" }),
		expect.objectContaining({ operation: "video-reference-to-video", state: "verified" }),
		expect.objectContaining({
			operation: "multimodal-reference-to-video",
			slice: "G11c",
			state: "verified",
		}),
	]);
	expect(mini).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				option: "duration",
				state: "pending",
				reason: "composer omits -1, 0",
			}),
			expect.objectContaining({ option: "aspect_ratio", state: "unknown", question: 11 }),
			expect.objectContaining({
				option: "return_last_frame",
				state: "pending",
				values: "true",
				envelope: true,
			}),
			expect.objectContaining({ option: "tools", state: "contract-covered" }),
			expect.objectContaining({
				operation: "first-frame-to-video",
				option: "seed",
				state: "contract-covered",
			}),
			expect.objectContaining({
				operation: "first-frame-to-video",
				option: "watermark",
				state: "contract-covered",
			}),
			expect.objectContaining({ option: "prompt", state: "unknown", question: 11 }),
		]),
	);
	// ToAPIs' verified Mini reference operation does not inherit Poyo.ai's reference-image obligation.
	expect(mini.some((item) => item.option === "image_urls")).toBe(false);
	const tag = result.tag.filter(
		({ key }) =>
			key?.provider === "toapis" &&
			key.model === "seedance-2-mini" &&
			key.operation === "text-to-video",
	);
	// Hailuo qualifies nested objects. The duration and output holds remain.
	expect(tag.map(({ kind }) => kind).sort()).toEqual(["C", "D"]);
});

test("Mini reports a shared link limit without understating either role's range", () => {
	const row = toapisVideoQueueRowFor(miniImageAudioKey);
	if (!row?.references) throw new Error("Missing Mini image and audio references");
	expect(row.references.max).toBe(12);
	const offered = offeredToapisVideo({ ...row, references: { ...row.references, max: 10 } });
	expect(offered).toMatchObject({
		image_with_roles: { minimum: 1, maximum: 9 },
		audio_with_roles: { minimum: 1, maximum: 3 },
	});
	expect(offerGap({ minimum: 1, maximum: 3 }, offered.audio_with_roles)).toBe(
		"composer allows up to 10 image and audio links combined",
	);
});

test("G11c promotes Mini's image-and-audio key and keeps its tails, C and D visible", () => {
	const isKey = (item: Pick<CoverageItem, "provider" | "model" | "operation">) =>
		item.provider === "toapis" &&
		item.model === "seedance-2-mini" &&
		item.operation === "multimodal-reference-to-video";
	const items = result.items.filter(isKey);
	expect(items[0]).not.toHaveProperty("option");
	expect(items[0]).toMatchObject({ state: "verified", slice: "G11c" });
	const states = Object.fromEntries(
		items
			.filter((item) => item.option !== undefined)
			.map((item) => [`${item.option} ${item.values}`, `${item.state}: ${item.reason}`]),
	);
	expect(states).toMatchObject({
		'resolution "480p", "720p"': "verified: offered in full",
		'aspect_ratio "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"': "verified: offered in full",
		"duration 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15": "verified: offered in full",
		"generate_audio false, true": "verified: offered in full",
		"image_with_roles 1–9": "verified: offered in full",
		"audio_with_roles 1–3": "verified: offered in full",
		"video_with_roles 1–3": "pending: not offered by the composer",
		"seed -1–4294967295": "verified: offered in full",
		"watermark false, true": "verified: offered in full",
		"real_avatar_group_id …–…": "pending: not offered by the composer",
		"return_last_frame true": "pending: Gallery cannot save the separate last-frame image",
	});
	expect(
		items.find((item) => item.option === "aspect_ratio" && item.state === "unknown"),
	).toMatchObject({ values: '"adaptive"', question: 11 });
	// Both Auto durations stay held under question 11.
	expect(
		items.find((item) => item.option === "duration" && item.state === "unknown"),
	).toMatchObject({ values: "-1, 0", question: 11 });
	const tag = result.tag.filter(({ key }) => key && isKey(key));
	expect(tag.map(({ kind }) => kind).sort()).toEqual(["C", "D"]);
	const classes = result.tag.map((item) => `${item.kind} ${item.family}: ${item.class}`);
	expect(classes).not.toContain("B ToAPIs video: reference audio");
	expect(classes).not.toContain("B-local ToAPIs video: local audio (WAV)");
	// Standard Mini and HappyWan Standard represent the verified multimodal paths.
	expect(
		result.items.filter(
			(item) =>
				!item.option &&
				item.operation === "multimodal-reference-to-video" &&
				item.state === "verified",
		),
	).toHaveLength(2);
});

test("Mini text scalar promotion, G14a–b, Kling and G11c recount the full checked-in projection", () => {
	const report = summary(result);
	// Vendor frame bounds queue three text keys and leave eight more pending on their output
	// evidence, two of which model-page notes then queue, with Seedream 5.0 Pro's text and edit,
	// and Wan 3.0's two reference keys.
	// The Wan 3.0 amendment verifies wan3.0-video's text key and covers Prime's.
	// The 31c3c39 re-pin adds 21 keys (18 pending, three unknown), and retired Seedance 1.5 Pro's
	// three contract-covered keys are provider unsupported. The ToAPIs ledger adds 20 pending
	// HappyWan and Nano Banana 3 keys. Rule 3 verifies grok-video-1.5's text key and covers the four
	// MiniMax H3 text keys, verifies happyhorse-1.1's and covers both Gemini Omni Official keys. T3
	// covers Seedream 4.0's, 4.5's and 5.0's sequential sets. One-output notes cover seven more:
	// Nano Banana 3's text and edit, MAGI-2's text and four Kling 3.0 and 3.0 Turbo text keys. Rule 7 covers both Kling 4.0 text keys.
	// The 2026-12-10 re-pin retires Veo 3.1 Fast and Quality: four contract-covered and three
	// unknown keys are provider unsupported. Nano Banana 3 Official's text-to-svg key is pending, and
	// so are Flux 3.1's four until c7d4ccd lists them; then its frame and reference keys are unknown
	// on their frame size. The lifted WebM example holds cover four unknown text keys. Host and maker
	// frame documentation (2026-12-10) covers six unknown keys (Kling O3's and Hailuo 02's text and
	// three Seedance reference keys) and leaves three pending.
	// ToAPIs Nano Banana 3 turns four pending text and edit keys into contract-covered keys.
	// Qwen Image 3.0's edit and its six offered options move from contract-covered to verified.
	// Standard Qwen text verifies negative prompt; the other three options are contract-covered.
	expect(report).toContain(
		"Keys: verified 77, contract-covered 298, pending 361, unsupported 20, unknown 73.",
	);
	// G11c's image-and-audio key adds 15 option items: nine verified, three pending, three unknown.
	// S2's, S4's and S5's Images each cover six count items, S3's Kling 4.0 Images two more and
	// S6's Kling O Images three, then S7's Wan 2.7 Images four. Seedance 1.0 Pro's text holds its
	// 1080p cell and Runway's its four unsized ratios (+5). Seedream 5.0 Pro's text and edit
	// cover six options, and the edit's `image_urls`, a qualified reference input on a queued
	// edit, is no longer an obligation (−1). Wan 3.0's frame keys offer adaptive at 480p and 720p,
	// whose eight held cells leave (−8). Wan 3.0's reference keys cover six options each, drop
	// their qualified reference count and hold three adaptive cells in place of two frame items (+4).
	// The G11a admission review adds 22 option items on its three text keys: three verified on
	// seedance-2-ext, 11 contract-covered, three pending (MOV, the last frame and tools) and five
	// unknown.
	// S9's Kling series verifies its count, resolution and size and offers its references: one
	// item more, three more verified, four fewer pending and two more unknown (4K, 8K beyond 1:1).
	// The Wan 3.0 amendment adds 26 option items on its two text keys. Five are verified on
	// wan3.0-video and five contract-covered on Prime. Eight are pending (three adaptive and
	// 1080p 21:9 each) and eight unknown (prompt limit, smart duration, seed bounds, negative prompt limit).
	// Kling Image 4.0's ToAPIs page allows `n` 1–9 since 2026-12-09: two more pending items.
	// The 31c3c39 re-pin adds 170 option items: HappyWan and Prime 59 each, all pending while their
	// keys are, MAGI-2 24 (21 and three), Nano Banana 3 19 pending, and LTX 2.5 Pro's nine
	// question-8 disputes. Retired Seedance 1.5 Pro's 18 contract-covered options and three held
	// cells leave (−21): net +149.
	// T2 offers H3 Image's `n` (verified +2) and both Official IDs' (contract-covered +4).
	// Rule 3's grok-video-1.5 adds five: three verified, its held 1080p 21:9 cell pending and its
	// prompt limit unknown. The four MiniMax H3 text keys add 30: 19 contract-covered, Max's
	// expansion mode pending, its held 21:9 cell pending, and nine unknown (H3's 2K cells and three
	// seed bounds). HappyHorse text adds six verified options and two pending 1080P cells.
	// Both Gemini Omni keys add 17: six contract-covered, eight pending
	// (temperature, topP and task each, and 1.1's two 4K cells) and three unknown (both prompt limits
	// and Flash's omitted duration). T3's three sequential sets add 25 option items (contract-covered
	// 16, pending four nested objects, five unknown), and their text and edit keys' six held `n`
	// items leave (+19). Both Vidu Q3 keys add 14: ten contract-covered, two metadata pending
	// and two seed bounds unknown. The four Kling keys add 36: six verified and 17 contract-covered,
	// ten pending (v3's and v2.6's adherence scale and camera control, and v3's and Omni's three 4k
	// cells each) and three unknown negative prompts. The one-output notes of
	// 2026-12-10 add six: MAGI-2's two cells without a stated frame (unknown) and Nano Banana 3's 8K
	// on text, edit and mask (pending), and cover 32 (pending −30, unknown +4 with both Nano Banana 3
	// 4K tiers). MAGI-2's text then excludes `auto`, so its 1080p × auto cell leaves (−1). Its stated
	// 21:9 frame holds that cell over the caps (pending +1, unknown −1).
	// Rule 7's two Kling 4.0 keys add 20: ten contract-covered and ten
	// pending (4.0's HDR, its five held cells and three auto cells, and Flash's auto ratio). One
	// output by default offers Kling Image 4.0's `n` 1–9 on text and edit (pending −2, covered +2).
	// The 2026-12-10 re-pin retires Veo 3.1 Fast's and Quality's 38 option items (contract-covered
	// −10, pending −3, unknown −25), and veo3.1-lite's duration becomes a question-8 dispute
	// (unknown +1). Flux 3.1's four keys add 19: 15 pending while the catalog does not list them, and
	// four prompts without a documented limit (unknown, question 10). At c7d4ccd the frame and
	// reference keys' ratio and resolution take the frame hold (pending −4, unknown +4).
	// wan2.2-text-to-video-fast's measured Save limit leaves its seed pending on one-output evidence
	// rather than its unstated maximum (pending +1, unknown −1). The lifted WebM example holds cover
	// 16 options on four text keys (pending −16, contract-covered +16) and add six 4k cells without a
	// stated frame (unknown +6). Host and maker frame documentation (2026-12-10) reads the cells of
	// nine frame-held keys: 29 option items more (contract-covered +25, pending +8, unknown −4).
	// ToAPIs Nano Banana 3 adds 36 options (16 covered, 12 pending, eight unknown).
	// G14c qualifies five Poyo.ai text cells (pending −5).
	// Flash frames add five verified options on paired, five contract-covered on starting and five gaps each.
	// Seedance 2 adds six verified, eighteen contract-covered, ten pending and twelve unknown options.
	// Hailuo adds five verified paired options, twelve single-frame options and one held cell.
	// HappyHorse adds five verified starting-frame options.
	// Grok references add four verified options and one unknown prompt limit.
	// Kling camera control moves five pending options to unknown.
	// Gemini Omni image operations add five verified, four contract-covered, four pending and three unknown options.
	// Gemini Omni clips leave two pending options.
	// Localized Ideogram edits exclude background and fix context_window and edit_precision.
	// Kling O1 and O3 cover elements and leave their undocumented count unknown.
	expect(report).toContain(
		"3971 (Poyo.ai 2357, ToAPIs 1614); verified 391, contract-covered 1471, pending 1406, unsupported 0, unknown 703.",
	);
	const isText = (key: Pick<CoverageItem, "provider" | "model" | "operation">) =>
		key.provider === "toapis" &&
		key.model === "seedance-2-mini" &&
		key.operation === "text-to-video";
	const text = result.items.filter(isText);
	expect(text.filter(({ option }) => option === "duration")).toEqual([
		expect.objectContaining({ state: "unknown", values: "-1, 0", question: 11 }),
		expect.objectContaining({
			state: "verified",
			values: "4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15",
		}),
	]);
	for (const scalar of ["seed", "watermark"]) {
		expect(text.filter(({ option }) => option === scalar)).toEqual([
			expect.objectContaining({ state: "verified" }),
		]);
		const offered = verifiedOptions.map((entry) => {
			if (!isText(entry.key)) return entry;
			const options = Object.fromEntries(
				Object.entries(entry.offered).filter(([field]) => field !== scalar),
			);
			return { ...entry, offered: options };
		});
		const withheld = coverage({ rows, offered });
		expect(withheld.items.filter((item) => isText(item) && item.option === scalar)).toEqual([
			expect.objectContaining({ state: "pending", reason: "not offered by the composer" }),
		]);
	}
});

test("both Mini frame keys count their omitted likeness group under C without text-only tools", () => {
	for (const operation of ["first-frame-to-video", "first-and-last-frame-to-video"]) {
		const items = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.model === "seedance-2-mini" &&
				item.operation === operation,
		);
		expect(items).toContainEqual(
			expect.objectContaining({ option: "real_avatar_group_id", state: "pending" }),
		);
		expect(items.some((item) => item.option === "tools")).toBe(false);
		const tagged = result.tag.filter(
			({ key }) =>
				key?.provider === "toapis" &&
				key.model === "seedance-2-mini" &&
				key.operation === operation,
		);
		expect(tagged.map(({ kind }) => kind).sort()).toEqual(["C", "D"]);
	}
});

test("G11c and M3 qualify Mini references and leave other IDs pending", () => {
	for (const operation of ["image-reference-to-video", "video-reference-to-video"]) {
		const seedance = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.operation === operation &&
				["seedance-2", "seedance-2-fast", "seedance-2-mini"].includes(item.model),
		);
		expect(
			seedance
				.filter((item) => item.option === undefined)
				.map(({ model, state }) => [model, state]),
		).toEqual([
			["seedance-2", "pending"],
			["seedance-2-fast", "pending"],
			["seedance-2-mini", "verified"],
		]);
		const mini = seedance.filter((item) => item.model === "seedance-2-mini");
		expect(
			mini.some((item) => item.option === "real_avatar_group_id" && item.state === "pending"),
		).toBe(true);
		expect(mini.some((item) => item.option === "tools")).toBe(false);
		if (operation === "video-reference-to-video") {
			expect(
				mini.some((item) => item.option === "video_with_roles" && item.state === "pending"),
			).toBe(false);
			expect(
				result.tag
					.filter(
						({ key }) =>
							key?.provider === "toapis" &&
							key.model === "seedance-2-mini" &&
							key.operation === operation,
					)
					.map(({ kind }) => kind),
			).toEqual(["C", "D"]);
		}
	}
	const classes = result.tag.filter(
		(item) => item.class === "reference video" && item.kind === "B",
	);
	expect(classes).toEqual([]);
});

test("the Kling series verifies 2–10 panels at every size and tier with references, and contract-covers elements", () => {
	const items = result.items.filter(
		({ provider, model, operation }) =>
			provider === "poyo" && model === "kling-4.0-image" && operation === "sequential-image-set",
	);
	expect(items.filter(({ option }) => option === "n")).toMatchObject([
		{ values: "2–10", state: "verified", reason: "offered in full" },
	]);
	expect(
		items
			.filter(({ option }) => option === "resolution" || option === "size")
			.map(({ option, values, state }) => [option, values, state]),
	).toEqual([
		["resolution", '"8K" with size "1:1"', "verified"],
		[
			"resolution",
			'"8K" with size "auto", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"',
			"unknown",
		],
		["resolution", '"4K"', "unknown"],
		["resolution", '"2K"', "verified"],
		["size", '"auto", "16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"', "verified"],
	]);
	// The references are offered whole, so no item names them.
	expect(items.some(({ option }) => option === "image_urls")).toBe(false);
	expect(items.filter(({ state }) => state === "pending")).toEqual([]);
});

test("Poyo.ai HappyWan holds six local slots and counts only edit's source-following duration", () => {
	const slots = poyoFrameAdmissions(result.items);
	expect(slots).toHaveLength(6);
	for (const model of ["happywan", "happywan-prime"]) {
		const own = slots.filter((slot) => slot.model === model);
		expect(own).toHaveLength(3);
		expect(own.every((slot) => slot.links === "Queue" && slot.files === "Held")).toBe(true);
		const referenceHolds = [
			["reference_task_type", '"auto"'],
			["reference_video_urls", undefined],
			[
				"reference_audio_urls",
				model === "happywan" ? "audio alone, 2–10 clips or combinations with video" : undefined,
			],
			...(model === "happywan-prime" ? [["reference_image_urls", "11–50"]] : []),
		];
		const durations = result.items.filter(
			(item) =>
				item.provider === "poyo" &&
				item.model === model &&
				item.option === "duration" &&
				item.values === "-1",
		);
		expect(durations.map((item) => item.operation)).toEqual(["video-edit"]);
		for (const [operation, expected] of Object.entries<("A" | "C" | "D")[]>({
			"text-to-video": ["D"],
			"first-frame-to-video": ["D"],
			"first-and-last-frame-to-video": ["D"],
			"reference-to-video": ["C", "D"],
			"video-edit": ["A"],
			"video-extension": ["A"],
			"last-frame-to-video": ["A"],
		})) {
			const tags = result.tag.filter(
				({ key }) => key?.provider === "poyo" && key.model === model && key.operation === operation,
			);
			expect(tags.map((item) => item.kind).sort()).toEqual(expected);
			if (!expected.includes("D")) continue;
			const held = result.items.filter(
				(item) =>
					item.provider === "poyo" &&
					item.model === model &&
					item.operation === operation &&
					(item.state === "pending" || item.state === "unknown"),
			);
			expect(held.every((item) => item.state === "pending")).toBe(true);
			expect(
				held.filter((item) => item.envelope).map(({ option, values }) => [option, values]),
			).toEqual([
				["output_format", '"mov"'],
				["return_last_frame", "true"],
			]);
			if (operation === "first-and-last-frame-to-video")
				expect(
					result.items
						.filter(
							(item) =>
								item.provider === "poyo" &&
								item.model === model &&
								item.operation === operation &&
								item.option === "last_frame_url",
						)
						.map((item) => item.state),
				).toEqual(["contract-covered"]);
			const composer = held.filter((item) => !item.envelope);
			expect(composer.map(({ option, values }) => [option, values]).sort(byJson)).toEqual(
				operation === "reference-to-video" ? referenceHolds.sort(byJson) : [],
			);
		}
	}
});

describe("G11a admission review", () => {
	const keyItem = (model: string, operation: string, from = result) =>
		from.items.find(
			(item) =>
				item.provider === "toapis" &&
				item.route === "POST /v1/videos/generations" &&
				item.model === model &&
				item.operation === operation &&
				item.option === undefined,
		);
	const tagKinds = (model: string, operation: string, from = result) =>
		from.tag
			.filter(
				({ key }) =>
					key?.provider === "toapis" &&
					key.route === "POST /v1/videos/generations" &&
					key.model === model &&
					key.operation === operation,
			)
			.map(({ kind }) => kind)
			.sort();

	test("DashScope cannot inherit Queue, options or frame admission from a matching unified ID", () => {
		const route = "POST /v1/dashscope/api/v1/services/aigc/video-generation/video-synthesis";
		const entries = result.items.filter((item) => item.route === route);
		expect(entries).toHaveLength(24);
		for (const item of entries) {
			expect(item).toMatchObject({ state: "pending", slice: "P3 · DashScope video synthesis" });
			expect(item.option).toBeUndefined();
			expect(toapisVideoRows.some(({ key }) => sameKey(key, item))).toBe(false);
		}
		expect(
			toapisFrameAdmissions(entries).every(
				(slot) => slot.links === "pending" && slot.files === "Held",
			),
		).toBe(true);
	});

	test("sora-2-vvip's three keys are provider unsupported with the retirement quote", () => {
		for (const operation of [
			"text-to-video",
			"first-frame-to-video",
			"character-reference-to-video",
		]) {
			expect(keyItem("sora-2-vvip", operation)).toMatchObject({
				state: "unsupported",
				evidence:
					'https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation.md (sha256 4e26a334e3a2e50a06a443666ce350b9259f6a8d72d8c16e8d076d16c66138bb) line 11, observed 2026-12-08: "legacy `sora-2-vvip` is retired"',
			});
			// It leaves A and adds no other tag item.
			expect(tagKinds("sora-2-vvip", operation)).toEqual([]);
		}
	});

	test("2.5 Flash text has only delivery gaps and both Ext text keys are complete", () => {
		const flashText = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.model === "seedance-2-5-flash" &&
				item.operation === "text-to-video",
		);
		expect(flashText.filter((item) => item.option === "duration")).toMatchObject([
			{
				state: "contract-covered",
				values: [-1, ...Array.from({ length: 27 }, (_, i) => i + 4)].join(", "),
			},
		]);
		expect(keyItem("seedance-2-5-flash", "text-to-video")?.state).toBe("contract-covered");
		expect(flashText.filter((item) => item.option === "aspect_ratio")).toMatchObject([
			{
				state: "contract-covered",
				values: '"21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"',
			},
		]);
		expect(tagKinds("seedance-2-5-flash", "text-to-video")).toEqual(["D"]);
		// Both Ext rows leave A with complete composers and saveable cells: −1 each.
		expect(keyItem("seedance-2-ext", "text-to-video")?.state).toBe("verified");
		expect(keyItem("seedance-2.5-ext", "text-to-video")?.state).toBe("contract-covered");
		expect(tagKinds("seedance-2-ext", "text-to-video")).toEqual([]);
		expect(tagKinds("seedance-2.5-ext", "text-to-video")).toEqual([]);
		// Wan 2.6's metadata settings use the existing family classes and their representatives.
		expect(
			result.tag
				.filter(({ kind, family }) => kind === "B" && family === "ToAPIs video")
				.map((item) => [item.class, item.key?.model]),
		).toEqual([]);
		// The 37 held keys stay in A, less the two Wan 3.0 keys its amendment admits, with HappyWan's
		// two text keys, which the ToAPIs ledger adds until the owner admits them, and less those
		// rule 3 admits: grok-video-1.5, the four MiniMax H3 IDs, happyhorse-1.1 and both Gemini Omni
		// Official IDs, and those batch 2 admits: both Vidu Q3 IDs and the four Kling IDs, and those
		// rule 7 admits: Kling 4.0 and 4.0 Flash. Wan 2.6 then leaves A on the explicit-size wire.
		const held = result.tag.filter(
			({ kind, key }) =>
				kind === "A" &&
				key?.provider === "toapis" &&
				key.route === "POST /v1/videos/generations" &&
				key.operation === "text-to-video" &&
				keyItem(key.model, key.operation)?.slice === "G11a",
		);
		// The redirect puts Muse Video back in A alongside the three new text keys.
		// Both Hailuo text keys now have documented tier choices.
		expect(held).toHaveLength(20);
		// Each names its first missing fact.
		for (const { key } of held)
			expect(keyItem(key?.model ?? "", "text-to-video")?.reason).toMatch(
				/^G11a; first missing fact: (availability|request|acknowledgement|recovery|status route|count|container|frames): /,
			);
		expect(keyItem("seedance-2-fast-ext", "text-to-video")?.reason).toBe(
			"G11a; first missing fact: availability: a 308 to seedance-2-ext, and absent from the public catalog and llms.txt",
		);
	});

	test("a missing model listing holds every mode on the route", () => {
		for (const [model, operations] of [
			["doubao-seedance-1-0-pro-fast", ["first-frame-to-video", "image-reference-to-video"]],
			["grok-imagine-1.0-video", ["image-to-video"]],
			["MiniMax-H3-Max-Turbo", ["first-frame-to-video", "first-and-last-frame-to-video"]],
		] as const) {
			for (const operation of ["text-to-video", ...operations]) {
				expect(keyItem(model, operation)?.reason).toContain("first missing fact: availability:");
				expect(tagKinds(model, operation)).toEqual(["A"]);
			}
		}
		expect(keyItem("doubao-seedance-1-0-pro-quality", "text-to-video")?.reason).toContain(
			"first missing fact: status route:",
		);
	});

	test("Hailuo verifies 02 text and paired frames and covers each starting frame by contract", () => {
		for (const [model, operation, state, blockers] of [
			["MiniMax-Hailuo-02", "text-to-video", "verified", ["C"]],
			["MiniMax-Hailuo-02", "first-frame-to-video", "contract-covered", []],
			["MiniMax-Hailuo-02", "first-and-last-frame-to-video", "verified", ["D"]],
			["MiniMax-Hailuo-2.3", "text-to-video", "contract-covered", []],
			["MiniMax-Hailuo-2.3", "first-frame-to-video", "contract-covered", []],
		] as const) {
			expect(keyItem(model, operation)?.state).toBe(state);
			expect(tagKinds(model, operation)).toEqual([...blockers]);
			const items = result.items.filter(
				(item) => item.model === model && item.operation === operation,
			);
			expect(
				items
					.filter((item) => item.option?.startsWith("metadata."))
					.map(({ option, state, values }) => [option, state, values]),
			).toEqual(
				["metadata.prompt_optimizer", "metadata.fast_pretreatment", "metadata.aigc_watermark"].map(
					(option) => [option, state, "false, true"],
				),
			);
			expect(items.filter((item) => item.option === "resolution × duration")).toMatchObject(
				blockers[0] === "C"
					? [{ values: '"512P" × 6', state: "unknown", question: 11 }]
					: blockers[0] === "D"
						? [{ values: '"1080P" × 6', state: "pending", envelope: true }]
						: [],
			);
		}
		expect(tagKinds("MiniMax-Hailuo-2.3-Fast", "first-frame-to-video")).toEqual(["A"]);
	});

	test("dropping 02’s 512P at six seconds on a starting frame adds a separate C", () => {
		const model = "MiniMax-Hailuo-02";
		const operation = "first-frame-to-video";
		const contract = contractOptions(rows).map((entry) => {
			if (entry.key.model !== model || entry.key.operation !== operation || !entry.cells)
				return entry;
			const offered = entry.cells.offered.filter(
				(cell) => cell.resolution !== "512P" || cell.duration !== 6,
			);
			return { ...entry, cells: { ...entry.cells, offered } };
		});
		const reduced = coverage({ rows, contract });
		expect(tagKinds(model, operation, reduced)).toEqual(["C"]);
		expect(reduced.blocking).toEqual({ ...result.blocking, C: result.blocking.C + 1 });
	});

	test.each(["seedance-2", "seedance-2-fast"])(
		"%s covers text and both public frame operations independently",
		(model) => {
			const standard = model === "seedance-2";
			const slots = toapisFrameAdmissions(result.items).filter((slot) => slot.model === model);
			expect(slots).toHaveLength(3);
			for (const slot of slots) expect(slot).toMatchObject({ links: "Queue", files: "Held" });
			expect(keyItem(model, "text-to-video")).toMatchObject({
				state: standard ? "verified" : "contract-covered",
				slice: "G11a",
			});
			const text = toapisVideoCoverageRows().find(
				(row) => row.model === model && row.operations.includes("text-to-video"),
			);
			expect(text?.options.find(({ field }) => field === "duration")).toMatchObject({
				default: { state: "resolved", value: 0 },
				domain: { values: [-1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
			});
			for (const operation of [
				"image-reference-to-video",
				"video-reference-to-video",
				"multimodal-reference-to-video",
			])
				expect(keyItem(model, operation)?.state).toBe("pending");
			for (const operation of frameOperations) {
				const state =
					standard && operation === "first-and-last-frame-to-video"
						? "verified"
						: "contract-covered";
				const items = result.items.filter(
					(item) =>
						item.provider === "toapis" && item.model === model && item.operation === operation,
				);
				expect(keyItem(model, operation)).toMatchObject({ state, slice: "G11b" });
				expect(tagKinds(model, operation)).toEqual(["C", "D"]);
				expect(
					items
						.filter((item) => item.option && item.state === state)
						.map((item) => [item.option, item.values]),
				).toEqual([
					["duration", "4–15"],
					["resolution", '"480p", "720p"'],
					["aspect_ratio", '"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"'],
					["generate_audio", "false, true"],
					["seed", "-1–4294967295"],
					["watermark", "false, true"],
				]);
				expect(items.filter((item) => item.state !== state)).toMatchObject([
					{ option: "prompt", state: "unknown", question: 11 },
					{ option: "duration", state: "unknown", values: "-1, 0", question: 11 },
					...(standard
						? [{ option: "resolution", state: "pending", values: '"1080p", "4k"', envelope: true }]
						: []),
					{ option: "aspect_ratio", state: "unknown", values: '"adaptive"', question: 11 },
					{ option: "return_last_frame", state: "pending", values: "true", envelope: true },
					{ option: "real_avatar_group_id", state: "pending" },
				]);
				const row = toapisVideoCoverageRows().find(
					(row) => row.model === model && row.operations.includes(operation),
				);
				expect(row?.options.find(({ field }) => field === "duration")?.default).toEqual({
					state: "resolved",
					value: 0,
				});
				expect(row?.options.find(({ field }) => field === "aspect_ratio")?.default).toEqual({
					state: "resolved",
					value: standard ? "adaptive" : "16:9",
				});
			}
		},
	);

	test("Flash public frames fix Adaptive and retain Auto, likeness and delivery gaps", () => {
		const model = "seedance-2-5-flash";
		const slots = toapisFrameAdmissions(result.items).filter((slot) => slot.model === model);
		expect(slots).toHaveLength(3);
		for (const slot of slots) expect(slot).toMatchObject({ links: "Queue", files: "Held" });
		for (const operation of frameOperations) {
			const state = operation === "first-frame-to-video" ? "contract-covered" : "verified";
			const items = result.items.filter(
				(item) =>
					item.provider === "toapis" && item.model === model && item.operation === operation,
			);
			expect(keyItem(model, operation)).toMatchObject({ state, slice: "G11b" });
			expect(tagKinds(model, operation)).toEqual(["C", "D"]);
			expect(
				items.filter((item) => item.option && item.state === state).map((item) => item.option),
			).toEqual(["duration", "resolution", "generate_audio", "seed", "watermark"]);
			expect(items.filter((item) => item.state !== state)).toMatchObject([
				{ option: "prompt", state: "unknown", question: 10 },
				{ option: "duration", state: "unknown", values: "-1", question: 11 },
				{
					option: "output_format",
					state: "pending",
					values: '"mov"',
					envelope: true,
					slice: "G11b",
				},
				{
					option: "return_last_frame",
					state: "pending",
					values: "true",
					envelope: true,
					slice: "G11b",
				},
				{ option: "real_avatar_group_id", state: "pending" },
			]);
			const row = toapisVideoCoverageRows().find(
				(row) => row.model === model && row.operations.includes(operation),
			);
			expect(row?.options.find(({ field }) => field === "aspect_ratio")?.domain).toEqual({
				values: ["adaptive"],
			});
			expect(row?.options.some(({ field }) => field === "tools")).toBe(false);
		}
	});

	test("Vidu Q3 holds all six local slots and counts the five 1080p holds once per key", () => {
		const slots = toapisFrameAdmissions(result.items).filter(({ model }) =>
			["viduq3-pro", "viduq3-turbo"].includes(model),
		);
		expect(slots).toHaveLength(6);
		for (const { links, files, model, operation } of slots) {
			expect(files).toBe("Held");
			expect(links).toBe("Queue");
			expect(tagKinds(model, operation)).toEqual(["C", "D"]);
			expect(keyItem(model, operation)?.state).toBe(
				model === "viduq3-pro" ? "verified" : "contract-covered",
			);
			const items = result.items.filter(
				(item) =>
					item.provider === "toapis" && item.model === model && item.operation === operation,
			);
			expect(items.filter((item) => item.envelope)).toHaveLength(5);
			expect(items.filter((item) => item.question === 11).map((item) => item.option)).toEqual([
				"seed",
			]);
		}
	});

	const klingNegativePrompts = [
		["kling-v3", "text-to-video", "verified"],
		["kling-v3", "first-frame-to-video", "verified"],
		["kling-v3", "first-and-last-frame-to-video", "verified"],
		["kling-v2-6", "text-to-video", "contract-covered"],
		["kling-v2-6", "first-frame-to-video", "contract-covered"],
		["kling-v3-omni", "text-to-video", "contract-covered"],
	] as const;
	test.each(klingNegativePrompts)(
		"%s %s offers the full Kling negative prompt",
		(model, operation, state) => {
			const key = { ...klingV3TextKey, model, operation };
			const wire = "metadata.negative_prompt";
			expect(result.items.find((item) => sameKey(item, key) && item.option === wire)).toMatchObject(
				{
					state,
					values: "up to 2500 characters",
				},
			);
			if (model !== "kling-v3-omni") {
				const camera = result.items.find(
					(item) => sameKey(item, key) && item.option === "metadata.camera_control",
				);
				if (!camera) throw new Error("Missing Kling camera control");
				expect(camera).toMatchObject({
					state: "unknown",
					question: 11,
					reason: expect.stringContaining("no documented camera type or configuration values"),
				});
				expect(itemKind(camera, undefined, () => false)).toEqual({
					kind: "B",
					classes: ["nested object"],
				});
				expect(tagKinds(model, operation)).not.toContain("C");
			}
		},
	);

	test("Kling negative prompt coverage needs both the code point and UTF-8 limits", () => {
		const row = toapisVideoQueueRowFor({ ...klingV3TextKey, model: "kling-v3-omni" });
		if (!row) throw new Error("Missing Kling Omni text row");
		const wire = "metadata.negative_prompt";
		const gap = (maxLength: number, maxBytes: number) => {
			const fields = [{ wire, kind: "free-text", optional: true, maxLength, maxBytes }] as const;
			const offered = offeredToapisVideo({ ...row, fields });
			return offerGap({ maxLength: 2500 }, offered[wire]);
		};
		expect(gap(2500, 10_000)).toBeNull();
		expect(gap(2499, 10_000)).toBe("composer allows 2499 of 2500 characters");
		expect(gap(2500, 9999)).toStartWith("Siluet's 9999-byte envelope");
	});

	test("Kling v3 Omni opens public frames with negative text and holds only 4k for Gallery", () => {
		const model = "kling-v3-omni";
		const slots = toapisFrameAdmissions(result.items).filter((slot) => slot.model === model);
		expect(slots).toHaveLength(3);
		for (const slot of slots) expect(slot).toMatchObject({ links: "Queue", files: "Held" });
		for (const operation of frameOperations) {
			const state = operation === "first-frame-to-video" ? "contract-covered" : "verified";
			expect(tagKinds(model, operation)).toEqual(["D"]);
			expect(
				result.items.find(
					(item) =>
						item.model === model &&
						item.operation === operation &&
						item.option === "metadata.negative_prompt",
				),
			).toMatchObject({ state, slice: "G11b", values: "up to 2500 characters" });
		}
	});

	test("Kling 4.0 covers public image references and keeps framing and output holds", () => {
		const model = "kling-4.0";
		const refs = "image-reference-to-video";
		expect(keyItem(model, refs)).toMatchObject({ state: "contract-covered", slice: "G11c" });
		expect(tagKinds(model, refs)).toEqual(["C", "D"]);
		for (const reference of ["video-reference-to-video", "image-and-video-reference-to-video"])
			expect(tagKinds(model, reference)).toEqual(["A"]);
	});

	test("Kling 4.0 Flash opens public references beside the starting frame and retains automatic framing holds", () => {
		const model = "kling-4.0-flash";
		const operation = "first-frame-to-video";
		expect(keyItem(model, operation)).toMatchObject({ state: "verified", slice: "G11b" });
		expect(tagKinds(model, operation)).toEqual([]);
		expect(
			toapisFrameAdmissions(result.items).filter((slot) => slot.model === model),
		).toMatchObject([{ slot: "start", links: "Queue", files: "Held" }]);
		const options = (mode: string) =>
			result.items.filter(
				(item) =>
					item.provider === "toapis" &&
					item.model === model &&
					item.operation === mode &&
					item.option,
			);
		expect(options(operation)).toMatchObject([
			{ option: "prompt", state: "verified", values: "up to 8000 characters" },
			{
				option: "duration",
				state: "verified",
				values: "3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20",
			},
			{ option: "watermark", state: "verified", values: "false, true" },
		]);
		expect(keyItem(model, "text-to-video")?.state).toBe("contract-covered");
		expect(tagKinds(model, "text-to-video")).toEqual(["C"]);
		expect(options("text-to-video").filter((item) => item.state === "pending")).toMatchObject([
			{ option: "aspect_ratio", reason: 'composer omits "auto"' },
		]);
		const refs = "image-reference-to-video";
		expect(keyItem(model, refs)).toMatchObject({ state: "contract-covered", slice: "G11c" });
		expect(tagKinds(model, refs)).toEqual(["C"]);
		expect(options(refs).filter((item) => item.state === "pending")).toMatchObject([
			{ option: "aspect_ratio", reason: 'composer omits "auto"' },
		]);
		expect(options(refs)).toContainEqual(
			expect.objectContaining({ option: "image_urls", values: "1–10", state: "contract-covered" }),
		);
		for (const reference of ["video-reference-to-video", "image-and-video-reference-to-video"])
			expect(tagKinds(model, reference)).toEqual(["A"]);
	});

	test("legacy Kling has five public frame slots and seven held local slots", () => {
		const slots = toapisFrameAdmissions(result.items).filter((slot) =>
			["kling-v3", "kling-v2-6", "kling-3.0-turbo"].includes(slot.model),
		);
		expect(slots).toHaveLength(7);
		for (const { model, operation, links, files } of slots) {
			const held = model === "kling-v2-6" && operation === "first-and-last-frame-to-video";
			expect(files).toBe("Held");
			expect(links).toBe(held ? "pending" : "Queue");
			expect(tagKinds(model, operation)).toEqual(held ? ["A"] : ["D"]);
		}
	});

	test("MAGI-2 holds only 21:9 per admitted key and leaves multimodal references in A", () => {
		for (const [operation, state] of [
			["text-to-video", "verified"],
			["first-frame-to-video", "contract-covered"],
			["first-and-last-frame-to-video", "verified"],
			["multimodal-reference-to-video", "pending"],
		] as const) {
			expect(keyItem("magi-2", operation)).toMatchObject({
				route: "POST /v1/videos/generations",
				state,
			});
			expect(tagKinds("magi-2", operation)).toEqual([state === "pending" ? "A" : "D"]);
			const options = result.items.filter(
				(item) =>
					item.provider === "toapis" &&
					item.model === "magi-2" &&
					item.operation === operation &&
					item.option,
			);
			if (state !== "pending") {
				expect(options).toHaveLength(operation === "text-to-video" ? 7 : 6);
				const row = toapisVideoCoverageRows().find(
					(row) => row.model === "magi-2" && row.operations.includes(operation),
				);
				expect(row?.options.find((option) => option.field === "prompt")?.default).toMatchObject({
					state: "unresolved",
					reason: "a prompt is required in every mode",
				});
			}
			expect(options.filter((item) => item.envelope).map((item) => item.values)).toEqual(
				state === "pending" ? [] : ['"21:9"'],
			);
		}
	});

	test("H3 opens only eight public frame keys and keeps the automatic tier holds under D", () => {
		const slots = toapisFrameAdmissions(result.items);
		for (const model of [
			"MiniMax-H3",
			"MiniMax-H3-Highspeed",
			"MiniMax-H3-Lite",
			"MiniMax-H3-Max",
		]) {
			expect(tagKinds(model, "multimodal-reference-to-video")).toEqual(["A"]);
			const entries = slots.filter((slot) => slot.model === model);
			expect(entries).toHaveLength(3);
			for (const slot of entries) expect(slot).toMatchObject({ links: "Queue", files: "Held" });
			for (const operation of frameOperations) {
				expect(keyItem(model, operation)?.state).toBe(
					model === "MiniMax-H3" ? "verified" : "contract-covered",
				);
				expect(tagKinds(model, operation)).toEqual(
					model === "MiniMax-H3-Max" || model === "MiniMax-H3" ? ["D"] : [],
				);
			}
		}
	});

	test("Grok verifies the pair, covers the start and keeps both frame holds", () => {
		const model = "grok-video-1.5";
		const slots = toapisFrameAdmissions(result.items).filter((slot) => slot.model === model);
		expect(slots).toHaveLength(3);
		for (const slot of slots) expect(slot).toMatchObject({ links: "Queue", files: "Held" });
		for (const operation of frameOperations) {
			const state = operation === "first-frame-to-video" ? "contract-covered" : "verified";
			expect(keyItem(model, operation)).toMatchObject({ state, slice: "G11b" });
			expect(tagKinds(model, operation)).toEqual(["D"]);
			expect(
				result.items.find(
					(item) =>
						item.model === model && item.operation === operation && item.option === "prompt",
				),
			).toMatchObject({ state: "unknown", question: 10 });
		}
	});

	test("Ext reports each image domain without counting the 15 second exclusion as a hold", () => {
		const operation = "image-reference-to-video";
		for (const [model, state, values] of [
			["seedance-2-ext", "contract-covered", "1–9"],
			["seedance-2.5-ext", "verified", "1–30"],
		] as const) {
			expect(keyItem(model, operation)).toMatchObject({ state, slice: "G11c" });
			expect(tagKinds(model, operation)).toEqual([]);
			expect(
				result.items.find(
					(item) =>
						item.model === model &&
						item.operation === operation &&
						item.option === "reference_images",
				),
			).toMatchObject({ state, values });
		}
		const model = "seedance-2.5-ext";
		const offered = verifiedOptions.map((entry) =>
			entry.key.model === model && entry.key.operation === operation
				? { ...entry, offered: { ...entry.offered, reference_images: { minimum: 1, maximum: 10 } } }
				: entry,
		);
		const capped = coverage({ rows, offered });
		expect(tagKinds(model, operation, capped)).toEqual(["C"]);
		expect(capped.tagBlocking).toBe(result.tagBlocking + 1);
	});
	test("Seedance 2.5 Ext covers images, clips and sounds, and 15 seconds is not a domain", () => {
		const model = "seedance-2.5-ext";
		const operation = "multimodal-reference-to-video";
		expect(keyItem(model, operation)).toMatchObject({ state: "contract-covered", slice: "G11c" });
		expect(tagKinds(model, operation)).toEqual([]);
		expect(
			result.items.filter(
				(item) => item.model === model && item.operation === operation && item.option,
			),
		).toMatchObject([
			{ option: "prompt", state: "unknown", question: 10 },
			{ option: "seconds", state: "contract-covered", values: expect.not.stringMatching(/\b15\b/) },
			{ option: "size", state: "contract-covered" },
			{ option: "resolution", state: "contract-covered" },
			{ option: "reference_images", state: "contract-covered", values: "1–30" },
			{ option: "video_with_roles", state: "contract-covered", values: "1–10" },
			{ option: "audio_with_roles", state: "contract-covered", values: "1–10" },
		]);
		// The pricing page is bound by this family's own check alone.
		const { sha256 } = seedancePricingGuide;
		try {
			Object.assign(seedancePricingGuide, { sha256: "0".repeat(64) });
			const held = toapisVideoCoverageRows().find(
				(row) => row.model === model && row.operations.includes(operation),
			);
			expect(held).toMatchObject({ countHeld: true, pending: [expect.stringMatching(/^G11c: /)] });
		} finally {
			Object.assign(seedancePricingGuide, { sha256 });
		}
		// A list the composer cuts short blocks the tag.
		const capped = coverage({
			rows,
			contract: contractOptions(rows).map((entry) =>
				entry.key.model === model && entry.key.operation === operation
					? {
							...entry,
							offered: { ...entry.offered, audio_with_roles: { minimum: 0, maximum: 3 } },
						}
					: entry,
			),
		});
		expect(tagKinds(model, operation, capped)).toEqual(["C"]);
	});
	test("Grok verifies reference mode without counting provider exclusions as Gallery holds", () => {
		const model = "grok-video-1.5";
		const operation = "image-reference-to-video";
		expect(keyItem(model, operation)).toMatchObject({ state: "verified", slice: "G11c" });
		expect(tagKinds(model, operation)).toEqual([]);
		expect(
			result.items.filter(
				(item) => item.model === model && item.operation === operation && item.option,
			),
		).toMatchObject([
			{ option: "prompt", state: "unknown", question: 10 },
			{ option: "duration", state: "verified" },
			{ option: "resolution", state: "verified", values: '"480p", "720p"' },
			{
				option: "aspect_ratio",
				state: "verified",
				values: '"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"',
			},
			{ option: "reference_images", state: "verified", values: "1–7" },
		]);
	});

	test("HappyHorse opens one public starting frame with an optional prompt and the full seed range", () => {
		const model = "happyhorse-1.1";
		const operation = "first-frame-to-video";
		expect(keyItem(model, operation)).toMatchObject({ state: "verified", slice: "G11b" });
		expect(tagKinds(model, operation)).toEqual([]);
		expect(
			toapisFrameAdmissions(result.items).filter((slot) => slot.model === model),
		).toMatchObject([{ slot: "start", links: "Queue", files: "Held" }]);
		const options = result.items.filter(
			(item) => item.model === model && item.operation === operation && item.option,
		);
		expect(options).toMatchObject([
			{ option: "prompt", state: "verified", values: "up to 5000 characters" },
			{ option: "duration", state: "verified" },
			{ option: "resolution", state: "verified", values: '"720P", "1080P"' },
			{ option: "seed", state: "verified", values: "0–2147483647" },
			{ option: "watermark", state: "verified" },
		]);
		const row = toapisVideoCoverageRows().find(
			(row) => row.model === model && row.operations.includes(operation),
		);
		expect(row?.options.find(({ field }) => field === "prompt")?.default).toMatchObject({
			state: "unresolved",
			reason: expect.stringContaining("may be omitted"),
		});
	});

	test("HappyHorse text and image references verify the full seed range and keep both envelope holds", () => {
		const model = "happyhorse-1.1";
		expect(tagKinds(model, "video-edit")).toEqual(["A"]);
		for (const operation of ["text-to-video", "image-reference-to-video"]) {
			expect(keyItem(model, operation)?.state).toBe("verified");
			expect(tagKinds(model, operation)).toEqual(["D"]);
			const seeds = result.items.filter(
				(item) => item.model === model && item.operation === operation && item.option === "seed",
			);
			expect(seeds).toMatchObject([{ state: "verified", values: "0–2147483647" }]);
		}
		expect(
			result.items.find(
				(item) =>
					item.model === model &&
					item.operation === "image-reference-to-video" &&
					item.option === "reference_images",
			),
		).toMatchObject({ state: "verified", values: "1–9" });
	});

	test.each(["seedance-2-6", "seedance-2-6-flash"])(
		"ToAPIs keeps all six %s operations pending and the extension outside the picker",
		(model) => {
			const operations = [
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"multimodal-reference-to-video",
				"video-edit",
				"video-extension",
			] as const;
			const rows = ledger.providers.toapis.rows.filter((row) => row.ids.includes(model));
			expect(rows).toMatchObject([{ operations, d4: "declared", sources: [model] }]);
			for (const operation of operations) {
				expect(keyItem(model, operation)?.state).toBe("pending");
				expect(tagKinds(model, operation)).toEqual(["A"]);
			}
			expect(toapisVideoRows.some(({ key }) => key.model === model)).toBe(false);
			for (const held of [model, "muse-video-2"])
				expect(extensionHolds.some((row) => row.provider === "toapis" && row.model === held)).toBe(
					false,
				);
		},
	);

	test("ToAPIs still holds the earlier Muse Image and both Muse Video IDs", () => {
		for (const [model, operations] of [
			["muse-image", ["text-to-image", "reference-image-edit"]],
			["muse-video", ["text-to-video", "image-reference-to-video"]],
			[
				"muse-video-2",
				[
					"text-to-video",
					"first-frame-to-video",
					"first-and-last-frame-to-video",
					"video-edit",
					"multimodal-reference-to-video",
					"video-extension",
				],
			],
		] as const) {
			const route = model.startsWith("muse-image")
				? "POST /v1/images/generations"
				: "POST /v1/videos/generations";
			const items = result.items.filter(
				(item) => item.provider === "toapis" && item.model === model,
			);
			expect(items.map((item) => [item.route, item.operation, item.state, item.option])).toEqual(
				operations.map((operation) => [route, operation, "pending", undefined]),
			);
			expect(
				result.tag
					.filter(({ key }) => key?.provider === "toapis" && key.model === model)
					.map(({ kind, key }) => [kind, key?.operation]),
			).toEqual(operations.map((operation) => ["A", operation]));
			if (!model.endsWith("-2"))
				for (const item of items) expect(item.reason).toContain("availability:");
		}
	});

	test("HappyWan keeps delivery holds on all eight keys and composer holds only on references", () => {
		const slots = toapisFrameAdmissions(result.items);
		for (const model of ["happywan", "happywan-prime"]) {
			for (const operation of [
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"multimodal-reference-to-video",
			]) {
				expect(keyItem(model, operation)?.state).toBe(
					model === "happywan" ? "verified" : "contract-covered",
				);
				const references = operation === "multimodal-reference-to-video";
				expect(tagKinds(model, operation)).toEqual(references ? ["C", "D"] : ["D"]);
				const held = result.items.filter(
					(i) =>
						i.provider === "toapis" &&
						i.route === "POST /v1/videos/generations" &&
						i.model === model &&
						i.operation === operation &&
						i.state === "pending" &&
						!i.envelope,
				);
				expect(held.map(({ option, values }) => [option, values]).sort(byJson)).toEqual(
					references
						? [
								["reference_task_type", '"auto"'],
								["video_with_roles", "1–10"],
								["audio_with_roles", "2, 3, 4, 5, 6, 7, 8, 9, 10"],
								[
									"reference combinations",
									'"audio alone", "explicit cross-modal ordering", "local inputs"',
								],
							].sort(byJson)
						: [],
				);
			}
			const frames = slots.filter(
				(row) => row.route === "POST /v1/videos/generations" && row.model === model,
			);
			expect(frames.map((row) => row.slot).sort()).toEqual(["end", "start", "start"]);
			for (const slot of frames) expect(slot).toMatchObject({ links: "Queue", files: "Pending" });
			for (const operation of ["last-frame-to-video", "video-edit", "video-extension"])
				expect(tagKinds(model, operation)).toEqual(["A"]);
		}
	});

	test("Wan 3.0 qualifies free text on Standard and keeps C and D for each text key", () => {
		expect(keyItem("wan3.0-video", "text-to-video")?.state).toBe("verified");
		expect(keyItem("wan3.0-video-prime", "text-to-video")?.state).toBe("contract-covered");
		expect(tagKinds("wan3.0-video", "text-to-video")).toEqual(["C", "D"]);
		expect(tagKinds("wan3.0-video-prime", "text-to-video")).toEqual(["C", "D"]);
		for (const model of ["wan3.0-video", "wan3.0-video-prime"]) {
			expect(
				result.items.find(
					(i) =>
						i.model === model &&
						i.operation === "text-to-video" &&
						i.option === "metadata.negative_prompt",
				),
			).toMatchObject({ state: "unknown", question: 10, reason: "character limit not documented" });
			const cells = result.items.filter(
				(item) =>
					item.model === model &&
					item.operation === "text-to-video" &&
					item.option === "resolution × ratio",
			);
			// Both IDs hold 1080p 21:9 and three adaptive cells.
			expect(cells.map(({ values }) => values)).toEqual([
				'"1080p" × "21:9"',
				'"480p" × "adaptive"',
				'"720p" × "adaptive"',
				'"1080p" × "adaptive"',
			]);
		}
	});

	test("Wan 3.0 frame links qualify Standard and cover Prime, with adaptive and 1080p still held", () => {
		for (const operation of ["first-frame-to-video", "first-and-last-frame-to-video"] as const) {
			for (const model of ["wan3.0-video", "wan3.0-video-prime"]) {
				expect(keyItem(model, operation)?.state).toBe(
					model === "wan3.0-video" ? "verified" : "contract-covered",
				);
				expect(tagKinds(model, operation)).toEqual(["C", "D"]);
				const items = result.items.filter((i) => i.model === model && i.operation === operation);
				expect(items.filter((i) => i.option === "resolution × ratio")).toHaveLength(9);
				expect(items.find((i) => i.option === "metadata.negative_prompt")).toMatchObject({
					state: "unknown",
					question: 10,
				});
			}
		}
	});

	test.each([wan26TextKey, wan26Frame.key])(
		"Wan 2.6 qualifies one optional reference audio URL on $operation",
		(key) => {
			const representative = derivedVerifiedOperations.find((entry) => sameKey(entry.key, key));
			expect(representative?.classes).toContain(untestedClasses.referenceAudio);
			const row = toapisVideoQueueRowFor(key);
			if (!row) throw new Error("Missing Wan 2.6 Queue row");
			expect(offeredToapisVideo(row)["metadata.audio_url"]).toEqual({ minimum: 0, maximum: 1 });
			const { wanAudio: _, ...withoutAudio } = row;
			const offered = verifiedOptions.map((entry) =>
				sameKey(entry.key, key) ? { ...entry, offered: offeredToapisVideo(withoutAudio) } : entry,
			);
			const reduced = coverage({ rows, offered });
			expect(
				reduced.items.find((item) => sameKey(item, key) && item.option === "metadata.audio_url"),
			).toMatchObject({ state: "pending", reason: "not offered by the composer" });
			expect(tagKinds(key.model, key.operation, reduced)).toEqual(["C"]);
		},
	);

	test("Wan 2.6 covers explicit sizes and text settings while holding tier and ratio", () => {
		const text = result.items.filter((item) => sameKey(item, wan26TextKey));
		const held = expect.stringContaining("tier-and-ratio production wire with disable_nsfw: false");
		expect(text.find(({ option }) => !option)?.state).toBe("verified");
		const settings = text.filter(
			({ option }) =>
				option?.startsWith("metadata.") ||
				option === "size" ||
				option === "resolution" ||
				option === "aspect_ratio",
		);
		expect(settings).toMatchObject([
			{ option: "size", state: "unknown", values: "other WIDTH*HEIGHT sizes", question: 11 },
			{
				option: "size",
				state: "verified",
				values:
					'"1280*720", "720*1280", "960*960", "1088*832", "832*1088", "1920*1080", "1080*1920", "1440*1440", "1632*1248", "1248*1632"',
			},
			{ option: "resolution", state: "pending", values: '"720p", "1080p"', reason: held },
			{
				option: "aspect_ratio",
				state: "pending",
				values: '"16:9", "9:16", "1:1", "4:3", "3:4"',
				reason: held,
			},
			{
				option: "metadata.negative_prompt",
				state: "contract-covered",
				values: "up to 500 characters",
			},
			{ option: "metadata.shot_type", state: "verified", values: '"single", "multi"' },
			{ option: "metadata.audio_url", state: "verified", values: "0–1" },
			{
				option: "metadata.template",
				state: "unknown",
				question: 10,
				reason: "character limit not documented",
			},
		]);
		const entry = verifiedOptions.find(({ key }) => sameKey(key, wan26TextKey));
		expect(entry?.offered).toMatchObject({
			"metadata.negative_prompt": { maxCodePoints: 500 },
			"metadata.shot_type": { values: ["single", "multi"] },
			"metadata.template": { maxBytes: 4000 },
		});
		expect(tagKinds("wan2.6", "text-to-video")).toEqual(["C"]);
	});

	test("Wan 2.6 text loses coverage for narrowed settings even while its other holds remain", () => {
		const offered = verifiedOptions.map((entry) =>
			sameKey(entry.key, wan26TextKey)
				? {
						...entry,
						offered: {
							...entry.offered,
							"metadata.negative_prompt": { maxCodePoints: 499 },
							"metadata.shot_type": { values: ["single"] },
							"metadata.template": { maxBytes: 3999 },
						},
					}
				: entry,
		);
		const reduced = coverage({ rows, offered });
		expect(
			reduced.items.filter(
				(item) => sameKey(item, wan26TextKey) && item.option?.startsWith("metadata."),
			),
		).toMatchObject([
			{ option: "metadata.negative_prompt", state: "pending" },
			{ option: "metadata.shot_type", state: "pending", reason: 'composer omits "multi"' },
			{ option: "metadata.audio_url", state: "verified" },
			{ option: "metadata.template", state: "unknown", question: 6 },
		]);
		expect(tagKinds("wan2.6", "text-to-video", reduced)).toEqual(["C"]);
	});

	test("Wan 2.6 verifies one public image and holds video references and Flash", () => {
		const model = "wan2.6";
		const operation = "first-frame-to-video";
		expect(keyItem(model, operation)).toMatchObject({ state: "verified", slice: "G11b" });
		expect(tagKinds(model, operation)).toEqual([]);
		expect(
			toapisFrameAdmissions(result.items).filter((slot) => slot.model === model),
		).toMatchObject([{ slot: "start", links: "Queue", files: "Held" }]);
		const options = result.items.filter(
			(item) =>
				item.provider === "toapis" &&
				item.model === model &&
				item.operation === operation &&
				item.option,
		);
		expect(options).toMatchObject([
			{ option: "prompt", state: "verified", values: "up to 1500 characters" },
			{
				option: "duration",
				state: "verified",
				values: "2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15",
			},
			{ option: "resolution", state: "verified", values: '"720p", "1080p"' },
			{ option: "aspect_ratio", state: "verified", values: '"16:9", "9:16", "1:1", "4:3", "3:4"' },
			{ option: "audio", state: "verified", values: "false, true" },
			{ option: "watermark", state: "verified", values: "false, true" },
			{ option: "prompt_extend", state: "verified", values: "false, true" },
			{ option: "seed", state: "unknown", question: 11 },
			{ option: "metadata.negative_prompt", state: "verified", values: "up to 500 characters" },
			{ option: "metadata.audio_url", state: "verified", values: "0–1" },
			{ option: "metadata.template", state: "unknown", question: 10 },
		]);
		// Unknown provider bounds still allow these fields within the local limits.
		const entry = verifiedOptions.find(
			({ key }) => key.provider === "toapis" && key.model === model && key.operation === operation,
		);
		expect(entry?.offered).toMatchObject({
			seed: { minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
			"metadata.template": { maxBytes: 4000 },
		});
		expect(tagKinds(model, "video-reference-to-video")).toEqual(["A"]);
		for (const mode of [operation, "video-reference-to-video"])
			expect(tagKinds("wan2.6-flash", mode)).toEqual(["A"]);
	});

	test("Vidu text keeps its residual metadata holds and Kling Omni text holds only 4k", () => {
		const gaps = (model: string) =>
			result.items
				.filter(
					(item) =>
						item.provider === "toapis" &&
						item.model === model &&
						item.operation === "text-to-video" &&
						item.state !== "contract-covered" &&
						item.state !== "verified",
				)
				.map(({ option, state, question }) => [option, state, question]);
		for (const model of ["viduq3-pro", "viduq3-turbo"]) {
			expect(tagKinds(model, "text-to-video")).toEqual(["C"]);
			expect(gaps(model)).toEqual([
				["seed", "unknown", 11],
				...["auto_subjects", "bgm", "voice_id", "off_peak"].map((name) => [
					`metadata.${name}`,
					"pending",
					undefined,
				]),
			]);
		}
		expect(tagKinds("kling-v3-omni", "text-to-video")).toEqual(["D"]);
		expect(gaps("kling-v3-omni")).toEqual(
			Array(3).fill(["mode × aspect_ratio", "pending", undefined]),
		);
	});

	test("a missing ToAPIs contract leaves its key pending without Poyo.ai frame holds", () => {
		const model = "kling-v3-omni";
		const contract = contractOptions(rows).filter(
			({ key }) => key.provider !== "toapis" || key.model !== model,
		);
		const item = coverage({ rows, contract }).items.find(
			(item) =>
				item.provider === "toapis" &&
				item.model === model &&
				item.operation === "text-to-video" &&
				!item.option,
		);
		expect(item).toMatchObject({ state: "pending", slice: "G11a" });
	});

	test("a missing video registration holds both verified and contract-covered text keys", () => {
		const filtered = toapisVideoCoverageRows().filter(
			(row) => !row.model.startsWith("happywan") || !row.operations.includes("text-to-video"),
		);
		const missing = coverage({ rows, toapis: [...toapisRows(), ...filtered] });
		for (const model of ["happywan", "happywan-prime"]) {
			expect(tagKinds(model, "text-to-video", missing)).toEqual(["A"]);
			expect(tagKinds(model, "first-frame-to-video", missing)).toEqual(["D"]);
		}
	});

	test("a stale status guide returns the three admitted Wan text keys to A", () => {
		const wanStale = coverage({
			rows,
			toapis: [...toapisRows(), ...toapisVideoCoverageRows("0".repeat(64))],
		});
		for (const model of ["wan2.6", "wan3.0-video", "wan3.0-video-prime"]) {
			expect(
				wanStale.items.find(
					(candidate) =>
						candidate.model === model &&
						candidate.operation === "text-to-video" &&
						!candidate.option,
				),
			).toMatchObject({
				state: "pending",
				reason: expect.stringContaining("Queue waits for a review"),
			});
			expect(tagKinds(model, "text-to-video", wanStale)).toEqual(["A"]);
		}
	});

	test("a count note bound to a stale status guide leaves its keys in A", () => {
		const stale = "0".repeat(64);
		// The default contract options still list the rows; the stale coverage rows hold them anyway.
		const staleResult = coverage({
			rows,
			toapis: [...toapisRows(), ...toapisVideoCoverageRows(stale)],
		});
		for (const model of ["seedance-2-5-flash", "seedance-2-ext", "seedance-2.5-ext"]) {
			const item = staleResult.items.find(
				(candidate) =>
					candidate.model === model && candidate.operation === "text-to-video" && !candidate.option,
			);
			expect(item).toMatchObject({ state: "pending" });
			expect(item?.reason).toContain("Queue waits for a review");
		}
		for (const [model, operation] of klingNegativePrompts)
			expect(tagKinds(model, operation, staleResult)).toEqual(["A"]);
		// 2.5 flash's C and D leave with it, so A gains three keys less its C and D.
		expect(
			staleResult.tag
				.filter(
					({ key }) =>
						key?.provider === "toapis" &&
						key.operation === "text-to-video" &&
						["seedance-2-5-flash", "seedance-2-ext", "seedance-2.5-ext"].includes(key.model),
				)
				.map(({ kind }) => kind),
		).toEqual(["A", "A", "A"]);
		// The three Wan text keys, the other eight rule 3 keys, batch 2's six and both Kling 4.0 keys bind the
		// same status guide through their count or container notes, so they join A too.
		// The same guide binds all five Wan frame keys, all five admitted Hailuo keys and eight HappyWan keys. Three MAGI-2 keys use it too.
		// HappyHorse image references and the starting frame use that status guide for count and MP4.
		// The measured Flash edit also depends on the status guide.
		expect(staleResult.tag).toContainEqual(
			expect.objectContaining({
				kind: "A",
				key: expect.objectContaining({
					provider: "toapis",
					model: "seedance-2-5-flash",
					operation: "video-edit",
				}),
			}),
		);
		for (const model of [
			"seedance-2-5-flash",
			"seedance-2",
			"seedance-2-fast",
			"MiniMax-H3",
			"MiniMax-H3-Highspeed",
			"MiniMax-H3-Lite",
			"MiniMax-H3-Max",
			"MiniMax-Hailuo-02",
			"grok-video-1.5",
			"kling-v3-omni",
		])
			for (const operation of frameOperations)
				expect(tagKinds(model, operation, staleResult)).toEqual(["A"]);
		for (const model of [
			"MiniMax-Hailuo-2.3",
			"kling-4.0-flash",
			"wan2.6",
			"happyhorse-1.1",
			"gemini-omni-flash-preview-official",
			"gemini-omni-1.1-flash-preview-official",
		])
			expect(tagKinds(model, "first-frame-to-video", staleResult)).toEqual(["A"]);
		expect(
			staleResult.listed.some(({ key }) => key.model === "gemini-omni-flash-preview-official"),
		).toBeFalse();
		expect(tagKinds("grok-video-1.5", "image-reference-to-video", staleResult)).toEqual(["A"]);
		expect(keyItem("grok-video-1.5", "image-reference-to-video", staleResult)?.reason).toContain(
			"G11c: Queue waits for a review",
		);
		for (const model of [
			"seedance-2-ext",
			"seedance-2.5-ext",
			"kling-4.0",
			"kling-4.0-flash",
			"kling-v3-omni",
		])
			expect(tagKinds(model, "image-reference-to-video", staleResult)).toEqual(["A"]);
		expect(staleResult.blocking.A).toBe(result.blocking.A + 84);
	});

	test("only a row that fixes the last frame offers it", () => {
		const offered = (model: string) =>
			toapisVideoOptions.find(({ key }) => key.model === model && key.operation === "text-to-video")
				?.offered;
		for (const model of ["seedance-2-mini", "seedance-2-5-flash"])
			expect(offered(model)?.return_last_frame).toEqual({ values: [false] });
		for (const model of ["seedance-2-ext", "seedance-2.5-ext"])
			expect(Object.keys(offered(model) ?? {})).not.toContain("return_last_frame");
	});
});

test("a key reads its own provider's retired pages, and a third provider reads none", () => {
	const page = (model: string) => ({ models: [model] }) as unknown as ToapisPage;
	const pages = {
		toapis: new Map([["shared-id", page("shared-id")]]),
		poyo: new Map([["shared-id", page("shared-id")]]),
	};
	expect(retiredPageFor({ provider: "toapis", model: "shared-id" }, pages)).toBe(
		pages.toapis.get("shared-id"),
	);
	expect(retiredPageFor({ provider: "poyo", model: "shared-id" }, pages)).toBe(
		pages.poyo.get("shared-id"),
	);
	expect(retiredPageFor({ provider: "runway", model: "shared-id" }, pages)).toBeUndefined();
});

test("Kling's mode is part of the frame grid: a dropped mode-and-ratio pair is that exact gap", () => {
	const isV3 = (entry: { key: { model: string; operation: string } }) =>
		entry.key.model === "kling-v3" && entry.key.operation === "text-to-video";
	const gaps = (offered: typeof verifiedOptions) =>
		coverage({ rows, offered })
			.items.filter(
				(item) =>
					isV3({ key: item }) &&
					item.option === "mode × aspect_ratio" &&
					item.reason === "not offered by the composer",
			)
			.map(({ values }) => values);
	expect(gaps(verifiedOptions)).toEqual([]);
	const dropped = verifiedOptions.map((entry) =>
		isV3(entry) && entry.cells
			? {
					...entry,
					cells: {
						...entry.cells,
						offered: entry.cells.offered.filter(
							(cell) => !(cell.mode === "pro" && cell.aspect_ratio === "1:1"),
						),
					},
				}
			: entry,
	);
	expect(gaps(dropped)).toEqual(['"pro" × "1:1"']);
});

test("Kling 4.0 sends SDR alone: its grid names the SDR cells, and a dropped pair is that exact gap", () => {
	const isKling4 = (entry: { key: { model: string; operation: string } }) =>
		entry.key.model === "kling-4.0" && entry.key.operation === "text-to-video";
	// A contract-covered key reads its cells from the contract options.
	const contract = contractOptions(rows);
	const gaps = (options: typeof contract) =>
		coverage({ rows, contract: options })
			.items.filter(
				(item) =>
					isKling4({ key: item }) &&
					item.option === "resolution × aspect_ratio" &&
					item.reason === "not offered by the composer",
			)
			.map(({ values }) => values);
	// Only `auto`, which the composer leaves out, as on Wan 3.0's adaptive; HDR is one held option.
	expect(gaps(contract)).toEqual(['"720p" × "auto"', '"1080p" × "auto"', '"4k" × "auto"']);
	const dropped = contract.map((entry) =>
		isKling4(entry) && entry.cells
			? {
					...entry,
					cells: {
						...entry.cells,
						offered: entry.cells.offered.filter(
							(cell) => !(cell.resolution === "720p" && cell.aspect_ratio === "9:16"),
						),
					},
				}
			: entry,
	);
	expect(gaps(dropped)).toEqual([
		'"720p" × "auto"',
		'"720p" × "9:16"',
		'"1080p" × "auto"',
		'"4k" × "auto"',
	]);
});

test("Kling 4.0's grid projects onto SDR only while Queue's offer is that same single value", () => {
	const isKling4 = (entry: { key: { model: string; operation: string } }) =>
		entry.key.model === "kling-4.0" && entry.key.operation === "text-to-video";
	const contract = contractOptions(rows);
	const gaps = (dynamicRange: { values: string[] } | undefined) =>
		coverage({
			rows,
			contract: contract.map((entry) => {
				if (!isKling4(entry)) return entry;
				const { dynamic_range: _, ...rest } = entry.offered;
				return {
					...entry,
					offered: dynamicRange ? { ...rest, dynamic_range: dynamicRange } : rest,
				};
			}),
		})
			.items.filter(
				(item) =>
					isKling4({ key: item }) &&
					item.option === "resolution × aspect_ratio" &&
					item.reason === "not offered by the composer",
			)
			.map(({ values }) => values);
	expect(gaps({ values: ["sdr"] })).not.toContain('"720p" × "16:9"');
	// Without the value in the offer, or with another one, the documented SDR cells are unnamed.
	expect(gaps(undefined)).toContain('"720p" × "16:9"');
	expect(gaps({ values: ["hdr"] })).toContain('"720p" × "16:9"');
});

test("Poyo.ai's text auto notes never reach a ToAPIs key with the same model ID", () => {
	const auto = (provider: "poyo" | "toapis", resolution: string) =>
		cellKind(
			{
				provider,
				model: "kling-4.0",
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			{
				cell: { resolution, aspect_ratio: "auto" },
				state: "pending",
				reason: "not offered by the composer",
			},
		);
	// Poyo.ai's kling-4.0 page treats auto as 16:9, so its 1080p auto cell reads 1,920 × 1,080.
	expect(auto("poyo", "1080p")).toBe("C");
	// ToAPIs' kling-4.0 page states no frame for auto, and 1080p has no shape bound, so it is D.
	expect(auto("toapis", "1080p")).toBe("D");
	expect(auto("toapis", "4k")).toBe("D");
	expect(auto("toapis", "720p")).toBe("C");
});

test("Poyo.ai's Midjourney actions stay pending; Describe returns text", () => {
	const options = result.items.filter(
		(item) => item.provider === "poyo" && item.model.startsWith("midjourney") && item.option,
	);
	expect(options).toHaveLength(98);
	expect(options.every((item) => item.state === "pending")).toBe(true);
	const keys = result.items.filter(
		(item) =>
			item.provider === "poyo" && item.model.startsWith("midjourney") && item.option === undefined,
	);
	expect(keys).toHaveLength(15);
	expect(new Set(keys.map((key) => key.model)).size).toBe(11);
	expect(keys.filter((key) => key.model === "midjourney-video")).toHaveLength(4);
	for (const key of keys) {
		expect(key.model).not.toBe("midjourney-describe");
		expect(key.slice).toBe("P3 · Midjourney actions");
		expect(key.state).toBe("pending");
	}
});

test("Omni 1.1's seventh image reference is disputed, not offered or dropped", () => {
	expect(
		result.items.find(
			(item) =>
				item.model === "gemini-omni-1.1-flash" &&
				item.operation === "reference-to-video" &&
				item.option === "reference_image_urls" &&
				item.values === "7",
		),
	).toMatchObject({
		state: "unknown",
		question: 8,
		evidence: 'catalog: "maxItems": 7; REST: "maxItems": 6',
	});
});

test("Poyo.ai Midjourney counts input choices only on modes that accept them", () => {
	const choices = (model: string, operation: string) =>
		result.items
			.filter(
				(item) =>
					item.provider === "poyo" &&
					item.model === model &&
					item.operation === operation &&
					item.option,
			)
			.map((item) => item.option);
	const inputs = ["image_urls", "iw", "dref", "task_id", "index", "end_image_url"];
	for (const [model, operation, wires] of [
		["midjourney", "text-prompt", ["dref"]],
		["midjourney", "image-prompt", ["image_urls", "iw", "dref"]],
		["midjourney-video", "parent-image-to-video", ["task_id", "index"]],
		[
			"midjourney-video",
			"parent-image-and-end-frame-to-video",
			["task_id", "index", "end_image_url"],
		],
		["midjourney-video", "standalone-first-frame-to-video", ["image_urls"]],
		[
			"midjourney-video",
			"standalone-first-and-last-frame-to-video",
			["image_urls", "end_image_url"],
		],
	] as const) {
		const fields = choices(model, operation);
		expect(inputs.filter((field) => fields.includes(field))).toEqual([...wires]);
	}
});

test("G6 qualifies only the two Recraft color fields on Standard", () => {
	for (const model of ["recraft-v4.1", "recraft-v4.1-pro", "recraft-v4.1-flash"]) {
		const options = result.items.filter(
			(i) => i.provider === "poyo" && i.model === model && i.option,
		);
		expect(options).toHaveLength(4);
		for (const item of options)
			expect(item.state).toBe(
				model === "recraft-v4.1" && ["colors", "background_color"].includes(item.option ?? "")
					? "verified"
					: "contract-covered",
			);
	}
	for (const model of ["recraft-v4.1-vector", "recraft-v4.1-pro-vector"])
		expect(
			result.items
				.filter(
					(i) =>
						i.provider === "poyo" &&
						i.model === model &&
						["colors", "background_color"].includes(i.option ?? ""),
				)
				.map((i) => i.state),
		).toEqual(["pending", "pending"]);
});

test("Hailuo loses each missing or narrowed switch independently of the 512P hold", () => {
	const wires = [
		"metadata.prompt_optimizer",
		"metadata.fast_pretreatment",
		"metadata.aigc_watermark",
	];
	const models = ["MiniMax-Hailuo-02", "MiniMax-Hailuo-2.3"];
	for (const values of [undefined, [true], [false]]) {
		const reduce = (entries: typeof verifiedOptions) =>
			entries.map((entry) => {
				if (!models.includes(entry.key.model)) return entry;
				const offered = { ...entry.offered };
				for (const wire of wires) {
					if (values) offered[wire] = { values };
					else delete offered[wire];
				}
				return { ...entry, offered };
			});
		const reduced = coverage({
			rows,
			offered: reduce(verifiedOptions),
			contract: reduce(contractOptions(rows)),
		});
		for (const model of models) {
			const operations = model === "MiniMax-Hailuo-02" ? 3 : 2;
			for (const option of wires)
				expect(
					reduced.items.filter(
						(item) => item.model === model && item.option === option && item.state === "pending",
					),
				).toHaveLength(operations);
			expect(
				reduced.tag.filter(({ kind, key }) => kind === "C" && key?.model === model),
			).toHaveLength(operations);
		}
	}
});

test("Seedance web search inherits Hailuo's nested object coverage on all five text keys", () => {
	const models = [
		"seedance-2",
		"seedance-2-fast",
		"seedance-2-mini",
		"seedance-2-5-flash",
		"seedance-2-5",
	];
	const tools = result.items.filter(
		(item) => item.provider === "toapis" && item.option === "tools",
	);
	expect(tools).toHaveLength(5);
	expect(optionClass({ field: "tools", kind: "enum", domain: {} })).toBe("nested object");
	expect(
		derivedVerifiedOperations.find((entry) => entry.profile === "toapis-hailuo-text"),
	).toMatchObject({
		key: { model: "MiniMax-Hailuo-02" },
		classes: expect.arrayContaining(["nested object"]),
	});
	for (const model of models) {
		expect(tools.filter((item) => item.model === model)).toMatchObject([
			{ operation: "text-to-video", state: "contract-covered" },
		]);
		expect(
			result.tag
				.filter(
					({ key }) =>
						key?.provider === "toapis" && key.model === model && key.operation === "text-to-video",
				)
				.map(({ kind }) => kind)
				.sort(),
		).toEqual(model === "seedance-2-5" || model === "seedance-2-mini" ? ["C", "D"] : ["D"]);
	}
});

test("Hailuo opens four public links and keeps Fast and all files held", () => {
	const slots = toapisFrameAdmissions(result.items).filter((slot) =>
		slot.model.startsWith("MiniMax-Hailuo"),
	);
	expect(slots).toHaveLength(5);
	for (const slot of slots)
		expect(slot).toMatchObject({
			links: slot.model === "MiniMax-Hailuo-2.3-Fast" ? "pending" : "Queue",
			files: "Held",
		});
});

test("H3 Max loses C only with the full prompt expansion domain on each operation", () => {
	const model = "MiniMax-H3-Max";
	const wire = "metadata.extra.prompt_expansion_mode";
	const modes = ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"];
	const options = (items: typeof result.items) =>
		items.filter((item) => item.model === model && item.option === wire);
	expect(
		options(result.items)
			.map(({ operation }) => operation)
			.sort(),
	).toEqual([...modes].sort());
	for (const item of options(result.items))
		expect(item).toMatchObject({
			state: "contract-covered",
			values: '"disabled", "balanced", "quality"',
		});
	const tags = (projection: typeof result, operation: string) =>
		projection.tag
			.filter(({ key }) => key?.model === model && key.operation === operation)
			.map(({ kind }) => kind)
			.sort();
	for (const operation of modes) expect(tags(result, operation)).toEqual(["D"]);
	for (const values of [undefined, ["disabled", "balanced"]]) {
		const contract = contractOptions(rows).map((entry) => {
			if (entry.key.model !== model || !modes.includes(entry.key.operation)) return entry;
			const offered = { ...entry.offered };
			if (values) offered[wire] = { values };
			else delete offered[wire];
			return { ...entry, offered };
		});
		const reduced = coverage({ rows, contract });
		for (const operation of modes) {
			expect(options(reduced.items).find((item) => item.operation === operation)?.state).toBe(
				"pending",
			);
			expect(tags(reduced, operation)).toEqual(["C", "D"]);
		}
	}
});

test("each Vidu operation keeps its residual holds and loses credit for missing or narrowed controls", () => {
	const models = ["viduq3-pro", "viduq3-turbo"];
	const settings = (items: typeof result.items) =>
		items.filter((item) => models.includes(item.model) && item.option?.startsWith("metadata."));
	const wires = ["metadata.movement_amplitude", "metadata.audio_type"];
	const metadata = settings(result.items);
	expect(metadata).toHaveLength(36);
	for (const model of models)
		for (const operation of ["text-to-video", ...frameOperations]) {
			const options = metadata.filter(
				(item) => item.model === model && item.operation === operation,
			);
			expect(options.filter((item) => item.state === "pending").map((item) => item.option)).toEqual(
				["metadata.auto_subjects", "metadata.bgm", "metadata.voice_id", "metadata.off_peak"],
			);
			for (const wire of wires)
				expect(options.find((item) => item.option === wire)?.state).toBe(
					model === "viduq3-pro" ? "verified" : "contract-covered",
				);
			expect(
				result.tag.filter(
					(item) =>
						item.kind === "C" && item.key?.model === model && item.key.operation === operation,
				),
			).toHaveLength(1);
		}
	for (const wire of wires) {
		for (const missing of [true, false]) {
			const narrow = (entries: ReturnType<typeof contractOptions>) =>
				entries.map((entry) => {
					if (!models.includes(entry.key.model)) return entry;
					const offered = { ...entry.offered };
					if (missing) delete offered[wire];
					else offered[wire] = { values: [wire === "metadata.audio_type" ? "all" : "auto"] };
					return { ...entry, offered };
				});
			const reduced = coverage({
				rows,
				contract: narrow(contractOptions(rows)),
				offered: narrow(optionsOf(rows)),
			});
			expect(
				settings(reduced.items).filter((item) => item.option === wire && item.state === "pending"),
			).toHaveLength(6);
		}
	}
});
