// Reviewed billing forms for derived Poyo.ai rows (catalog engine spec, "Pricing"). Each form
// matches one pinned billing block exactly and projects it at its own operation: text-to-video
// sends no input video and no references and generates; text-to-image sends no references and one
// image; an edit sends its references, which a per-reference charge counts by role. The collector
// emits every billing cell of that operation from the form, and `queue-build.ts` binds the row's
// `price` from the same form.
// Billing at https://github.com/PoyoAPI/poyo-devtools/blob/ecfa1803c30eb12678cc86fac18a51e5ce5fd697/artifacts/capability-catalog.json
// (ecfa180 adds Midjourney and changes none of the 277 entries at c7d4ccd)

import type { QueueOperation } from "../../../../src/lib/shared/media-catalog/queue-row.ts";
import type { BilledTier } from "../../../../src/lib/shared/media-catalog/schema.ts";

/** Marks a billing number that may take any positive credit value: a price the digest binds. */
export const price = Object.freeze({ price: true });
type Price = typeof price;
type Rule = { readonly [field: string]: string | number | null | Price | Rule };

/** A reviewed public page a mapping rests on, as `page-reviews.json` records it. */
export type FormPage = {
	readonly url: string;
	readonly sha256: string;
	readonly accessed: string;
	/** The page's lines the mapping copies, verbatim at that SHA-256. */
	readonly lines: readonly string[];
};

/**
 * One level of the priced billing field, from the outside in: an option the request sends, its
 * billing keys and any map from sent values to billing keys; the tier its size field's billed-tier
 * rule computes; or a selection the operation fixes. `keysBy` names the exact keys under each
 * parent key where the table is ragged (`very_low` only in the 2K tier); `keys` is their union.
 */
export type FormStep =
	| {
			readonly wire: string;
			readonly keys: readonly string[];
			readonly map?: Readonly<Record<string, string>>;
			readonly keysBy?: Readonly<Record<string, readonly string[]>>;
	  }
	| { readonly tier: string; readonly keys: readonly string[] }
	| { readonly fixed: string; readonly keys: readonly string[] };

/** The operations a form prices besides text, whose rows carry `<model>:<operation>` keys. */
type ScopedOperation = Exclude<QueueOperation, "text-to-image" | "text-to-video">;

export type PriceForm = {
	readonly model: string;
	/** The operation it prices; absent for text-to-image and text-to-video. */
	readonly operation?: ScopedOperation;
	readonly kind:
		| "per-request"
		| "per-image-by-resolution"
		| "per-request-table"
		| "per-second-table"
		| "per-request-maximum-table"
		| "per-request-reference-table";
	/** Every billing field but the priced one, exactly: type, unit, formula and parameter texts. */
	readonly rule: Rule;
	/** The billing field that holds the prices, and its levels. */
	readonly prices: { readonly field: string; readonly steps: readonly FormStep[] };
	/** A per-second rate's billed seconds: the request field that sends them. */
	readonly seconds?: "duration";
	/** The reviewed page a fixed selection or a value map rests on. */
	readonly page?: FormPage;
	/** The billing parameter whose text a value map rests on. */
	readonly quote?: string;
	/** A reference table's per-reference charge: its billing field and the arrays it counts. */
	readonly references?: { readonly credits: string; readonly wires: readonly string[] };
	/** The billed-tier rule of a `tier` step, and the billing parameter whose text it rests on. */
	readonly tier?: { readonly rule: BilledTier; readonly parameter: string };
};

const pages = {
	// Its billing block states no formula: the block's tier table priced per second. The page only
	// marks drift; it bills "1080p - text/image mode: 45 credits ($0.225) per second".
	grok: {
		url: "https://poyo.ai/models/grok-imagine-video-1-5/llms.txt",
		sha256: "7d9b678354956b8b9532ef47894894ffa3852c441404ea1e54ced36442c6d9f7",
		accessed: "2026-12-05",
		lines: [
			"- 480p: 14.5 credits ($0.072) per second",
			"- 720p: 25 credits ($0.125) per second",
			"- 1080p - text/image mode: 45 credits ($0.225) per second",
		],
	},
	// `resolution_group`: 720p and 1080p are the standard group.
	veo: {
		url: "https://poyo.ai/models/veo-3-1-official/llms.txt",
		sha256: "34386c90c07fc8e793e3cfb89cbeaaeba87ae50388138b888dc392660d0cca04",
		accessed: "2026-12-05",
		lines: [
			"- 720p - 1080p - no audio: 10 credits ($0.050) per second",
			"- 4K - no audio: 30 credits ($0.150) per second",
		],
	},
	// `mode`: text-to-video is `generate`, apart from the video edit.
	happy: {
		url: "https://poyo.ai/models/happy-horse/llms.txt",
		sha256: "3d1614c4f853c9014a984d09807acbead2a0a05d7a225abf49ec27c77d9d9e14",
		accessed: "2026-12-05",
		lines: [
			"- 720p: 16 credits ($0.080) per second",
			"- 720p - video edit: 32 credits ($0.160) per second",
		],
	},
	// `size` is the `aspect_ratio` preset the request sends.
	wan: {
		url: "https://poyo.ai/models/wan-2-5/llms.txt",
		sha256: "5c58062493223dbf6fd73c9d81a8483a0d2a1e4d2437943ef3028d4756ced42d",
		accessed: "2026-12-05",
		lines: ["- 480p or 832x480 - 5s: 30 credits ($0.150) per video"],
	},
} as const satisfies Record<string, FormPage>;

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

// H3 Max's frame operations (G8): text keeps its shipped rate. The formula's reference term reads
// tokens that are "zero outside reference mode", which the frame modes are, so the form prices
// `duration * resolution_credits_per_second[resolution]` and rests on that parameter text.
const h3MaxFrames = (operation: "first-frame-to-video" | "first-and-last-frame-to-video") =>
	({
		model: "h3-max",
		operation,
		kind: "per-second-table",
		rule: {
			credits: null,
			formula:
				"duration * resolution_credits_per_second[resolution] + max(0, reference_tokens - free_reference_tokens) * reference_credits_per_1000_tokens / 1000",
			free_reference_tokens: 4096,
			input_credits: null,
			output_credits: null,
			parameters: {
				duration: "Requested output seconds; defaults to 5",
				reference_tokens:
					"Server-computed image + video + audio tokens; zero outside reference mode; never client supplied",
				resolution: "Defaults to 768p",
			},
			reference_credits_per_1000_tokens: price,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "768p"] }],
		},
		seconds: "duration",
		quote: "reference_tokens",
	}) as const satisfies PriceForm;

const textAndEditForms: readonly PriceForm[] = [
	h3MaxFrames("first-frame-to-video"),
	h3MaxFrames("first-and-last-frame-to-video"),
	{
		model: "h3-max-turbo",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "768p"] }],
		},
		seconds: "duration",
	},
	{
		model: "happy-horse-1.1",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan2.7-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan3.0-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan3.0-prime-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "flux-3/text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credit_rates[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credit_rates",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "flux-3-max/text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits_per_second[resolution]",
			input_credits: null,
			output_credits: null,
			parameters: {
				duration: "Requested integer output seconds, 5-20; defaults to 5.",
				resolution: "Defaults to 720p. Audio does not change the rate.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	...["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"].map(
		(model): PriceForm => ({
			model,
			kind: "per-second-table",
			rule: {
				credits: null,
				formula: "duration * resolution_credits_per_second[resolution]",
				input_credits: null,
				output_credits: null,
				parameters: {
					duration: "Requested integer output seconds, 5-20; defaults to 5.",
					resolution:
						"Output resolution tier: 720p (default) or 1080p. Synchronized audio is included in the rate.",
				},
				type: "tiered",
				unit: "second",
			},
			prices: {
				field: "resolution_credits_per_second",
				steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
			},
			seconds: "duration",
		}),
	),
	{
		model: "ltx-2.5-fast",
		kind: "per-second-table",
		rule: {
			audio_credits_per_second: price,
			credits: null,
			formula:
				"text/image: duration * resolution_credits_per_second[resolution]; audio: ceil(audio_url seconds) * audio_credits_per_second",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio_url:
					"Audio-to-video bills the server-probed input audio length rounded up to whole seconds at 26 credits per second (1080p output).",
				duration: "Requested output seconds for text-to-video and image-to-video; defaults to 6.",
				resolution:
					"Defaults to 1080p. Credits per output second: 720p 18, 1080p 26, 1440p 38, 4k 60.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "1440p", "4k", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "ltx-2.5-pro",
		kind: "per-second-table",
		rule: {
			audio_credits_per_second: price,
			credits: null,
			formula:
				"text/image: duration * resolution_credits_per_second[resolution]; audio: ceil(audio_url seconds) * audio_credits_per_second",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio_url:
					"Audio-to-video bills the server-probed input audio length rounded up to whole seconds at 34 credits per second (1080p output).",
				duration: "Requested output seconds for text-to-video and image-to-video; defaults to 6.",
				resolution: "Defaults to 1080p. Credits per output second: 720p 24, 1080p 34.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "gemini-omni-1.2-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * resolution_credits_per_second[resolution]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"duration for generation (defaults to 8); for video editing, the ceiling of the server-probed video_url duration",
				resolution: "Defaults to 720p",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "360p", "4k", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "grok-imagine-video-1.5",
		kind: "per-second-table",
		rule: { input_image_credits: price, type: "tiered", unit: "second" },
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
		page: pages.grok,
	},
	{
		model: "happy-horse",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[mode][resolution]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "generate", keys: ["generate", "video_edit"] },
				{ wire: "resolution", keys: ["1080p", "720p"] },
			],
		},
		seconds: "duration",
		page: pages.happy,
	},
	{
		model: "seedance-2",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["1080p", "480p", "4k", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2-fast",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2-mini",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2.5",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["1080p", "480p", "4k", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2.5-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"output duration plus the reference video duration (each clip floored to whole seconds) when reference_video_urls is provided",
				resolution: "Defaults to 720p",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "kling-4.0-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"duration without video input; otherwise duration + max(duration, input_video_duration)",
				duration:
					"Explicit output duration, otherwise 5 for generation. For editing without duration, use the ceiling of the server-probed source video duration for billing only; omit duration in the upstream request.",
				input_video_duration:
					"Ceiling of the sum of server-probed durations from video_url, reference_video_urls, and kling_elements[].element_input_video_urls; round up only after summing all input videos.",
				resolution: "720p only.",
				video_input_mode:
					"with_video when video_url, reference_video_urls, or kling_elements[].element_input_video_urls supplies video input; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "veo3.1-fast-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution_group][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
		page: pages.veo,
	},
	{
		model: "veo3.1-quality-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution_group][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
		page: pages.veo,
	},
	{
		model: "veo3.1-lite-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "pixverse-v6-max",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * audio_resolution_credits_per_second[resolution][silent|audio]",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio: "false is silent, true is native audio; defaults to false",
				duration: "Requested seconds from 1 to 15; defaults to 5",
				resolution: "360p, 540p, 720p, or 1080p; defaults to 540p",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "audio_resolution_credits_per_second",
			steps: [
				{ wire: "resolution", keys: ["1080p", "360p", "540p", "720p"] },
				{ wire: "audio", keys: ["audio", "silent"], map: { false: "silent", true: "audio" } },
			],
		},
		seconds: "duration",
		quote: "audio",
	},
	{
		model: "veo3.1-lite",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "video",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "4k", "720p"] }],
		},
	},
	{
		model: "runway-gen-4.5",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "duration_credits[duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "video",
		},
		prices: { field: "duration_credits", steps: [{ wire: "duration", keys: ["10", "5"] }] },
	},
	{
		model: "kling-2.5-turbo-pro",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "duration_credits[duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: { field: "duration_credits", steps: [{ wire: "duration", keys: ["10", "5"] }] },
	},
	{
		model: "kling-2.6",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * sound_credits[sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: { field: "sound_credits", steps: [{ wire: "sound", keys: ["false", "true"] }] },
		seconds: "duration",
	},
	// Kling 3.0 Standard and Pro bill as 2.6 does; their text queues on its model page (2026-12-10).
	// Kling O3 Standard and Pro bill the same way; their text queues on Runway's O3 sizes (2026-12-10).
	...["kling-3.0/standard", "kling-3.0/pro", "kling-o3/standard", "kling-o3/pro"].map(
		(model): PriceForm => ({
			model,
			kind: "per-second-table",
			rule: {
				credits: null,
				formula: "duration * sound_credits[sound]",
				input_credits: null,
				output_credits: null,
				type: "parameterized",
				unit: "second",
			},
			prices: { field: "sound_credits", steps: [{ wire: "sound", keys: ["false", "true"] }] },
			seconds: "duration",
		}),
	),
	// Hailuo 02's text queues on AI/ML API's sizes (2026-12-10). It sends no resolution, so it bills
	// text mode at the default the billing names, 768P, by its duration.
	{
		model: "hailuo-02",
		kind: "per-request-table",
		rule: {
			credits: null,
			default_credits: price,
			formula: "price_table[mode][resolution][duration]",
			input_credits: null,
			output_credits: null,
			parameters: {
				default_duration: 6,
				default_mode: "text_to_video",
				default_resolution: "768P",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "text_to_video", keys: ["image_to_video", "text_to_video"] },
				{ fixed: "768P", keys: ["512P", "768P"] },
				{ wire: "duration", keys: ["10", "6"] },
			],
		},
	},
	{
		model: "seedance-1.0-pro",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "duration", keys: ["10", "5"] },
			],
		},
	},
	{
		model: "wan2.6-text-to-video",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "duration", keys: ["10", "15", "5"] },
			],
		},
	},
	{
		model: "wan2.5-text-to-video",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[size][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "aspect_ratio",
					keys: ["1080*1920", "1280*720", "1920*1080", "480*832", "720*1280", "832*480"],
				},
				{ wire: "duration", keys: ["10", "5"] },
			],
		},
		page: pages.wan,
	},
	{
		model: "omni-flash",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[has_video_input][resolution_group][duration]",
			input_credits: null,
			output_credits: null,
			parameters: {
				has_video_input: "true when video_urls is non-empty",
				resolution_group: "4k for 4K output; standard for 720p or 1080p",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "false", keys: ["false", "true"] },
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "duration", keys: ["10", "4", "6", "8"] },
			],
		},
		quote: "resolution_group",
	},
	{
		model: "gemini-omni-1.1-flash",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[has_video_input][resolution_group][duration]",
			parameters: {
				has_video_input: "true when reference_video_urls is non-empty",
				resolution_group: "4k for 4K output; standard for 360p, 720p, or 1080p",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "false", keys: ["false", "true"] },
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "360p": "standard", "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "duration", keys: ["10", "4", "6", "8"] },
			],
		},
		quote: "resolution_group",
	},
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
	{
		model: "ideogram-v4.6-edit",
		operation: "reference-image-edit",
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
		// Guides in `reference_image_urls` appear in no formula, so they are not billed.
		prices: ideogramPrices,
		tier: {
			rule: {
				...ideogramTier,
				auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
			},
			parameter: "size",
		},
	},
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

type FrameOperation = "first-frame-to-video" | "first-and-last-frame-to-video";

/**
 * The frame operations a model's text-to-video form also prices (G8): its billing block reads no
 * frame, so a frame request bills as text does, with the same fixed selection (no input video).
 */
const both: readonly FrameOperation[] = ["first-frame-to-video", "first-and-last-frame-to-video"];
const first: readonly FrameOperation[] = ["first-frame-to-video"];
const last: readonly FrameOperation[] = ["first-and-last-frame-to-video"];
const reference = ["reference-to-video"] as const;
/**
 * A frame-only model ID bills with the same block as its text sibling (the `-image-to-video` and
 * Flux 3 frame IDs), so its form is the sibling's, matched against its own billing.
 */
const frameScoped: readonly [
	model: string,
	operations: readonly (FrameOperation | "reference-to-video")[],
	sibling?: string,
][] = [
	// The input-following frame rows without a ratio.
	["h3-max-turbo", both],
	["pixverse-v6-max", first],
	["kling-4.0-flash", first],
	["seedance-2.5", both],
	["seedance-2.5-flash", both],
	// The input-following frame rows with a ratio.
	["flux-3-max/image-to-video", both, "flux-3-max/text-to-video"],
	["flux-3/image-to-video", first, "flux-3/text-to-video"],
	["flux-3/first-last-frame-to-video", last, "flux-3/text-to-video"],
	["ltx-2.5-fast", both],
	["ltx-2.5-pro", both],
	["seedance-2-mini", both],
	["wan2.7-image-to-video", both, "wan2.7-text-to-video"],
	["wan3.0-image-to-video", both, "wan3.0-text-to-video"],
	["wan3.0-prime-image-to-video", both, "wan3.0-prime-text-to-video"],
	["seedance-2", first],
	["seedance-2-fast", both],
	// The explicit-ratio frame rows.
	["flux-3.1/image-to-video", first, "flux-3.1/text-to-video"],
	["gemini-omni-1.1-flash", both],
	["gemini-omni-1.2-flash", both],
	["seedance-2", last],
	// The declared and open-absent reference rows (G8b): reference mode bills as text does, with no
	// input video (`without_video`, the `generate` mode).
	["happy-horse", [...first, ...reference]],
	["happy-horse-1.1", [...first, ...reference]],
	["seedance-2-fast", reference],
	["wan2.7-reference-to-video", reference, "wan2.7-text-to-video"],
	// Wan 3.0's reference IDs bill as their text siblings: duration by resolution, with no input
	// video, as G8b sends only reference images.
	["wan3.0-reference-to-video", reference, "wan3.0-text-to-video"],
	["wan3.0-prime-reference-to-video", reference, "wan3.0-prime-text-to-video"],
	// The closed-absent reference rows (G8b T7), with no input video.
	["flux-3.1/reference-to-video", reference, "flux-3.1/text-to-video"],
	["gemini-omni-1.1-flash", reference],
	["gemini-omni-1.2-flash", reference],
	["kling-4.0-flash", reference],
	["seedance-2.5-flash", reference],
	// Seedance 2.0, 2.0 Mini and 2.5 reference on Runway's and BytePlus' ratios (2026-12-10), with no
	// input video.
	["seedance-2", reference],
	["seedance-2-mini", reference],
	["seedance-2.5", reference],
];

export const priceForms: readonly PriceForm[] = [
	...textAndEditForms,
	...frameScoped.flatMap(([model, operations, sibling = model]) => {
		const text = textAndEditForms.find(
			(form) => form.model === sibling && form.operation === undefined,
		);
		if (!text) throw new Error(`${model} has no text-to-video form to price its frames.`);
		return operations.map((operation): PriceForm => ({ ...text, model, operation }));
	}),
];

const textOperations: readonly QueueOperation[] = ["text-to-image", "text-to-video"];

/**
 * The reviewed form for one queued operation, if one exists. A form without an operation prices
 * only text-to-image or text-to-video, so a model's text and edit forms never price each other.
 */
export function priceFormFor(model: string, operation: QueueOperation): PriceForm | undefined {
	return priceForms.find(
		(form) =>
			form.model === model &&
			(form.operation === undefined
				? textOperations.includes(operation)
				: form.operation === operation),
	);
}

/** An operation's feed key: the model for text, `<model>:<operation>` for every other. */
export function rateKeyFor(model: string, operation: QueueOperation): string {
	return textOperations.includes(operation) ? model : `${model}:${operation}`;
}

/** The request fields a form's table levels read, outermost first: a sent field or a tier. */
export function formDims(form: PriceForm): (string | { tier: string })[] {
	return form.prices.steps.flatMap<string | { tier: string }>((step) =>
		"wire" in step ? [step.wire] : "tier" in step ? [{ tier: step.tier }] : [],
	);
}
