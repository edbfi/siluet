import { pricingFaq } from "../../../../media-catalog/providers/poyo/image-guides.ts";
import { type PriceForm, price } from "./billing.ts";
import { gptImageForms } from "./gpt-image.ts";
import { tieredImageForms } from "./image-tiers.ts";

const grokImageRule = {
	credits: null,
	formula:
		"number_of_images * price_table[resolution][quality] + reference_image_count * input_image_credits",
	input_credits: null,
	input_image_credits: price,
	output_credits: null,
	type: "parameterized",
	unit: "image",
} as const;
const grokImagePrices = {
	field: "price_table",
	steps: [
		{ wire: "resolution", keys: ["1K", "2K"] },
		{ wire: "quality", keys: ["low", "medium"] },
	],
} as const;

const klingImageRule = {
	credits: null,
	formula:
		"n * resolution_credits[resolution] + reference_credits * (len(image_urls) + len(kling_elements))",
	input_credits: null,
	output_credits: null,
	parameters: {
		image_urls: "Optional 1-10 reference images. Each adds reference_credits once per task.",
		kling_elements:
			"Optional up to 7 elements with image_urls. Each element adds reference_credits once per task.",
		n: "Output count. 1-9 when enable_sequential is false (defaults to 1); 2-10 when true (defaults to 4).",
		resolution: "2K, 4K or 8K; defaults to 2K.",
	},
	reference_credits: price,
	type: "parameterized",
	unit: "image",
} as const;
const klingImagePrices = {
	field: "resolution_credits",
	steps: [{ wire: "resolution", keys: ["2K", "4K", "8K"] }],
} as const;

// One image per request. Both pages confirm the same price with 1–10 references (2026-12-18).
// https://poyo.ai/models/flux-3-1-image FAQ 05 and https://poyo.ai/models/muse-image-2 FAQ 03.
const fluxImageRule = {
	credits: null,
	input_credits: null,
	output_credits: null,
	type: "tiered",
	unit: "image",
} as const;
const fluxImagePrices = {
	field: "resolution_credits",
	steps: [{ wire: "resolution", keys: ["1K", "2K", "4K"] }],
} as const;
const singleImageForms: readonly PriceForm[] = [
	{
		model: "flux-3.1-image",
		pricingFaqs: [pricingFaq.flux],
		kind: "per-image-by-resolution",
		rule: {
			...fluxImageRule,
			formula:
				"resolution_credits[resolution]; defaults to 1K (4.8 credits); text-to-image and image editing share the same price",
		},
		prices: { ...fluxImagePrices, expected: { "1K": 4.8, "2K": 9.6, "4K": 44.8 } },
	},
	{
		model: "flux-3.1-image-fast",
		pricingFaqs: [pricingFaq.flux],
		kind: "per-image-by-resolution",
		rule: {
			...fluxImageRule,
			formula:
				"resolution_credits[resolution]; defaults to 1K (2.4 credits); text-to-image and image editing share the same price",
		},
		prices: { ...fluxImagePrices, expected: { "1K": 2.4, "2K": 6.4, "4K": 17.6 } },
	},
	{
		model: "muse-image-2",
		pricingFaqs: [pricingFaq.muse],
		kind: "per-request",
		rule: {
			formula: "1.8 credits per image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [], expected: 1.8 },
	},
];

export const imageForms: readonly PriceForm[] = [
	...singleImageForms.flatMap((form): PriceForm[] => [
		{ ...form, operation: "text-to-image" },
		{ ...form, operation: "reference-image-edit" },
	]),
	{
		model: "recraft-v4.1",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "recraft-v4.1-flash",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "recraft-v4.1-pro",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "gpt-image-2.5-fixed",
		kind: "per-image-by-resolution",
		rule: {
			credits: null,
			formula: "price_table[resolution]",
			input_credits: null,
			input_image_credits: 0,
			mask_credits: 0,
			output_credits: null,
			output_images: 1,
			parameters: {
				image_urls: "Reference images are not charged; at most 16 images.",
				resolution: "Defaults to 1K. Supported: 1K, 2K, 4K.",
			},
			type: "parameterized",
			unit: "image",
		},
		prices: { field: "price_table", steps: [{ wire: "resolution", keys: ["1K", "2K", "4K"] }] },
	},
	{
		model: "kling-4.0-image",
		kind: "per-image-by-resolution",
		rule: klingImageRule,
		prices: klingImagePrices,
	},
	{
		model: "grok-imagine-image-quality",
		kind: "per-image-by-resolution",
		rule: {
			credits: null,
			formula: "number_of_images * resolution_credits[resolution] + reference_image_count * 2",
			input_credits: null,
			input_image_credits: price,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: { field: "resolution_credits", steps: [{ wire: "resolution", keys: ["1K", "2K"] }] },
	},
	{
		model: "grok-imagine-image-2.0",
		kind: "per-request-table",
		rule: grokImageRule,
		prices: grokImagePrices,
	},
	{
		model: "ideogram-v4.5",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "n * quality_credits[quality]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: {
			field: "quality_credits",
			steps: [{ wire: "quality", keys: ["high", "low", "medium"] }],
		},
	},
	// G7c: maximums, billed tiers and edits.
	...gptImageForms,
	...tieredImageForms,
	{
		model: "grok-imagine-image-2.0",
		operation: "reference-image-edit",
		kind: "per-request-reference-table",
		rule: grokImageRule,
		prices: grokImagePrices,
		references: { credits: "input_image_credits", wires: ["image_urls"] },
	},
	{
		model: "grok-imagine-image-quality",
		operation: "reference-image-edit",
		kind: "per-request-reference-table",
		rule: {
			credits: null,
			formula: "number_of_images * resolution_credits[resolution] + reference_image_count * 2",
			input_credits: null,
			// The formula's literal charge per reference; a different value gaps the row.
			input_image_credits: 2,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: { field: "resolution_credits", steps: [{ wire: "resolution", keys: ["1K", "2K"] }] },
		references: { credits: "input_image_credits", wires: ["image_urls"] },
	},
	// Layerize requires one image. Its cap includes the base and its input charge applies once.
	{
		model: "seedream-5.5-layerize",
		operation: "image-layer-decomposition",
		kind: "per-request-reference-table",
		rule: {
			credits: null,
			formula: "resolution_credits[resolution] * output_image_count + input_image_credits",
			input_credits: null,
			input_image_credits: price,
			output_credits: null,
			parameters: {
				output_image_count:
					"images returned including the base image; quoted at max_images on submit and settled by the actual count on success",
				resolution: "1K, 1.5K, 2K or auto (defaults to auto, billed as 2K)",
			},
			type: "parameterized",
			unit: "image",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1K", "1.5K", "2K", "auto"] }],
		},
		references: { credits: "input_image_credits", wires: ["image_urls"] },
	},
	{
		model: "kling-4.0-image",
		operation: "sequential-image-set",
		kind: "per-image-by-resolution",
		rule: klingImageRule,
		prices: klingImagePrices,
	},
	{
		model: "kling-4.0-image",
		operation: "reference-image-edit",
		kind: "per-request-reference-table",
		rule: klingImageRule,
		prices: klingImagePrices,
		// Siluet never sends `kling_elements`, so it counts 0.
		references: { credits: "reference_credits", wires: ["image_urls", "kling_elements"] },
	},
	{
		model: "bria-rmbg-3.0",
		operation: "image-background-removal",
		kind: "per-request",
		rule: {
			formula:
				"credits per request; each request returns exactly one transparent PNG; the prompt does not change the price",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
];
