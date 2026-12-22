import type { ConstructDisposition } from "../../../../../shared/media-catalog/schema";
import {
	ff,
	flf,
	frames,
	gemini12,
	kling4Schemas,
	klingFlash,
	klingGeneration,
	ltxFast,
	r2v,
	text,
} from "./schemas";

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
/** G8b: reference images select reference mode even with a Kling 4.0 start and subjects. */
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
	...klingGeneration.map((operation): ConstructDisposition => {
		const frame = operation === ff || operation === flf;
		const refs = operation === r2v;
		return {
			id: `kling-4.0-server-validation-${operation}`,
			models: ["kling-4.0"],
			source: "catalog",
			schemaSha256: kling4Schemas.catalog,
			construct: "x-server-validation",
			operations: [operation],
			effects: {
				unsupported_fields: frame ? frameFields : refs ? referenceFields : unsupported,
				mode_priority: frame ? framePriority : refs ? referencePriority : priority,
				dynamic_range: {
					applies: true,
					reason: "Siluet sends SDR only.",
					quote: "Case-insensitive sdr or hdr",
				},
				billing_duration: {
					applies: true,
					reason: "No video input or editing. Bill only the requested duration.",
					quote: "duration without video input",
				},
				multi_prompt: media("Siluet sends a single prompt without shots."),
				video_duration: media("Siluet sends no source, subject or reference videos."),
				image_count:
					frame || refs
						? {
								applies: true,
								reason: refs
									? "The optional start and ordinary references total at most ten images."
									: "Only the start counts. No references.",
								quote: "must total at most 10 images",
							}
						: media("Text mode has no images."),
				reference_assets:
					frame || refs
						? {
								applies: true,
								reason: refs
									? "Count the optional start, each reference and each image subject once, up to 15 assets."
									: "Only the start counts. No references or subjects.",
								quote: "must total at most 15 assets",
							}
						: media("Text mode has no assets."),
			},
		};
	}),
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
			mode_priority: {
				applies: true,
				reason:
					"With reference images or clips and no video_url, the request selects reference mode.",
			},
			video_duration: {
				applies: true,
				reason: "Review states the clip limit. Siluet cannot measure a public link.",
				quote: "each must be at most 15 real seconds",
			},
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
	...Object.fromEntries(
		klingGeneration.map((operation) => [
			`kling-4.0-server-validation-${operation}`,
			["parameters", "billed_seconds"],
		]),
	),
	"kling-4.0-flash-server-validation-text": ["parameters", "billed_seconds"],
	"kling-4.0-flash-server-validation-frames": ["parameters", "billed_seconds"],
	"kling-4.0-flash-server-validation-references": ["parameters", "billed_seconds"],
};
