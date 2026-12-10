// Family representatives verified on the derived path (catalog engine spec, "Families and
// admission"): each passed the seven D2 fixtures and a built-app journey for the classes it
// qualifies. Unlike released operations, they keep no hand-written descriptor; their composer
// and request come from their queue row.
import { klingSetKey } from "../gallery/kling-image-set";
import { briaGifQualified, localGifClass } from "../image-studio/bria-gif";
import { briaWebpKey, localWebpClass, qwenWebpKey } from "../image-studio/local-webp";
import type { FilteringEvidence } from "./filtering";
import type { QueueKey } from "./queue-row";

import {
	extTextKey,
	grokTextKey,
	happyhorseTextKey,
	klingV3TextKey,
	miniImageAudioKey,
	miniTextKey,
	wan26TextKey,
	wanTextKey,
} from "./toapis-video-rows";

export type DerivedVerifiedOperation = {
	readonly key: QueueKey;
	/** The option classes this representative is verified for, as its Review names them. */
	readonly classes: readonly string[];
	readonly profile: string;
	readonly evidence: FilteringEvidence;
};

export const multipleOutputsClass = "more than one output";

// Image Review reads the image representatives in the browser. Video Review runs on the server.
export const imageVerifiedOperations: readonly DerivedVerifiedOperation[] = [
	{
		key: briaWebpKey,
		classes: [localWebpClass, ...(briaGifQualified ? [localGifClass] : [])],
		profile: "bria-local-webp",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		key: qwenWebpKey,
		classes: [localWebpClass],
		profile: "qwen-local-webp",
		evidence: { d4: "open-absent" },
	},
	{
		key: klingSetKey,
		classes: [multipleOutputsClass],
		profile: "poyo-kling-ordered-image-set",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		// More than one output on ToAPIs images (multi-output image sets spec, T2): Images 1–10,
		// each image saved at its `image_index` with `failed_images` recorded by position.
		key: {
			provider: "toapis",
			model: "minimax-h3-image",
			route: "POST /v1/images/generations",
			operation: "text-to-image",
		},
		classes: [
			"enum",
			"boolean",
			"integer",
			"custom size",
			"typed custom ratio",
			multipleOutputsClass,
		],
		profile: "toapis-minimax-h3-image-generate",
		evidence: { d4: "open-absent" },
	},
	{
		key: {
			provider: "toapis",
			model: "minimax-h3-image",
			route: "POST /v1/images/generations",
			operation: "reference-image-edit",
		},
		classes: ["more than 10 references"],
		profile: "toapis-minimax-h3-image-edit",
		evidence: { d4: "open-absent" },
	},
	{
		// Booleans (`prompt_extend`) and integers (`seed`) on Poyo.ai images (G4).
		key: {
			provider: "poyo",
			model: "qwen-image-2.1",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		classes: ["boolean", "integer"],
		profile: "qwen-image-2.1-generate",
		evidence: { d4: "declared" },
	},
	{
		// Custom WIDTHxHEIGHT sizes on Poyo.ai images (G6): "used exactly as given", within Gallery's
		// limit, after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "mai-image-2.7",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		classes: ["custom size"],
		profile: "mai-image-2.7-generate",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		// 11–16 ordered references, at most 10 of them local files, on Poyo.ai image edits (G6b),
		// after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "minimax-h3-image",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		classes: ["more than 10 references"],
		profile: "minimax-h3-image-edit",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
	{
		// A second-role reference input (`reference_image_urls`, 0–4 URLs or local files) beside one
		// source image on Poyo.ai image edits (G6b), after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "ideogram-v4.6-edit",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		classes: ["second-role reference"],
		profile: "ideogram-v4.6-edit-references",
		evidence: { d4: "closed-absent", closedBy: "both" },
	},
];

export const videoVerifiedOperations: readonly DerivedVerifiedOperation[] = [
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
		key: wan26TextKey,
		classes: ["enum", "integer", "boolean", "optional seed"],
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
		// `video_generation_mode` on the `aspect_ratio` wire with uncorrelated recovery and a
		// `generation.task` acknowledgement (rule 3): a container settled by its own paid check.
		key: grokTextKey,
		classes: ["enum", "integer"],
		profile: "toapis-grok-text",
		evidence: { d4: "declared" },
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
		// Kling's `mode` on the `aspect_ratio` wire with business-ID recovery and the legacy Kling
		// acknowledgement its paid check settled (rule 6): `video` with an empty status, open-absent D4.
		key: klingV3TextKey,
		classes: ["enum", "integer", "boolean"],
		profile: "toapis-kling-text",
		evidence: { d4: "open-absent" },
	},
	{
		// One public reference image beside one public audio reference (G11c).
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

export const derivedVerifiedOperations: readonly DerivedVerifiedOperation[] =
	/* @__PURE__ */ imageVerifiedOperations.concat(videoVerifiedOperations);
