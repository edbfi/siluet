import type { FrameOperation } from "../../../../../src/lib/shared/media-catalog/frame-roles.ts";
import { type PriceForm, price } from "./billing.ts";

// H3 Max's frame operations (G8): text keeps its shipped rate. The formula's reference term reads
// tokens that are "zero outside reference mode", which the frame modes are, so the form prices
// `duration * resolution_credits_per_second[resolution]` and rests on that parameter text.
const h3MaxFrames = (operation: FrameOperation) =>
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

export const h3MaxFrameForms: readonly PriceForm[] = [
	h3MaxFrames("first-frame-to-video"),
	h3MaxFrames("first-and-last-frame-to-video"),
];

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
	["hailuo-2.3", first],
	["pixverse-v6-max", first],
	["kling-4.0", [...both, ...reference]],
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
	["veo3.1-fast-official", [...last, ...reference]],
	["veo3.1-quality-official", [...last, ...reference]],
	["seedance-2", last],
	// The declared and open-absent reference rows (G8b): reference mode bills as text does, with no
	// input video (`without_video`, the `generate` mode).
	["happy-horse", [...first, ...reference]],
	["happy-horse-1.1", [...first, ...reference]],
	["runway-gen-4.5", reference],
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

export function frameAndReferenceForms(textForms: readonly PriceForm[]) {
	return frameScoped.flatMap(([model, operations, sibling = model]) => {
		const text = textForms.find((form) => form.model === sibling && form.operation === undefined);
		if (!text) throw new Error(`${model} has no text-to-video form to price its frames.`);
		return operations.map((operation): PriceForm => ({ ...text, model, operation }));
	});
}

// A clip replaces 1.1's duration price with one flat price per tier.
export const omniClipForm: PriceForm = {
	model: "gemini-omni-1.1-flash",
	operation: "video-reference-to-video",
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
			{ fixed: "true", keys: ["false", "true"] },
			{
				wire: "resolution",
				keys: ["4k", "standard"],
				map: { "360p": "standard", "720p": "standard", "1080p": "standard", "4k": "4k" },
			},
		],
	},
	quote: "resolution_group",
};
