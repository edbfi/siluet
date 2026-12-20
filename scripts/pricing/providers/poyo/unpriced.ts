// The queued Poyo.ai operations that carry no collected rate, each with why its price stays
// unknown (catalog engine spec, "Pricing"). Each quotes an unknown price with consent.
// Billing at https://github.com/PoyoAPI/poyo-devtools/blob/695a32515d1b52cfe63fbdee6c81f557e9e06205/artifacts/capability-catalog.json
// The 19 December re-pin leaves all collected rates and their basis digests unchanged.
import type { QueueOperation } from "../../../../src/lib/shared/media-catalog/queue-row.ts";

export type Disposition = {
	/**
	 * "until reviewed" means Poyo.ai lists a rate, but Siluet still needs to verify
	 * the operation's own rate key and test its estimates, as for MAGI-2 references.
	 * "until published" awaits usable provider pricing and "until its kind ships"
	 * awaits support for the billing formula.
	 */
	readonly slice:
		| "permanent"
		| "question 7"
		| "until published"
		| "until its kind ships"
		| "until reviewed";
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
		// `tiered` per second with `input_image_credits: 2` and per-second `resolution_credits`, and
		// no formula: nothing states how the reference images add to the per-second rate.
		models: ["grok-imagine-video-1.5"],
		operations: ["reference-to-video"],
		slice: "permanent",
		reason:
			"Its billing charges input image credits beside a per-second rate, and states no formula for how reference images add to it, so its price has no exact value.",
	},
	{
		// The catalog charges the same 14 credits per second as text generation.
		models: ["magi-2"],
		operations: ["reference-to-video"],
		slice: "until reviewed",
		reason:
			"Siluet hasn’t verified the price estimate for MAGI-2 videos made with reference images yet.",
	},
	{
		// `tiered` per image: the pinned catalog (695a325, sha256 c85036a9…) bills
		// `resolution_credits` {"1K": 4, "2K": 6, "4K": 10, "8K": 30}. Poyo.ai's model pricing, read
		// anonymously on 2026-12-18, says "4K: 9 credits ($0.045) per image" and "8K: 18 credits
		// ($0.090) per image" (https://poyo.ai/models/nano-banana-3/llms.txt lines 22–23, sha256
		// 9d23bc0a…; the page https://poyo.ai/models/nano-banana-3 agrees in its price row, the quoted
		// complete comparison table, sha256 8268de25…).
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
