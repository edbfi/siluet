// The queued Poyo.ai operations that carry no collected rate, each with where its price is
// decided (catalog engine spec, "Pricing"). Each quotes an unknown price with consent meanwhile.
import type { QueueOperation } from "../../../../src/lib/shared/media-catalog/queue-row.ts";

export type Disposition = {
	/** G7c (a maximum, a billed tier or an edit), G8, permanently unknown, or question 7. */
	readonly slice: "G7c" | "G8" | "permanent" | "question 7";
	readonly reason: string;
};

type Entry = Disposition & {
	readonly models: readonly string[];
	readonly operations: readonly QueueOperation[];
};

export const unpriced: readonly Entry[] = [
	{
		models: [
			"gpt-image-2.5-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.6-sunburst",
		],
		operations: ["text-to-image"],
		slice: "G7c",
		reason:
			"Its reserved price_table amount plus reference charges is the maximum charge, quoted as at most N credits.",
	},
	{
		models: ["gpt-image-2", "ideogram-v4.6", "minimax-h3-image"],
		operations: ["text-to-image"],
		slice: "G7c",
		reason: "Its billed tier follows the custom-size rules, not an enum the request sends.",
	},
	{
		models: [
			"flux-dev",
			"flux-schnell",
			"mai-image-2.6",
			"mai-image-2.6-flash",
			"mai-image-2.7",
			"mai-image-2.7-flash",
		],
		operations: ["text-to-image"],
		slice: "permanent",
		reason: "Usage fixes its billed quantity, so it has no exact price and no computable maximum.",
	},
	{
		models: [
			"flux-3-klein-edit",
			"gpt-4o-image",
			"gpt-4o-image-edit",
			"gpt-image-1.5",
			"gpt-image-1.5-edit",
			"gpt-image-2-edit",
			"grok-imagine-image-2.0",
			"grok-imagine-image-quality",
			"ideogram-v4.5-edit",
			"ideogram-v4.6-edit",
			"kling-4.0-image",
			"kling-o1-image-edit",
			"kling-o3-image-edit",
			"minimax-h3-image",
			"nano-banana-2-edit",
			"nano-banana-pro-edit",
			"seedream-4-edit",
			"seedream-4.5-edit",
			"seedream-5.0-lite-edit",
			"wan-2.7-image",
			"wan-2.7-image-pro",
		],
		operations: ["reference-image-edit"],
		slice: "G7c",
		reason:
			"Rates are keyed by model, so an edit needs an operation-scoped rate key and its reference count.",
	},
	{
		models: ["bria-rmbg-3.0"],
		operations: ["image-background-removal"],
		slice: "G7c",
		reason: "Rates are keyed by model, so background removal needs an operation-scoped rate key.",
	},
	{
		models: [
			"flux-dev",
			"mai-image-2.6",
			"mai-image-2.6-flash",
			"mai-image-2.7",
			"mai-image-2.7-flash",
		],
		operations: ["reference-image-edit"],
		slice: "permanent",
		reason: "Usage fixes its billed quantity, so it has no exact price and no computable maximum.",
	},
	{
		models: ["gpt-image-2.6-fixed"],
		operations: ["text-to-image"],
		slice: "question 7",
		reason: "Its resolution is disputed between the catalog and the OpenAPI schema.",
	},
];

/** The named disposition of a queued operation without a rate, if it has one. */
export function unpricedFor(model: string, operation: QueueOperation): Disposition | undefined {
	return unpriced.find(
		(entry) => entry.models.includes(model) && entry.operations.includes(operation),
	);
}
