// G7's reviewed readings of the Poyo.ai text-to-video schemas: construct-less rules that type a
// prose duration, cross-field rules shared by the composer and the validator, the text-mode reading
// of `x-server-validation`, and the narrowings that drop a field or value from text-to-video. Each
// binds its schema's SHA-256 and names its models and operation, so a sibling on the same hash or
// a later slice's operation is untouched.

import { happyHorsePromptLimit } from "../video-studio/prompt-limit";
import type { ReviewedFieldExclusion, ReviewedOverride } from "./rules";
import type { Body, ConstructDisposition, ReviewedRule } from "./schema";

const text = ["text-to-video"] as const;
const veo = "e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86";
const veoOfficial = "0637c6a9e37f88c8f3c50c25b19bf27799c4e82942861b5fe3086d6442f7b841";
const wan27 = "46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919";
const seedance2 = "ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0";
const hailuo02 = "fdc2e5aebec6f3cfc3b7ea0ca3719c9281a422def88ba4699cb0250f139e6fc1";
const happyHorse = {
	catalog: "b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
	rest: "5e4ec9bee817c62f3eb50c812edadcf85ceab937e7f9b19976de126a24613c54",
};
const ltxFast = "d8a0f9f840792c62ea25dafd0e34d1ca930519b5aafed8df479d8e6de751a7b5";
const veoOfficialModels = [
	"veo3.1-fast-official",
	"veo3.1-quality-official",
	"veo3.1-lite-official",
];

const sources = ["catalog", "rest"] as const;
const listed =
	(values: readonly number[]) =>
	(value: unknown): string | null =>
		values.includes(value as number) ? null : `must be one of ${values.join(", ")}`;

/** LTX 2.5 Fast: at most 10 s at 1440p or 4k, or at 48 or 50 fps; the composer disables the rest. */
export function ltxDurationProblem(body: Body) {
	const long = typeof body.duration === "number" && body.duration > 10;
	if (!long) return null;
	if (body.resolution === "1440p" || body.resolution === "4k")
		return "duration must be at most 10 at 1440p or 4k";
	if (body.fps === 48 || body.fps === 50) return "duration must be at most 10 at 48 or 50 fps";
	return null;
}
const ltxLong = [12, 14, 16, 18, 20];

export const videoRules: readonly ReviewedRule[] = [
	...sources.map(
		(source): ReviewedRule => ({
			id: `veo3.1-official-duration-${source}`,
			model: "veo3.1-fast-official",
			models: veoOfficialModels,
			operations: text,
			source,
			schemaSha256: veoOfficial,
			field: "duration",
			constructs: [],
			quote: "Generation models support 4, 6, or 8 seconds.",
			check: listed([4, 6, 8]),
			values: [4, 6, 8],
		}),
	),
	...sources.map(
		(source): ReviewedRule => ({
			id: `veo3.1-lite-official-1080p-duration-${source}`,
			model: "veo3.1-lite-official",
			models: ["veo3.1-lite-official"],
			operations: text,
			source,
			schemaSha256: veoOfficial,
			field: null,
			constructs: [],
			quote: '`veo3.1-lite-official` with `resolution: "1080p"` supports 8 seconds only.',
			quoteAt: "duration",
			check: (_value, body) =>
				body.resolution === "1080p" && body.duration !== 8
					? "supports 8 seconds only at 1080p"
					: null,
			combinations: [{ when: { resolution: "1080p" }, refuses: { duration: [4, 6] } }],
		}),
	),
	...sources.map(
		(source): ReviewedRule => ({
			id: `wan2.7-text-to-video-duration-${source}`,
			model: "wan2.7-text-to-video",
			operations: text,
			source,
			schemaSha256: wan27,
			field: "duration",
			constructs: [],
			quote: "Text-to-video supports 5, 10, 15.",
			check: listed([5, 10, 15]),
			values: [5, 10, 15],
		}),
	),
	...sources.map(
		(source): ReviewedRule => ({
			id: `seedance-2-duration-${source}`,
			model: "seedance-2",
			models: ["seedance-2", "seedance-2-fast"],
			operations: text,
			source,
			schemaSha256: seedance2,
			field: "duration",
			constructs: [],
			quote: "Supported values are integers from 4 to 15.",
			check: (value) =>
				Number.isInteger(value) && (value as number) >= 4 && (value as number) <= 15
					? null
					: "must be an integer from 4 to 15",
			minimum: 4,
			maximum: 15,
		}),
	),
	...sources.map(
		(source): ReviewedRule => ({
			id: `happy-horse-prompt-${source}`,
			model: "happy-horse",
			operations: text,
			source,
			schemaSha256: happyHorse[source],
			field: "prompt",
			constructs: [],
			quote: "Maximum length is 5,000 non-Chinese characters or 2,500 Chinese characters.",
			check: (value) =>
				typeof value === "string" && [...value].length > happyHorsePromptLimit(value)
					? `is longer than ${happyHorsePromptLimit(value)} characters`
					: null,
		}),
	),
	{
		id: "ltx-2.5-fast-duration-catalog",
		model: "ltx-2.5-fast",
		operations: text,
		source: "catalog",
		schemaSha256: ltxFast,
		field: null,
		constructs: [],
		quote: "At most 10 at 1440p or 4k, or at 48/50 fps.",
		quoteAt: "duration",
		check: (_value, body) => ltxDurationProblem(body),
		combinations: [
			{ when: { resolution: "1440p" }, refuses: { duration: ltxLong } },
			{ when: { resolution: "4k" }, refuses: { duration: ltxLong } },
			{ when: { fps: 48 }, refuses: { duration: ltxLong } },
			{ when: { fps: 50 }, refuses: { duration: ltxLong } },
		],
	},
];

/**
 * `x-server-validation` read for text-to-video on the four rows that carry it: each key, and
 * whether it constrains a text-mode body Siluet sends. The frame, reference and edit modes keep
 * the construct until G8 and G8b review their own keys.
 */
const unsupported = {
	applies: true,
	reason: "Siluet sends only the fields text-to-video takes.",
};
const priority = {
	applies: true,
	reason: "Without a media field the request selects text-to-video.",
};
const media = (reason: string) => ({ applies: false, reason });
export const videoDispositions: readonly ConstructDisposition[] = [
	...(
		[
			["ltx-2.5-fast", ltxFast],
			["ltx-2.5-pro", "d2971b4708dbf60f5dae1c8805c5b8f6794f1bfaad2b44499fea6168b35b7fe2"],
		] as const
	).map(
		([model, schemaSha256]): ConstructDisposition => ({
			id: `${model}-server-validation-text`,
			models: [model],
			source: "catalog",
			schemaSha256,
			construct: "x-server-validation",
			operations: text,
			effects: {
				unsupported_fields: unsupported,
				empty_values: {
					applies: true,
					reason: "Siluet never sends an empty value.",
					quote: "Null, empty arrays and empty strings are treated as omitted.",
				},
				billing_duration: {
					applies: true,
					reason: "Billing follows the requested duration.",
					quote: "Text and image modes bill the requested duration",
				},
				mode_priority: priority,
				audio_duration: media("It constrains audio_url, which text mode never sends."),
			},
		}),
	),
	{
		id: "gemini-omni-1.2-flash-server-validation-text",
		models: ["gemini-omni-1.2-flash"],
		source: "catalog",
		schemaSha256: "ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
		construct: "x-server-validation",
		operations: text,
		effects: {
			unsupported_fields: unsupported,
			empty_values: {
				applies: true,
				reason: "Siluet never sends an empty value.",
				quote: "Empty arrays and empty strings are treated as omitted.",
			},
			billing_duration: {
				applies: true,
				reason: "Billing follows the requested duration.",
				quote: "Generation bills the requested duration.",
			},
			mode_priority: priority,
			video_duration: media("It constrains input videos, which text mode never sends."),
		},
	},
	{
		id: "kling-4.0-flash-server-validation-text",
		models: ["kling-4.0-flash"],
		source: "catalog",
		schemaSha256: "166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
		construct: "x-server-validation",
		operations: text,
		effects: {
			unsupported_fields: unsupported,
			billing_duration: {
				applies: true,
				reason:
					"The key speaks only of input video; text mode bills its duration, as billing.parameters.billed_seconds says.",
				quote: "duration without video input",
			},
			mode_priority: priority,
			image_count: media("It constrains reference images, which text mode never sends."),
			reference_assets: media("It constrains references, which text mode never sends."),
			video_duration: media("It constrains input videos, which text mode never sends."),
		},
	},
];

/** Where a disposition's billing quote stands in its row's catalog entry, by disposition. */
export const dispositionBilling: Readonly<Record<string, readonly string[]>> = {
	"kling-4.0-flash-server-validation-text": ["parameters", "billed_seconds"],
};

const exclusion = (
	model: string,
	field: string,
	schemaSha256: string,
	quote: string,
	quoteAt?: string | null,
	operation = "text-to-video",
): ReviewedFieldExclusion => ({
	model,
	operation,
	field,
	schemaSha256,
	quote,
	...(quoteAt !== undefined && { quoteAt }),
});
const klingO3 = "9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225";
const kling30 = "f852ca467199b1b66f484e41a65210bbddae2722ccbe1db856fae81557652a0f";
const kling304k = "a50b59b2c7d464410d00be018c298ba92633582664c23e524d0e4a1b2e209d17";

/** Fields text-to-video does not take, each with the words that limit it to other modes. */
export const videoExclusions: readonly ReviewedFieldExclusion[] = [
	...["veo3.1-fast", "veo3.1-quality", "veo3.1-lite"].map((model) =>
		exclusion(model, "generation_type", veo, "Frame-to-video (two images)"),
	),
	...veoOfficialModels.map((model) =>
		exclusion(model, "generation_type", veoOfficial, "for image-guided generation"),
	),
	exclusion("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling"),
	exclusion("wan2.7-text-to-video", "audio_setting", wan27, "for edit-video"),
	exclusion("wan2.7-text-to-video", "multi_shots", wan27, "for image, reference, and edit models"),
	...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].map((model) =>
		exclusion(model, "kling_elements", klingO3, "Only allowed in `reference-to-video`"),
	),
	exclusion(
		"kling-4.0-flash",
		"kling_elements",
		"166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
		"Supported in reference generation and editing.",
	),
	exclusion("kling-3.0/4K", "kling_elements", kling304k, "When provided, `image_urls` is required"),
	exclusion(
		"kling-3.0/4K",
		"kling_elements",
		kling304k,
		"Required when `kling_elements` is provided",
		"image_urls",
	),
	...["kling-3.0/pro", "kling-3.0/standard"].flatMap((model) => [
		exclusion(model, "kling_elements", kling30, "When provided, `image_urls` is required"),
		exclusion(
			model,
			"kling_elements",
			kling30,
			"**Required** when `kling_elements` is provided",
			"image_urls",
		),
	]),
	exclusion(
		"kling-4.0",
		"kling_elements",
		"cc88ed1db96333ec4fe3061f3a4298184dd67bc6c6dc5f4866f23e8d78bbc276",
		"non-empty references or subjects",
		null,
	),
	...["hailuo-02", "hailuo-02-pro"].map((model) =>
		exclusion(model, "resolution", hailuo02, "(hailuo-02 image-to-video only)"),
	),
	...["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"].map((operation) =>
		exclusion("hailuo-02-pro", "duration", hailuo02, "(hailuo-02 only)", undefined, operation),
	),
];

/** A docs page that records an override's quote, at the SHA-256 it was read at. */
export type OverridePage = { readonly url: string; readonly sha256: string };

/** Values text-to-video does not take, each with the provider's words. */
export const videoOverrides: readonly ReviewedOverride[] = [
	// The page's 8 seconds binds every mode each model offers, not text-to-video alone.
	...(
		[
			[
				"veo3.1-fast",
				[
					"text-to-video",
					"first-frame-to-video",
					"first-and-last-frame-to-video",
					"reference-to-video",
				],
			],
			[
				"veo3.1-quality",
				["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"],
			],
			["veo3.1-lite", ["text-to-video"]],
		] as const
	).flatMap(([model, operations]) =>
		operations.map((operation) => ({
			model,
			operation,
			field: "duration",
			schemaSha256: veo,
			excludes: [4, 6],
			quote: "VEO 3.1 models on this page use 8 seconds.",
		})),
	),
	...veoOfficialModels.map((model) => ({
		model,
		operation: "text-to-video",
		field: "aspect_ratio",
		schemaSha256: veoOfficial,
		excludes: ["auto"],
		quote: "`auto` is supported for image-to-video and first/last-frame generation.",
	})),
	// The words stand on the docs page, not in the catalog's description.
	...["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"].map(
		(operation) => ({
			model: "veo3.1-lite-official",
			operation,
			field: "resolution",
			schemaSha256: veoOfficial,
			excludes: ["4k"],
			quote: "`veo3.1-lite-official` does not support `4k`",
			page: {
				url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md",
				sha256: "e73e8c3d5e7d073b2be127dd706bd45dae8abd209d45bbf077e4422a897e4fc5",
			},
		}),
	),
	...[
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	].map((operation) => ({
		model: "seedance-2-fast",
		operation,
		field: "resolution",
		schemaSha256: seedance2,
		excludes: ["1080p", "4k"],
		quote: "`seedance-2-fast` supports `480p` and `720p` only.",
	})),
	// Text-to-video sends the prompt; multi-shot is its own operation.
	...(
		[
			["kling-3.0/pro", kling30, "When false, use prompt string."],
			["kling-3.0/standard", kling30, "When false, use prompt string."],
			["kling-3.0/4K", kling304k, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/4K", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/pro", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
			["kling-o3/standard", klingO3, "When true, use `multi_prompt` instead of `prompt`."],
		] as const
	).map(([model, schemaSha256, quote]) => ({
		model,
		operation: "text-to-video",
		field: "multi_shots",
		schemaSha256,
		excludes: [true],
		quote,
	})),
];
