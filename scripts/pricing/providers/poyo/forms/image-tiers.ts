import type { BilledTier } from "../../../../../src/lib/shared/media-catalog/schema.ts";
import { type PriceForm, price } from "./billing.ts";

// Ideogram v4.6: "very_low only exists in the 2K tier".
const ideogramPrices = {
	field: "size_quality_credits",
	steps: [
		{ tier: "size", keys: ["2K", "4K"] },
		{
			wire: "quality",
			keys: ["high", "low", "medium", "very_low"],
			keysBy: { "2K": ["high", "low", "medium", "very_low"], "4K": ["high", "low", "medium"] },
		},
	],
} as const;
const ideogramTier: BilledTier = {
	preset: "2K",
	auto: "2K",
	custom: { upTo: [[4_194_304, "2K"]], above: "4K", resolution: "ignored" },
};
const ideogramEditOperations = ["reference-image-edit", "localized-mask-image-edit"] as const;

// MiniMax H3: "resolution ... for ratio or auto size; custom WIDTHxHEIGHT up to 4,500,000 pixels
// bills as 2K, larger bills as 4K".
const minimaxRule = {
	credits: null,
	formula: "resolution_credits[billing_tier] + reference_image_count * input_image_credits",
	input_credits: null,
	input_image_credits: price,
	output_credits: null,
	parameters: {
		billing_tier:
			"resolution (defaults to 2K) for ratio or auto size; custom WIDTHxHEIGHT up to 4,500,000 pixels bills as 2K, larger bills as 4K",
		reference_image_count: "number of image_urls (0 for text-to-image)",
	},
	type: "parameterized",
	unit: "image",
} as const;
const minimaxPrices = {
	field: "resolution_credits",
	steps: [{ tier: "size", keys: ["1K", "2K", "4K"] }],
} as const;
const minimaxTier = {
	rule: {
		preset: "resolution",
		auto: "resolution",
		custom: { upTo: [[4_500_000, "2K"]], above: "4K", resolution: "ignored" },
	},
	parameter: "billing_tier",
} as const satisfies PriceForm["tier"];

export const tieredImageForms: readonly PriceForm[] = [
	{
		model: "ideogram-v4.6",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula:
				"n * size_quality_credits[size_tier][quality]; size_tier is 2K when an output image is at most 4194304 pixels (2048x2048 in area), otherwise 4K",
			input_credits: null,
			output_credits: null,
			parameters: {
				n: "Integer 1-8; defaults to 1. Each delivered image is charged; undelivered images are refunded.",
				quality: "Defaults to medium. very_low only exists in the 2K tier.",
				size: "auto and the ratio presets are always 2K. WIDTHxHEIGHT is 2K up to 4194304 pixels, otherwise 4K.",
			},
			type: "parameterized",
			unit: "image",
		},
		prices: ideogramPrices,
		tier: { rule: ideogramTier, parameter: "size" },
	},
	...ideogramEditOperations.map<PriceForm>((operation) => ({
		model: "ideogram-v4.6-edit",
		operation,
		kind: "per-request-table",
		rule: {
			credits: null,
			formula:
				"n * size_quality_credits[size_tier][quality]; size_tier is 2K when an output image is at most 4194304 pixels (2048x2048 in area), otherwise 4K; settled on the delivered images, never above the quote",
			input_credits: null,
			output_credits: null,
			parameters: {
				n: "Integer 1-8; defaults to 1. Each delivered image is charged; undelivered images are refunded.",
				quality: "Defaults to medium. very_low only exists in the 2K tier.",
				size: "WIDTHxHEIGHT is 2K up to 4194304 pixels, otherwise 4K; ratio presets are 2K. With auto, very_low is always 2K; other auto edits (including edit_precision high) keep the source resolution and are quoted from the source image area (4K if it cannot be read), then settled from the delivered image sizes.",
			},
			type: "parameterized",
			unit: "image",
		},
		// The formula includes no separate charge for mask_url or reference_image_urls.
		prices: ideogramPrices,
		tier: {
			rule: {
				...ideogramTier,
				auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
			},
			parameter: "size",
		},
	})),
	{
		model: "ideogram-v4.5-edit",
		operation: "reference-image-edit",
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
			steps: [{ wire: "quality", keys: ["high", "low", "medium", "very_low"] }],
		},
	},
	{
		model: "minimax-h3-image",
		kind: "per-request-table",
		rule: minimaxRule,
		prices: minimaxPrices,
		tier: minimaxTier,
	},
	{
		model: "minimax-h3-image",
		operation: "reference-image-edit",
		kind: "per-request-reference-table",
		rule: minimaxRule,
		prices: minimaxPrices,
		references: { credits: "input_image_credits", wires: ["image_urls"] },
		tier: minimaxTier,
	},
];
