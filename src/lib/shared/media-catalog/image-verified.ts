// Family representatives verified on the derived path (catalog engine spec, "Families and
// admission"): each passed the seven D2 fixtures and a built-app journey for the classes it
// qualifies. Unlike released operations, they keep no hand-written descriptor; their composer
// and request come from their queue row.
import { klingSetKey } from "../gallery/kling-image-set";
import { localGifClass } from "../image-studio/bria-gif";
import { briaWebpKey, localWebpClass, qwenWebpKey } from "../image-studio/local-webp";
import { qwenNegativePromptKey } from "../image-studio/qwen-negative-prompt";
import type { FilteringEvidence } from "./filtering";
import type { QueueKey } from "./queue-row";

export type DerivedVerifiedOperation = {
	readonly key: QueueKey;
	/** The option classes this representative is verified for, as its Review names them. */
	readonly classes: readonly string[];
	/** Other offered options keep their existing contract coverage. */
	readonly classOptionsOnly?: true;
	readonly profile: string;
	readonly evidence: FilteringEvidence;
};

export const multipleOutputsClass = "more than one output";

// Image Review reads the image representatives in the browser. Video Review runs on the server.
export const imageVerifiedOperations: readonly DerivedVerifiedOperation[] = [
	{
		key: briaWebpKey,
		classes: [localWebpClass, localGifClass],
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
		key: qwenNegativePromptKey,
		classes: ["free text"],
		classOptionsOnly: true,
		profile: "toapis-qwen-image-negative-prompt",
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
