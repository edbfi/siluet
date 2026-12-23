import { klingReferenceKey, klingReferences } from "../video-studio/kling-references";
import { kling30Pair } from "../video-studio/kling30-pair";
import type { FilteringEvidence } from "./filtering";
import { frameOperations } from "./frame-roles";
import { hailuo02Key } from "./hailuo";
import { isToapisHappyWanReference } from "./happywan-reference";
import { imageRepresentatives } from "./image-verified";
import type { QueueKey } from "./queue-row";
import { manyReferencesClass } from "./review-evidence";
import { miniTextKey } from "./toapis-mini";
import {
	ext25TextKey,
	extTextKey,
	geminiOmni11TextKey,
	geminiOmniTextKey,
	grokReferences,
	grokTextKey,
	h3TextKey,
	happyHorseFrame,
	happyHorseReferences,
	happyhorseTextKey,
	klingFlashFrame,
	klingV3TextKey,
	miniImageAudioKey,
	wan26Frame,
	wan26TextKey,
	wanTextKey,
} from "./toapis-video-rows";

/** The class of a Kling 3.0 Standard pair's subjects. No other key sends their shape. */
export const namedSubjectsClass = "named subjects";

export type DerivedVerifiedOperation = {
	readonly key: QueueKey;
	readonly classes: readonly string[];
	/** Other offered options keep their existing contract coverage. */
	readonly classOptionsOnly?: true;
	readonly profile: string;
	readonly evidence: FilteringEvidence;
};

const imageVerification = {
	bria: {
		profile: "bria-local-webp",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	qwenWebp: {
		profile: "qwen-local-webp",
		evidence: { d4: "open-absent" },
	},
	recraft: {
		classOptionsOnly: true,
		profile: "poyo-recraft-colors",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	qwenNegativePrompt: {
		classOptionsOnly: true,
		profile: "toapis-qwen-image-negative-prompt",
		evidence: { d4: "open-absent" },
	},
	geminiSampling: {
		classOptionsOnly: true,
		profile: "toapis-gemini-image-sampling",
		evidence: { d4: "open-absent" },
	},
	seedreamOptimization: {
		classOptionsOnly: true,
		profile: "toapis-seedream-prompt-optimization",
		evidence: { d4: "declared" },
	},
	layers: {
		profile: "poyo-seedream-positioned-layers",
		evidence: { d4: "declared" },
	},
	klingElements: {
		classOptionsOnly: true,
		profile: "poyo-kling-image-elements",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	klingSet: {
		profile: "poyo-kling-ordered-image-set",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	toapisH3Text: {
		profile: "toapis-minimax-h3-image-generate",
		evidence: { d4: "open-absent" },
	},
	toapisH3Edit: {
		profile: "toapis-minimax-h3-image-edit",
		evidence: { d4: "open-absent" },
	},
	poyoQwen: {
		profile: "qwen-image-2.1-generate",
		evidence: { d4: "declared" },
	},
	poyoMai: {
		profile: "mai-image-2.7-generate",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	poyoH3Edit: {
		profile: "minimax-h3-image-edit",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	ideogramEdit: {
		profile: "ideogram-v4.6-edit-references",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	ideogramLocalized: {
		profile: "ideogram-v4.6-edit-localized",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
} satisfies Record<
	keyof typeof imageRepresentatives,
	Omit<DerivedVerifiedOperation, "key" | "classes">
>;

export const imageVerifiedOperations: readonly DerivedVerifiedOperation[] = (
	Object.keys(imageVerification) as (keyof typeof imageVerification)[]
).map((name) => ({ ...imageRepresentatives[name], ...imageVerification[name] }));

export const videoVerifiedOperations: readonly DerivedVerifiedOperation[] = [
	{
		key: {
			provider: "poyo",
			model: "happywan",
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		},
		classes: ["enum", "integer", "boolean"],
		profile: "poyo-happywan",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		key: {
			provider: "poyo",
			model: "happywan",
			route: "POST /api/generate/submit",
			operation: "reference-to-video",
		},
		classes: [manyReferencesClass, "reference audio"],
		classOptionsOnly: true,
		profile: "poyo-happywan-references",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		// Optional seed and watermark on standard Mini text-to-video (G11a).
		key: miniTextKey,
		classes: ["integer", "boolean"],
		profile: "toapis-mini-text-scalars",
		evidence: { d4: "declared" },
	},
	{
		// The Ext wire on text-to-video (G11a admission review): seconds, a ratio in size and a fixed
		// 720p, sending disable_nsfw false under ToAPIs' open-absent disclosure.
		key: extTextKey,
		classes: ["enum", "integer"],
		profile: "toapis-ext-text",
		evidence: { d4: "open-absent" },
	},
	{
		key: { ...ext25TextKey, operation: "image-reference-to-video" },
		classes: ["image references", "enum", "integer"],
		profile: "toapis-ext-image-references",
		evidence: { d4: "open-absent" },
	},
	{
		key: wan26Frame.key,
		classes: [
			"frames",
			"enum",
			"integer",
			"boolean",
			"optional seed",
			"free text",
			"reference audio",
		],
		profile: "toapis-wan26-frame",
		evidence: { d4: "open-absent" },
	},
	{
		key: wan26TextKey,
		classes: ["enum", "integer", "boolean", "optional seed", "reference audio"],
		profile: "toapis-wan26-text",
		evidence: { d4: "open-absent" },
	},
	{
		// The `ratio` wire on text-to-video with uncorrelated recovery (G11a Wan 3.0 amendment): one
		// POST without a business ID, reads by the acknowledged task ID, either submit object, and a
		// container settled by its own paid check.
		key: wanTextKey,
		classes: ["enum", "integer", "boolean", "optional seed"],
		profile: "toapis-wan-text",
		evidence: { d4: "declared" },
	},
	{
		// Paired frames exercise the seven D2 cases for both Flash frame operations.
		key: {
			provider: "toapis",
			model: "seedance-2-5-flash",
			route: "POST /v1/videos/generations",
			operation: "first-and-last-frame-to-video",
		},
		classes: ["frames", "enum", "integer", "boolean", "optional seed"],
		profile: "toapis-flash-frames",
		evidence: { d4: "declared" },
	},
	{
		// Standard paired frames represent both public frame modes on Standard and Fast.
		key: {
			provider: "toapis",
			model: "seedance-2",
			route: "POST /v1/videos/generations",
			operation: "first-and-last-frame-to-video",
		},
		classes: ["frames", "enum", "integer", "boolean", "optional seed"],
		profile: "toapis-seedance-2-frames",
		evidence: { d4: "declared" },
	},
	{
		key: {
			provider: "toapis",
			model: "seedance-2",
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
		classes: ["enum", "integer", "boolean", "optional seed"],
		profile: "toapis-seedance-2-text",
		evidence: { d4: "declared" },
	},
	// MAGI-2 text and paired frame requests qualify the closed-absent API and flat media fields.
	...(["text-to-video", "first-and-last-frame-to-video"] as const).map(
		(operation) =>
			({
				key: {
					provider: "toapis",
					model: "magi-2",
					route: "POST /v1/videos/generations",
					operation,
				},
				classes: [
					"enum",
					"integer",
					"boolean",
					"optional seed",
					...(operation === "text-to-video" ? [] : ["frames"]),
				],
				profile: "toapis-magi",
				evidence: { d4: "closed-absent", closedBy: "api" },
			}) as const,
	),
	// HappyWan Standard exercises each text and public-link path with task-ID-only recovery.
	...(["text-to-video", ...frameOperations, "multimodal-reference-to-video"] as const).map(
		(operation) =>
			({
				key: {
					provider: "toapis",
					model: "happywan",
					route: "POST /v1/videos/generations",
					operation,
				},
				classes: [
					"enum",
					"integer",
					"boolean",
					...(operation === "multimodal-reference-to-video"
						? ["image references", "reference audio", manyReferencesClass]
						: operation === "text-to-video"
							? []
							: ["frames"]),
				],
				profile: "toapis-happywan",
				evidence: { d4: "declared" },
			}) as const,
	),
	...frameOperations.map(
		(operation) =>
			({
				key: { ...h3TextKey, operation },
				classes: ["frames", "enum", "integer", "boolean", "optional seed"],
				profile: "toapis-h3-frames",
				evidence: { d4: "declared" },
			}) as const,
	),
	// G11b Standard exercises both role counts with uncorrelated recovery and verified Save.
	...frameOperations.map(
		(operation) =>
			({
				key: { ...wanTextKey, operation },
				classes: ["frames", "enum", "integer", "boolean", "optional seed", "free text"],
				profile: "toapis-wan-frames",
				evidence: { d4: "declared" },
			}) as const,
	),
	{
		// `video_generation_mode` on the `aspect_ratio` wire with uncorrelated recovery and a
		// `generation.task` acknowledgement (rule 3): a container settled by its own paid check.
		key: grokTextKey,
		classes: ["enum", "integer"],
		profile: "toapis-grok-text",
		evidence: { d4: "declared" },
	},
	{
		key: { ...grokTextKey, operation: "first-and-last-frame-to-video" },
		classes: ["frames", "enum", "integer"],
		profile: "toapis-grok-frames",
		evidence: { d4: "declared" },
	},
	{
		key: grokReferences.key,
		classes: ["image references", "enum", "integer"],
		profile: "toapis-grok-image-references",
		evidence: { d4: "declared" },
	},
	{
		key: hailuo02Key,
		classes: ["enum", "integer", "boolean", "nested object"],
		profile: "toapis-hailuo-text",
		evidence: { d4: "open-absent" },
	},
	{
		key: { ...hailuo02Key, operation: "first-and-last-frame-to-video" },
		classes: ["frames", "enum", "integer", "boolean", "nested object"],
		profile: "toapis-hailuo-frames",
		evidence: { d4: "open-absent" },
	},
	{
		// `action` on the `aspect_ratio` wire with uncorrelated recovery and a `video`
		// acknowledgement carrying a matching `task_id` (rule 3), open-absent D4.
		key: happyhorseTextKey,
		classes: ["enum", "integer", "boolean", "optional seed"],
		profile: "toapis-happyhorse-text",
		evidence: { d4: "open-absent" },
	},
	{
		key: geminiOmniTextKey,
		classes: ["number"],
		classOptionsOnly: true,
		profile: "toapis-gemini-video-sampling",
		evidence: { d4: "open-absent" },
	},
	{
		key: { ...geminiOmni11TextKey, operation: "first-frame-to-video" },
		classes: ["frames", "enum", "integer", "number"],
		profile: "toapis-gemini-omni-frame",
		evidence: { d4: "open-absent" },
	},
	{
		key: happyHorseFrame.key,
		classes: ["frames", "enum", "integer", "boolean", "optional seed"],
		profile: "toapis-happyhorse-frame",
		evidence: { d4: "open-absent" },
	},
	{
		key: happyHorseReferences.key,
		classes: ["image references", "enum", "integer", "boolean", "optional seed"],
		profile: "toapis-happyhorse-image-references",
		evidence: { d4: "open-absent" },
	},
	{
		key: {
			provider: "toapis",
			model: "viduq3-pro",
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
		classes: ["enum"],
		classOptionsOnly: true,
		profile: "toapis-vidu-text",
		evidence: { d4: "open-absent" },
	},
	...frameOperations.map(
		(operation) =>
			({
				key: {
					provider: "toapis",
					model: "viduq3-pro",
					route: "POST /v1/videos/generations",
					operation,
				},
				classes: ["frames", "enum", "integer", "boolean", "optional seed"],
				profile: "toapis-vidu-frames",
				evidence: { d4: "open-absent" },
			}) as const,
	),
	...frameOperations.map(
		(operation) =>
			({
				key: { ...klingV3TextKey, operation },
				classes: ["frames", "enum", "integer", "boolean", "number", "free text"],
				profile: "toapis-kling-frames",
				evidence: { d4: "open-absent" },
			}) as const,
	),
	{
		key: {
			provider: "toapis",
			model: "kling-v3-omni",
			route: "POST /v1/videos/generations",
			operation: "first-and-last-frame-to-video",
		},
		classes: ["frames", "enum", "integer", "boolean", "free text"],
		profile: "toapis-kling-omni-frames",
		evidence: { d4: "open-absent" },
	},
	{
		key: klingFlashFrame.key,
		classes: ["frames", "integer", "boolean"],
		profile: "toapis-kling-flash-frame",
		evidence: { d4: "open-absent" },
	},
	{
		// Kling's `mode` on the `aspect_ratio` wire with business-ID recovery and the legacy Kling
		// acknowledgement its paid check settled (rule 6): `video` with an empty status, open-absent D4.
		key: klingV3TextKey,
		classes: ["enum", "integer", "boolean", "number", "free text"],
		profile: "toapis-kling-text",
		evidence: { d4: "open-absent" },
	},
	{
		// Ordered image and audio links (G11c). HappyWan Standard qualifies totals above ten.
		key: miniImageAudioKey,
		classes: ["reference audio"],
		profile: "toapis-mini-image-audio-reference",
		evidence: { d4: "declared" },
	},
	{
		key: {
			provider: "toapis",
			model: "seedance-2-mini",
			route: "POST /v1/videos/generations",
			operation: "video-reference-to-video",
		},
		classes: ["reference video"],
		profile: "toapis-mini-video-reference",
		evidence: { d4: "declared" },
	},
	{
		key: {
			provider: "toapis",
			model: "seedance-2-mini",
			route: "POST /v1/videos/generations",
			operation: "image-reference-to-video",
		},
		classes: ["image references"],
		profile: "toapis-mini-image-references",
		evidence: { d4: "declared" },
	},
	{
		// Booleans (`audio`) and optional integer `seed` on Poyo.ai text-to-video (G7).
		key: {
			provider: "poyo",
			model: "wan3.0-text-to-video",
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		},
		classes: ["boolean", "optional seed"],
		profile: "wan3.0-text-to-video-generate",
		evidence: { d4: "declared" },
	},
	{
		key: klingReferenceKey,
		classes: ["frames beside references", "elements"],
		classOptionsOnly: true,
		profile: "kling-4.0-reference-images",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		// Only named subjects are verified. A pair without them keeps its contract coverage.
		key: kling30Pair,
		classes: [namedSubjectsClass],
		classOptionsOnly: true,
		profile: "kling-3.0-pair-subjects",
		evidence: { d4: "open-absent" },
	},
	{
		// Only G8e's one-clip choice is verified. G8b image drafts retain their contract coverage.
		key: {
			provider: "poyo",
			model: "wan3.0-reference-to-video",
			route: "POST /api/generate/submit",
			operation: "reference-to-video",
		},
		classes: ["reference video"],
		profile: "wan3.0-video-guidance",
		classOptionsOnly: true,
		evidence: { d4: "declared" },
	},
	{
		// Free text (`negative_prompt`) on Poyo.ai text-to-video, under the 4,000-byte envelope where
		// the page is silent (G7). Open-absent: it sends the D4 field as false with its disclosure.
		key: {
			provider: "poyo",
			model: "wan2.5-text-to-video",
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		},
		classes: ["free text"],
		profile: "wan2.5-text-to-video-generate",
		evidence: { d4: "open-absent" },
	},
	{
		// 1–9 ordered public URLs in `reference_image_urls` on Poyo.ai video (G8b); local files are G8d's.
		key: {
			provider: "poyo",
			model: "h3-max",
			route: "POST /api/generate/submit",
			operation: "reference-to-video",
		},
		classes: ["image references", "local reference images"],
		profile: "h3-max-references",
		evidence: { d4: "declared" },
	},
	// H3 Max's starting and ending frames (G8, G8c); its text remains a released operation.
	// Keep these rows as literals so the client bundler can drop the unused video list.
	{
		key: {
			provider: "poyo",
			model: "h3-max",
			route: "POST /api/generate/submit",
			operation: "first-frame-to-video",
		},
		classes: ["frames", "local frames"],
		profile: "h3-max-animate",
		evidence: { d4: "declared" },
	},
	{
		key: {
			provider: "poyo",
			model: "h3-max",
			route: "POST /api/generate/submit",
			operation: "first-and-last-frame-to-video",
		},
		classes: ["frames", "local frames"],
		profile: "h3-max-interpolate",
		evidence: { d4: "declared" },
	},
];

/** HappyWan Standard qualifies more than ten ToAPIs video references for G11c. */
export function toapisManyVideoReferencesQualified() {
	const representative = videoVerifiedOperations.find(
		({ key }) => key.model === "happywan" && isToapisHappyWanReference(key),
	);
	return representative?.classes.includes(manyReferencesClass) === true;
}

/** The mixed reference fixture must qualify both additions on this exact operation. */
export function missingKlingReferenceClass(classes?: readonly string[]) {
	const entry = videoVerifiedOperations.find(({ key }) => klingReferences(key));
	return ["frames beside references", "elements"].find(
		(name) => !entry?.classes.includes(name) || (classes && !classes.includes(name)),
	);
}

export const derivedVerifiedOperations: readonly DerivedVerifiedOperation[] =
	/* @__PURE__ */ imageVerifiedOperations.concat(videoVerifiedOperations);
