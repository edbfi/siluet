import type { BilledTier } from "../../../../../src/lib/shared/media-catalog/schema.ts";
import { type FormPage, type PriceForm, price } from "./billing.ts";

// Flare's custom sizes bill "by total pixels, or the selected resolution if it is higher", and
// auto at 1K. The catalog's billing_resolution reads otherwise at 1K (question 8).
const flarePage = (slug: string, sha256: string): FormPage => ({
	url: `https://docs.poyo.ai/api-manual/image-series/${slug}.md`,
	sha256,
	accessed: "2026-12-11",
	lines: [
		"* Explicit `size=auto` lets the model determine the image size (about 1.5 megapixels). It works with any `resolution` and is billed at the `1K` tier.",
		"* Custom `WIDTHxHEIGHT` sizes work with any `resolution`. Both dimensions must be divisible by 16, the longest edge must not exceed 3840, the aspect ratio must not exceed 3:1, and total pixels must be between 655,360 and 8,294,400. The billing tier follows total pixels (up to 1,572,864 is `1K`, up to 4,194,304 is `2K`, larger is `4K`), or the selected `resolution` if it is higher.",
	],
});

const flareTier: BilledTier = {
	preset: "resolution",
	auto: "1K",
	custom: {
		upTo: [
			[1_572_864, "1K"],
			[4_194_304, "2K"],
		],
		above: "4K",
		resolution: "higher",
	},
	disputed: { resolution: "1K", pixelsAbove: 1_572_864 },
};

/** gpt-image-2.5/2.6 Flare and Sunburst: the reserved price_table cell, which is the maximum. */
function flareForm(model: string, page: FormPage): PriceForm {
	return {
		model,
		kind: "per-request-maximum-table",
		rule: {
			credits: null,
			formula: "price_table[billing_resolution][quality] + len(image_urls) * input_image_credits",
			input_credits: null,
			input_image_credits: price,
			mask_credits: 0,
			output_credits: null,
			output_images: 1,
			parameters: {
				billing_resolution:
					"Uses resolution, except custom WIDTHxHEIGHT at 2K with more than 4194304 pixels is billed at 4K. Preset aspect ratios use the requested tier.",
				image_urls:
					"Reference image count, including repeated URLs. Defaults to an empty array; at most 16 images.",
				quality: "Defaults to high. Supported: low, medium, high, xhigh, max.",
				resolution: "Defaults to 1K. Supported: 1K, 2K, 4K; auto size only supports 1K.",
			},
			settlement:
				"The quoted price_table amount is reserved and is the maximum charge. On success the charge is the lower of that amount and the upstream usage priced at token_credits_per_1m; cached tokens use uncached prices.",
			token_credits_per_1m: { image_input: price, input: price, output: price },
			type: "parameterized",
			unit: "image",
		},
		// The text projection sends no references, so the reference term is 0.
		prices: {
			field: "price_table",
			steps: [
				{ tier: "size", keys: ["1K", "2K", "4K"] },
				{ wire: "quality", keys: ["high", "low", "max", "medium", "xhigh"] },
			],
		},
		tier: { rule: flareTier, parameter: "billing_resolution" },
		page,
	};
}

// "billable_resolution": `auto` "will always use 1K" and "other 4K selections are billed as 2K".
// The composer refuses each such cell (rules.ts), so the billed resolution is the one sent.
const gptImage2Rule = {
	credits: null,
	formula: "price_table[quality][billable_resolution]",
	input_credits: null,
	output_credits: null,
	type: "parameterized",
	unit: "image",
} as const;
const gptImage2Prices = {
	field: "price_table",
	steps: [
		{ wire: "quality", keys: ["high", "low", "medium"] },
		{ wire: "resolution", keys: ["1K", "2K", "4K"] },
	],
} as const;

export const gptImageForms: readonly PriceForm[] = [
	flareForm(
		"gpt-image-2.5-flare",
		flarePage(
			"gpt-image-2-5-flare",
			"b33566c22ce42c9430279db537edeb7b20712210d64bc32032b81697d91ea9b3",
		),
	),
	flareForm(
		"gpt-image-2.5-sunburst",
		flarePage(
			"gpt-image-2-5-sunburst",
			"7689c95d7174e0757b486cf27957a0c9c29f8c1b66f3164ffccc723424444a07",
		),
	),
	flareForm(
		"gpt-image-2.6-flare",
		flarePage(
			"gpt-image-2-6-flare",
			"73dbf36980eedbf1b256727a65300fe4f6b55fbda72d07397db8d2d3a0bd083a",
		),
	),
	flareForm(
		"gpt-image-2.6-sunburst",
		flarePage(
			"gpt-image-2-6-sunburst",
			"c576a0740c0004053cd8585224e26732c772752371d371cb313abb2bfc048f1f",
		),
	),
	{ model: "gpt-image-2", kind: "per-request-table", rule: gptImage2Rule, prices: gptImage2Prices },
	{
		model: "gpt-image-2-edit",
		operation: "reference-image-edit",
		kind: "per-request-table",
		rule: gptImage2Rule,
		prices: gptImage2Prices,
	},
];
