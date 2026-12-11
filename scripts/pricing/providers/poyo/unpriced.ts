// The queued Poyo.ai operations that carry no collected rate, each with why its price stays
// unknown (catalog engine spec, "Pricing"). Each quotes an unknown price with consent.
// Billing at https://github.com/PoyoAPI/poyo-devtools/blob/c7d4ccd0d394cc2d9c4d089666cd567fb6b4b3f3/artifacts/capability-catalog.json
// (each queued entry unchanged since ec73207; c7d4ccd changes no entry 31c3c39 lists)
import type { QueueOperation } from "../../../../src/lib/shared/media-catalog/queue-row.ts";

export type Disposition = {
	/**
	 * Permanently unknown, question 7, unknown until Poyo.ai publishes a usable rate (G8b), or until
	 * Siluet ships the rate kind its billing fits.
	 */
	readonly slice: "permanent" | "question 7" | "until published" | "until its kind ships";
	readonly reason: string;
};

type Entry = Disposition & {
	readonly models: readonly string[];
	readonly operations: readonly QueueOperation[];
};

const mai = ["mai-image-2.6", "mai-image-2.6-flash", "mai-image-2.7", "mai-image-2.7-flash"];

export const unpriced: readonly Entry[] = [
	{
		// `dynamic`: "output_megapixels * number_of_images * 4" (0.48 for flux-schnell).
		models: ["flux-dev", "flux-schnell"],
		operations: ["text-to-image"],
		slice: "permanent",
		reason:
			"It bills the output's megapixels, and the request sends no size that fixes them, so it has no exact price and no computable maximum.",
	},
	{
		models: ["flux-dev"],
		operations: ["reference-image-edit"],
		slice: "permanent",
		reason:
			"It bills the output's megapixels, and the request sends no size that fixes them, so it has no exact price and no computable maximum.",
	},
	{
		// `token`: "(text_input_tokens * input + image_input_tokens * image_input + output_tokens *
		// output) / 1000000". The settlement reserves "a maximum based on size, prompt length, and
		// reference images" without a formula; 2.6's `estimated_output_credits` estimates output
		// tokens only. Their llms.txt pages, read 2026-11-30 (mai-image-2-6 at 3b240195…d5d6,
		// mai-image-2-7 at b9ae41f5…c736), publish only per-token rates.
		models: mai,
		operations: ["text-to-image", "reference-image-edit"],
		slice: "permanent",
		reason:
			"It bills tokens, and its reserve depends on the prompt's length by a rule Poyo.ai does not publish, so it has no exact price and no computable maximum.",
	},
	{
		// `token`: "... + max(0, reference_tokens - free_reference_tokens) *
		// reference_credits_per_1000_tokens / 1000", where reference_tokens is "Server-computed ...
		// never client supplied". No source publishes how Poyo.ai counts them.
		models: ["h3-max"],
		operations: ["reference-to-video"],
		slice: "until published",
		reason:
			"H3 Max bills reference tokens that Poyo.ai computes on its server and never takes from the request, so its price is unknown until Poyo.ai publishes a usable token formula or rate.",
	},
	{
		// The catalog and model page list the base rate and one input-image add-on.
		models: ["grok-imagine-video-1.5"],
		operations: ["first-frame-to-video"],
		slice: "until its kind ships",
		reason:
			"Poyo.ai charges for the starting image as well as each second of video. The total is unknown until Siluet can quote both charges together.",
	},
	{
		// `tiered` per second with `input_image_credits: 2` and per-second `resolution_credits`, and
		// no formula: nothing states how the reference images add to the per-second rate.
		models: ["grok-imagine-video-1.5"],
		operations: ["reference-to-video"],
		slice: "permanent",
		reason:
			"Its billing charges input image credits beside a per-second rate, and states no formula for how reference images add to it, so its price has no exact value.",
	},
	{
		// MAGI-2: `parameterized`, "duration * credits_per_second" with `credits_per_second: 14`.
		// Kling 3.0 Turbo: `dynamic`, "duration * 17" and "duration * 22" with `credits_per_unit`.
		// Each bills one rate per second with no resolution table, so neither a per-second table form
		// nor the resolution-keyed kinds have a table to read (2026-12-10).
		models: ["magi-2", "kling-3.0-turbo/standard", "kling-3.0-turbo/pro"],
		operations: ["text-to-video"],
		slice: "until its kind ships",
		reason:
			"Poyo.ai's catalog bills it at one rate per second of video, with no resolution table for Siluet to read, so its price is unknown.",
	},
	{
		// `tiered` per image: the pinned catalog (c7d4ccd, sha256 4dbd5702…) bills
		// `resolution_credits` {"1K": 4, "2K": 6, "4K": 10, "8K": 30}. Poyo.ai's model pricing, read
		// anonymously on 2026-12-10, says "4K: 9 credits ($0.045) per image" and "8K: 18 credits
		// ($0.090) per image" (https://poyo.ai/models/nano-banana-3/llms.txt lines 22–23, sha256
		// 9d23bc0a…; the page https://poyo.ai/models/nano-banana-3 agrees in its price row, the quoted
		// complete comparison table, sha256 47a10c1b…).
		// 1K and 2K agree. A disputed rate is never quoted, so both modes stay unknown.
		models: ["nano-banana-3"],
		operations: ["text-to-image", "reference-image-edit"],
		slice: "until published",
		reason:
			"Poyo.ai's catalog bills its 4K at 10 credits and its 8K at 30, but its model page says 9 and 18, so its price is unknown until Poyo.ai reconciles them.",
	},
	{
		models: ["gpt-image-2.6-fixed"],
		operations: ["text-to-image"],
		slice: "question 7",
		reason:
			"Its price_table[resolution] reads a resolution the catalog lists and the closed OpenAPI input omits, and Siluet sends none.",
	},
];

/** The named disposition of a queued operation without a rate, if it has one. */
export function unpricedFor(model: string, operation: QueueOperation): Disposition | undefined {
	return unpriced.find(
		(entry) => entry.models.includes(model) && entry.operations.includes(operation),
	);
}
