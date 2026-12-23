import {
	happyWanInputs,
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { happyHorsePromptLimit } from "../../../../../shared/video-studio/prompt-limit";
import { omniClipPins } from "../../omni-clips";
import { kling4Rules } from "./kling4";
import {
	kling25Default,
	kling25Description,
	kling25Input,
	kling25Model,
	kling25Ratios,
} from "./kling25";
import { klingSubjectRules } from "./kling30-subjects";
import {
	ff,
	flf,
	flux3,
	frames,
	gemini12,
	happyHorse,
	happyHorse11,
	kling45Schemas,
	klingFlash,
	ltxFast,
	museVideo2,
	pixverse,
	pixverseV7,
	r2v,
	seedance2,
	seedance2Mini,
	sources,
	text,
	veoImageModels,
	veoOfficial,
	veoOfficialModels,
	wan27,
	wan30Image,
} from "./schemas";

// G7's reviewed readings of the Poyo.ai text-to-video schemas: construct-less rules that type a
// prose duration, cross-field rules shared by the composer and the validator, the text-mode reading
// of `x-server-validation`, and the narrowings that drop a field or value from text-to-video. Each
// binds its schema's SHA-256 and names its models and operation, so a sibling on the same hash or
// a later slice's operation is untouched.

const listed =
	(values: readonly number[]) =>
	(value: unknown): string | null =>
		values.includes(value as number) ? null : `must be one of ${values.join(", ")}`;

const ltxLong = [12, 14, 16, 18, 20];
/** LTX 2.5 Fast: at most 10 s at 1440p or 4k, or at 48 or 50 fps; the composer disables the rest. */
export function ltxDurationProblem(body: Body) {
	const long = typeof body.duration === "number" && body.duration > 10;
	if (!long) return null;
	if (body.resolution === "1440p" || body.resolution === "4k")
		return "duration must be at most 10 at 1440p or 4k";
	if (body.fps === 48 || body.fps === 50) return "duration must be at most 10 at 48 or 50 fps";
	return null;
}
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
	...kling4Rules,
	...klingSubjectRules,
	...sources.map(
		(source): ReviewedRule => ({
			id: `${kling25Model}-text-ratio-${source}`,
			model: kling25Model,
			operations: text,
			source,
			schemaSha256: kling25Input,
			field: "aspect_ratio",
			constructs: [],
			quote: kling25Description,
			values: kling25Ratios,
			preselect: kling25Default,
			check: (value) =>
				typeof value === "string" && kling25Ratios.includes(value)
					? null
					: "must be one of 16:9, 9:16 or 1:1",
		}),
	),
	{
		id: "muse-opening-ratio",
		model: "muse-video-2",
		operations: [ff],
		source: "catalog",
		schemaSha256: museVideo2,
		field: "aspect_ratio",
		constructs: [],
		quote:
			"omit when supplying image_urls, reference_video_urls, or video_url to follow the closest supported ratio of the input media.",
		check: () => null,
		optional: [ff],
	},
	...sources.flatMap((source): ReviewedRule[] => [
		{
			id: `happywan-generation-duration-${source}`,
			model: "happywan",
			models: poyoHappyWanModels,
			operations: happyWanOperations,
			source,
			schemaSha256: happyWanInputs[source],
			field: "duration",
			constructs: ["anyOf"],
			quote:
				"Output length in whole seconds from 2 to 45 (default `5`) for text-to-video, image-to-video, reference-to-video, and video extension.",
			minimum: 2,
			maximum: 45,
			check: (value) =>
				typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 45
					? null
					: "must be 2–45 whole seconds",
		},
		optionalPrompt(
			"happywan",
			poyoHappyWanModels,
			[...frames, "reference-to-video"],
			source,
			happyWanInputs[source],
			"Required for text-to-video, video editing, and video extension.",
		),
	]),

	...(
		[
			["", veoOfficialModels, text],
			["pair-", veoImageModels, [flf]],
		] as const
	).flatMap(([prefix, models, operations]) =>
		sources.map(
			(source): ReviewedRule => ({
				id: `veo3.1-official-${prefix}duration-${source}`,
				model: "veo3.1-fast-official",
				models,
				operations,
				source,
				schemaSha256: veoOfficial,
				field: "duration",
				constructs: [],
				quote: "Generation models support 4, 6, or 8 seconds.",
				check: listed([4, 6, 8]),
				values: [4, 6, 8],
			}),
		),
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
	// Neither schema states a default and Poyo.ai does not explain Auto. Offer Auto as a
	// choice and keep the square start these text keys had before it was offered.
	...(
		[
			["seedance-2-fast", seedance2],
			["seedance-2-mini", seedance2Mini],
		] as const
	).flatMap(([model, schemaSha256]) =>
		sources.map(
			(source): ReviewedRule => ({
				id: `${model}-text-ratio-${source}`,
				model,
				operations: text,
				source,
				schemaSha256,
				field: "aspect_ratio",
				constructs: [],
				quote: "Optional output video aspect ratio.",
				preselect: "1:1",
				check: () => null,
			}),
		),
	),
	// Frame modes keep the same start (decisions, "Seedance 2 frame Auto on Poyo.ai").
	...(
		[
			["seedance-2", seedance2, [ff]],
			["seedance-2-fast", seedance2, frames],
			["seedance-2-mini", seedance2Mini, frames],
		] as const
	).flatMap(([model, schemaSha256, operations]) =>
		sources.map(
			(source): ReviewedRule => ({
				id: `${model}-frame-ratio-${source}`,
				model,
				operations: [...operations],
				source,
				schemaSha256,
				field: "aspect_ratio",
				constructs: [],
				quote: "Optional output video aspect ratio.",
				preselect: "1:1",
				check: () => null,
			}),
		),
	),
	...sources.map(
		(source): ReviewedRule => ({
			id: `happy-horse-prompt-${source}`,
			model: "happy-horse",
			operations: [...text, ff, r2v],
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
			"kling-4.5-preview",
			["kling-4.5-preview"],
			frames,
			source,
			kling45Schemas[source],
			"optional for image-to-video",
		),
		optionalPrompt(
			"pixverse-v7",
			["pixverse-v7"],
			[ff],
			source,
			source === "catalog"
				? pixverseV7
				: "1803a9af9a85a9f8d8f645dc6f1a989601942263b70e652b7c2ff7243ff88a86",
			"optional for image-to-video",
		),
		optionalPrompt(
			"happy-horse",
			["happy-horse"],
			[ff],
			source,
			happyHorse[source],
			"Optional for image-to-video.",
		),
		optionalPrompt(
			"happy-horse-1.1",
			["happy-horse-1.1"],
			[ff],
			source,
			happyHorse11,
			"Optional for image-to-video.",
		),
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
			models: veoImageModels,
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
	// Omni clips: Siluet cannot measure a public link, so Review states the length and Poyo.ai
	// checks it. The schema still checks the count and each link.
	...(
		[
			["gemini-omni-1.1-flash", "duration from 3 to 10 seconds"],
			["gemini-omni-1.2-flash", "each at most 15 seconds long"],
		] as const
	).flatMap(([model, quote]) =>
		sources.map(
			(source): ReviewedRule => ({
				id: `${model}-clip-duration-${source}`,
				model,
				operations: [r2v],
				source,
				schemaSha256: omniClipPins[model][source],
				field: "reference_video_urls",
				constructs: ["x-video-duration-seconds"],
				quote,
				check: () => null,
			}),
		),
	),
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
