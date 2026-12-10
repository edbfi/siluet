// G7's reviewed readings of the Poyo.ai text-to-video schemas: construct-less rules that type a
// prose duration, cross-field rules shared by the composer and the validator, the text-mode reading
// of `x-server-validation`, and the narrowings that drop a field or value from text-to-video. Each
// binds its schema's SHA-256 and names its models and operation, so a sibling on the same hash or
// a later slice's operation is untouched.

import { happyHorsePromptLimit } from "../video-studio/prompt-limit";
import type { ReviewedFieldExclusion, ReviewedOverride } from "./rules";
import type { Body, ConstructDisposition, ReviewedRule } from "./schema";

const text = ["text-to-video"] as const;
const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";
/** G8's frame operations. */
const frames = [ff, flf] as const;
/** G8b's reference mode. */
const r2v = "reference-to-video";
const veo = "e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86";
const veoOfficial = "0637c6a9e37f88c8f3c50c25b19bf27799c4e82942861b5fe3086d6442f7b841";
const flux3 = "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c";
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
const pixverse = {
	catalog: "ac75d2b2e83d8ed99ec594cbbbb349d91bd4f19bfb0a5978c5ed0a1b10b577e1",
	rest: "93a175be59c6fd96db1725d7fe354beb394fe7e46423aef2c9396ba8c66496d1",
};
const klingFlash = {
	catalog: "166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
	rest: "342ad3332db12a8c5c7ad0404480f17e1919dd3d7ea9529b7dcee33a47708397",
};
const wan30Image = {
	catalog: "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b",
	rest: "9997b8bed51e8cc454f1cc9c6f2304bf0f18e607c386f5eba20faaf93984887c",
};
const gemini12 = {
	catalog: "ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
	rest: "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba",
};
/** A prompt rule that only marks the field optional on the named frame operations (G8). */
const optionalPrompt = (
	model: string,
	models: readonly string[],
	operations: readonly string[],
	source: "catalog" | "rest",
	schemaSha256: string,
	quote: string,
): ReviewedRule => ({
	id: `${model}-optional-frame-prompt-${source}`,
	model,
	models,
	operations,
	source,
	schemaSha256,
	field: "prompt",
	constructs: [],
	quote,
	check: () => null,
	optional: operations,
});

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
			// The schema's words cover every mode they name; G8 extends them to the frame modes and
			// G8b to reference mode.
			operations: [...text, ...frames, r2v],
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
			// "Required for text-to-video, reference-to-video, and video-edit" (G8b).
			operations: [...text, r2v],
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
		operations: [...text, ...frames],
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
	// G8: PixVerse's image-to-video prompt is shorter than its text-to-video one.
	...sources.map(
		(source): ReviewedRule => ({
			id: `pixverse-v6-max-image-prompt-${source}`,
			model: "pixverse-v6-max",
			operations: [ff],
			source,
			schemaSha256: pixverse[source],
			field: "prompt",
			constructs: [],
			quote:
				source === "catalog"
					? "2048 characters for image-to-video"
					: "2,048 characters for image-to-video",
			check: (value) =>
				typeof value === "string" && [...value].length > 2048
					? "is longer than 2048 characters"
					: null,
			maxLength: 2048,
		}),
	),
	// G8: prompts the frame modes may leave out. LTX keeps its prompt required ("Required for
	// text-to-video and image-to-video").
	...sources.flatMap((source) => [
		optionalPrompt(
			"kling-4.0-flash",
			["kling-4.0-flash"],
			[ff],
			source,
			klingFlash[source],
			source === "catalog"
				? "Required except for image-to-video, where it is optional."
				: "Required in every mode except image-to-video, where it is optional.",
		),
		optionalPrompt(
			"wan2.7-image-to-video",
			["wan2.7-image-to-video"],
			frames,
			source,
			wan27,
			"Required for text-to-video, reference-to-video, and edit-video.",
		),
		optionalPrompt(
			"wan3.0-image-to-video",
			["wan3.0-image-to-video", "wan3.0-prime-image-to-video"],
			frames,
			source,
			wan30Image[source],
			"optional for image-to-video",
		),
	]),
	...sources.flatMap((source): ReviewedRule[] => [
		{
			id: `wan2.7-image-to-video-duration-${source}`,
			model: "wan2.7-image-to-video",
			operations: frames,
			source,
			schemaSha256: wan27,
			field: "duration",
			constructs: [],
			quote: "Image-to-video supports 2-15.",
			check: (value) =>
				Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 15
					? null
					: "must be an integer from 2 to 15",
			minimum: 2,
			maximum: 15,
		},
		{
			id: `gemini-omni-1.2-flash-last-frame-duration-${source}`,
			model: "gemini-omni-1.2-flash",
			operations: [flf],
			source,
			schemaSha256: gemini12[source],
			field: "duration",
			constructs: [],
			quote: "At most 10 when a last frame is provided.",
			check: (value) =>
				typeof value === "number" && value > 10 ? "must be at most 10 with a last frame" : null,
			maximum: 10,
		},
	]),
	// G8b: reference mode's durations. Veo Official's three-image clause names `generation_type:
	// "reference"`, which veo3.1-lite-official does not take; Wan 2.7 states its own range.
	...sources.flatMap((source): ReviewedRule[] => [
		{
			id: `veo3.1-official-reference-duration-${source}`,
			model: "veo3.1-fast-official",
			models: ["veo3.1-fast-official", "veo3.1-quality-official"],
			operations: [r2v],
			source,
			schemaSha256: veoOfficial,
			field: "duration",
			constructs: [],
			quote: '`generation_type: "reference"` with three `image_urls` supports 8 seconds only.',
			check: listed([8]),
			values: [8],
		},
		{
			id: `wan2.7-reference-to-video-duration-${source}`,
			model: "wan2.7-reference-to-video",
			operations: [r2v],
			source,
			schemaSha256: wan27,
			field: "duration",
			constructs: [],
			quote: "Reference-to-video supports 2-10.",
			check: (value) =>
				Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 10
					? null
					: "must be an integer from 2 to 10",
			minimum: 2,
			maximum: 10,
		},
	]),
	// G8: Flux 3's shared `image_urls` states each frame ID's count; the role notes type the slots.
	...(
		[
			["flux-3/image-to-video", ff, 1, "provide exactly 1 image for flux-3/image-to-video"],
			[
				"flux-3/first-last-frame-to-video",
				flf,
				2,
				"exactly 2 ordered images for flux-3/first-last-frame-to-video",
			],
		] as const
	).flatMap(([model, operation, items, quote]) =>
		sources.map(
			(source): ReviewedRule => ({
				id: `${model}-image-urls-${source}`,
				model,
				operations: [operation],
				source,
				schemaSha256: flux3,
				field: "image_urls",
				constructs: [],
				quote,
				check: (value) =>
					Array.isArray(value) && value.length === items
						? null
						: `must hold exactly ${items} image${items === 1 ? "" : "s"}`,
				items,
			}),
		),
	),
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
/** G8: the same keys read for the frame modes, which send `image_urls` and no other media. */
const frameFields = {
	applies: true,
	reason: "Siluet sends only the fields the frame mode takes.",
};
const framePriority = {
	applies: true,
	reason: "With image_urls and no other media, the request selects image mode.",
};
const frameMedia = (reason: string) => ({ applies: false, reason });
/** G8b: the same keys read for reference mode, which sends `reference_image_urls` alone. */
const referenceFields = {
	applies: true,
	reason: "Siluet sends only the fields reference mode takes.",
};
const referencePriority = {
	applies: true,
	reason: "With reference_image_urls and no video_url, the request selects reference mode.",
};
const referenceMedia = (reason: string) => ({ applies: false, reason });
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
	...(
		[
			["ltx-2.5-fast", ltxFast],
			["ltx-2.5-pro", "d2971b4708dbf60f5dae1c8805c5b8f6794f1bfaad2b44499fea6168b35b7fe2"],
		] as const
	).map(
		([model, schemaSha256]): ConstructDisposition => ({
			id: `${model}-server-validation-frames`,
			models: [model],
			source: "catalog",
			schemaSha256,
			construct: "x-server-validation",
			operations: frames,
			effects: {
				unsupported_fields: frameFields,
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
				mode_priority: framePriority,
				audio_duration: frameMedia("It constrains audio_url, which the frame modes never send."),
			},
		}),
	),
	{
		id: "gemini-omni-1.2-flash-server-validation-frames",
		models: ["gemini-omni-1.2-flash"],
		source: "catalog",
		schemaSha256: gemini12.catalog,
		construct: "x-server-validation",
		operations: frames,
		effects: {
			unsupported_fields: frameFields,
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
			mode_priority: framePriority,
			video_duration: frameMedia("It constrains input videos, which the frame modes never send."),
		},
	},
	{
		id: "kling-4.0-flash-server-validation-frames",
		models: ["kling-4.0-flash"],
		source: "catalog",
		schemaSha256: klingFlash.catalog,
		construct: "x-server-validation",
		operations: [ff],
		effects: {
			unsupported_fields: frameFields,
			billing_duration: {
				applies: true,
				reason:
					"The key speaks only of input video; image mode bills its duration, as billing.parameters.billed_seconds says.",
				quote: "duration without video input",
			},
			mode_priority: framePriority,
			image_count: frameMedia("It constrains reference generation, which image mode never sends."),
			reference_assets: frameMedia("It constrains references, which image mode never sends."),
			video_duration: frameMedia("It constrains input videos, which image mode never sends."),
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
	{
		id: "gemini-omni-1.2-flash-server-validation-references",
		models: ["gemini-omni-1.2-flash"],
		source: "catalog",
		schemaSha256: gemini12.catalog,
		construct: "x-server-validation",
		operations: [r2v],
		effects: {
			unsupported_fields: referenceFields,
			empty_values: {
				applies: true,
				reason: "Siluet never sends an empty value or an empty reference list.",
				quote: "Empty arrays and empty strings are treated as omitted.",
			},
			billing_duration: {
				applies: true,
				reason: "Billing follows the requested duration.",
				quote: "Generation bills the requested duration.",
			},
			mode_priority: referencePriority,
			video_duration: referenceMedia(
				"It constrains input videos, which reference mode as Siluet sends it never carries.",
			),
		},
	},
	{
		id: "kling-4.0-flash-server-validation-references",
		models: ["kling-4.0-flash"],
		source: "catalog",
		schemaSha256: klingFlash.catalog,
		construct: "x-server-validation",
		operations: [r2v],
		effects: {
			unsupported_fields: referenceFields,
			billing_duration: {
				applies: true,
				reason:
					"Siluet sends no input video, so reference mode bills its duration, as billing.parameters.billed_seconds says.",
				quote: "duration without video input",
			},
			mode_priority: referencePriority,
			image_count: {
				applies: true,
				reason: "Siluet sends at most 10 reference images and no start frame, within its total.",
				quote: "start frame and reference_image_urls together must total at most 10 images",
			},
			reference_assets: {
				applies: true,
				reason: "Siluet sends at most 10 reference images and no other material, within 15.",
				quote: "must total at most 15 assets",
			},
			video_duration: referenceMedia(
				"It constrains input videos, which reference mode as Siluet sends it never carries.",
			),
		},
	},
];

/** Where a disposition's billing quote stands in its row's catalog entry, by disposition. */
export const dispositionBilling: Readonly<Record<string, readonly string[]>> = {
	"kling-4.0-flash-server-validation-text": ["parameters", "billed_seconds"],
	"kling-4.0-flash-server-validation-frames": ["parameters", "billed_seconds"],
	"kling-4.0-flash-server-validation-references": ["parameters", "billed_seconds"],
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
	...frameExclusions(),
];

/** G8: fields the frame modes do not take, each with the words that limit it to other modes. */
function frameExclusions(): ReviewedFieldExclusion[] {
	const on = (
		model: string,
		field: string,
		schemaSha256: string,
		quote: string,
		operations: readonly string[] = frames,
	) =>
		operations.map((operation) =>
			exclusion(model, field, schemaSha256, quote, undefined, operation),
		);
	return [
		...on(
			"kling-4.0",
			"aspect_ratio",
			"cc88ed1db96333ec4fe3061f3a4298184dd67bc6c6dc5f4866f23e8d78bbc276",
			"Unsupported for first/last-frame generation and editing.",
		),
		...on(
			"hailuo-03",
			"aspect_ratio",
			"3c1c62df8728e05689c50c207c8109bbd8584b13c36478bd3197d512294a66a9",
			"Image-to-video follows the first image.",
		),
		...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].flatMap((model) => [
			...on(model, "aspect_ratio", klingO3, "This field is ignored in `image-to-video`"),
			...on(model, "kling_elements", klingO3, "Only allowed in `reference-to-video`"),
		]),
		...on(
			"kling-2.6",
			"aspect_ratio",
			"82339f41b24cd31d5fe9bbe886f32ef3cc54c10e64ee27fc30038cef6bcf8208",
			"(text-to-video only)",
		),
		...["kling-3.0/pro", "kling-3.0/standard"].flatMap((model) =>
			on(
				model,
				"aspect_ratio",
				kling30,
				"when the input contains the first frame image, the aspect_ratio parameter will be ignored",
			),
		),
		...on(
			"h3-max",
			"aspect_ratio",
			"a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
			"Not accepted with image_urls.",
		),
		...on(
			"h3-max-turbo",
			"aspect_ratio",
			"40832515dde164fe9d0aaedc8023bf2e39d49ed89157bb4dfef55799ac7998f4",
			"Omit when image_urls contains images.",
		),
		...on(
			"vidu-q4",
			"aspect_ratio",
			"52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
			"Do not send this field for image-to-video.",
			[ff],
		),
		...on(
			"happy-horse",
			"aspect_ratio",
			happyHorse.catalog,
			"Output aspect ratio for text-to-video and reference-to-video",
			[ff],
		),
		...on("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling", [ff]),
		...on(
			"happy-horse-1.1",
			"aspect_ratio",
			"997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
			"Output aspect ratio for text-to-video and reference-to-video",
			[ff],
		),
		...on(
			"grok-imagine",
			"aspect_ratio",
			"7d69007ef4854eaebe8336f02dcc30451bbf25e243d9b93a8f19a3d6104cf8d1",
			"(text-to-video only)",
			[ff],
		),
		...on(
			"grok-imagine-video-1.5",
			"aspect_ratio",
			"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
			"Only for text and reference modes.",
			[ff],
		),
		...["kling-3.0-turbo/pro", "kling-3.0-turbo/standard"].flatMap((model) =>
			on(
				model,
				"aspect_ratio",
				"c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979",
				"Not supported when image_urls is provided.",
				[ff],
			),
		),
		...on(
			"kling-1.6/standard",
			"aspect_ratio",
			"6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804",
			"Standard image-to-video does not support aspect_ratio.",
			[ff],
		),
		...on(
			"pixverse-v6-max",
			"aspect_ratio",
			pixverse.catalog,
			"Text-to-video only. Image-to-video follows the image.",
			[ff],
		),
		...on(
			"kling-4.0-flash",
			"aspect_ratio",
			klingFlash.catalog,
			"Unsupported for image-to-video and editing.",
			[ff],
		),
		...on(
			"kling-4.0-flash",
			"kling_elements",
			klingFlash.catalog,
			"Supported in reference generation and editing.",
			[ff],
		),
		...on("hailuo-02-pro", "resolution", hailuo02, "(hailuo-02 image-to-video only)"),
		...on(
			"wan2.7-image-to-video",
			"audio_setting",
			wan27,
			"Optional audio setting for edit-video.",
		),
		// G8b: reference mode does not take the video-edit audio handling.
		...on("happy-horse", "audio_setting", happyHorse.catalog, "Video-edit audio handling", [r2v]),
		...on("wan2.7-reference-to-video", "audio_setting", wan27, "for edit-video", [r2v]),
	];
}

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
	// MAGI-2's schema reserves `auto` for image_urls mode; text-to-video names six ratios.
	{
		model: "magi-2",
		operation: "text-to-video",
		field: "aspect_ratio",
		schemaSha256: "8a3a835b0cd91613fbe07ab517339c62aea00a1c5521c7b95b3061e9289566b1",
		excludes: ["auto"],
		quote:
			"With `image_urls`, the video follows the aspect ratio of the first frame; leave this field empty or send `auto`.",
	},
	// G8: the frame modes send `auto`, which the schema or page names for them.
	...frames.map((operation) => ({
		model: "seedance-2.5-flash",
		operation,
		field: "aspect_ratio",
		schemaSha256: "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "Use auto when image_urls is provided",
	})),
	...frames.map((operation) => ({
		model: "seedance-2.5",
		operation,
		field: "aspect_ratio",
		schemaSha256: "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921",
		excludes: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		quote: "frame mode uses `aspect_ratio: auto`",
		page: {
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md",
			sha256: "9e40988d886523078b8698a1f7a408e43153684e8cf9f2799d684a8135a370b7",
		},
	})),
	// Two frames are `frame` mode; `reference` takes three images (G8b).
	...["veo3.1-fast", "veo3.1-quality"].map((model) => ({
		model,
		operation: flf,
		field: "generation_type",
		schemaSha256: veo,
		excludes: ["reference"],
		quote: "`frame`: Frame-to-video (two images).",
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
	// G8b: reference mode's own values. Grok's reference mode takes 480p and 720p; each Veo
	// reference key sends `generation_type: "reference"`, the three-image mode.
	{
		model: "grok-imagine-video-1.5",
		operation: r2v,
		field: "resolution",
		schemaSha256: "2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
		excludes: ["1080p"],
		quote: "Reference-to-video supports only 480p and 720p.",
	},
	{
		model: "veo3.1-fast",
		operation: r2v,
		field: "generation_type",
		schemaSha256: veo,
		excludes: ["frame"],
		quote: "`reference`: Reference image-to-video (three images).",
	},
	...["veo3.1-fast-official", "veo3.1-quality-official"].map((model) => ({
		model,
		operation: r2v,
		field: "generation_type",
		schemaSha256: veoOfficial,
		excludes: ["frame"],
		quote: "`reference`: requires exactly 3 `image_urls`",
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
