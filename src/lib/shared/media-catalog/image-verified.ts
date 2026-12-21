// Family representatives verified on the derived path (catalog engine spec, "Families and
// admission"): each passed the seven D2 fixtures and a built-app journey for the classes it
// qualifies. Unlike released operations, they keep no hand-written descriptor; their composer
// and request come from their queue row.

import { klingSetKey } from "../gallery/kling-image-set";
import { poyoLayerKey } from "../gallery/positioned-layers";
import { localGifClass } from "../image-studio/bria-gif";
import { briaWebpKey, localWebpClass, qwenWebpKey } from "../image-studio/local-webp";
import { qwenNegativePromptKey } from "../image-studio/qwen-negative-prompt";
import type { QueueKey } from "./queue-row";
import { maskClass } from "./review-evidence";

type ImageReviewRepresentative = {
	readonly key: QueueKey;
	readonly classes: readonly string[];
	readonly recordingFixture?: true;
};

export const multipleOutputsClass = "more than one output";

// The server renders these classes for offline Review. The deriver keeps the evidence.
export const imageRepresentatives = {
	recraft: {
		key: {
			provider: "poyo",
			model: "recraft-v4.1",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		classes: ["anyOf", "nested object"],
		recordingFixture: true,
	},
	bria: {
		key: briaWebpKey,
		classes: [localWebpClass, localGifClass],
	},
	qwenWebp: {
		key: qwenWebpKey,
		classes: [localWebpClass],
		recordingFixture: true,
	},
	qwenNegativePrompt: {
		key: qwenNegativePromptKey,
		classes: ["free text"],
		recordingFixture: true,
	},
	geminiSampling: {
		key: {
			provider: "toapis",
			model: "gemini-3.1-flash-image-official",
			route: "POST /v1/images/generations",
			operation: "text-to-image",
		},
		classes: ["nested object", "number"],
		recordingFixture: true,
	},
	seedreamOptimization: {
		key: {
			provider: "toapis",
			model: "doubao-seedream-5-0",
			route: "POST /v1/images/generations",
			operation: "text-to-image",
		},
		classes: ["nested object"],
		recordingFixture: true,
	},
	layers: {
		key: poyoLayerKey,
		classes: ["positioned layers"],
		recordingFixture: true,
	},
	klingElements: {
		key: {
			provider: "poyo",
			model: "kling-4.0-image",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		classes: ["elements"],
		recordingFixture: true,
	},
	klingSet: {
		key: klingSetKey,
		classes: [multipleOutputsClass],
	},
	toapisH3Text: {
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
	},
	toapisH3Edit: {
		key: {
			provider: "toapis",
			model: "minimax-h3-image",
			route: "POST /v1/images/generations",
			operation: "reference-image-edit",
		},
		classes: ["more than 10 references"],
	},
	poyoQwen: {
		// Booleans (`prompt_extend`) and integers (`seed`) on Poyo.ai images (G4).
		key: {
			provider: "poyo",
			model: "qwen-image-2.1",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		classes: ["boolean", "integer"],
	},
	poyoMai: {
		// Custom WIDTHxHEIGHT sizes on Poyo.ai images (G6): "used exactly as given", within Gallery's
		// limit, after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "mai-image-2.7",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		classes: ["custom size"],
	},
	poyoH3Edit: {
		// 11–16 ordered references, at most 10 of them local files, on Poyo.ai image edits (G6b),
		// after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "minimax-h3-image",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		classes: ["more than 10 references"],
	},
	ideogramEdit: {
		// A second-role reference input (`reference_image_urls`, 0–4 URLs or local files) beside one
		// source image on Poyo.ai image edits (G6b), after the closed-absent acknowledgement.
		key: {
			provider: "poyo",
			model: "ideogram-v4.6-edit",
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		},
		classes: ["second-role reference"],
	},
	ideogramLocalized: {
		key: {
			provider: "poyo",
			model: "ideogram-v4.6-edit",
			route: "POST /api/generate/submit",
			operation: "localized-mask-image-edit",
		},
		classes: [maskClass],
		recordingFixture: true,
	},
} as const satisfies Record<string, ImageReviewRepresentative>;

export const imageReviewRepresentatives: readonly ImageReviewRepresentative[] =
	/* @__PURE__ */ Object.values(imageRepresentatives);
