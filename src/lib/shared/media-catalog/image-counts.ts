// The image operations whose `n` the composer offers as Images (multi-output image sets spec,
// "Request and composer"). Images = 1 keeps the single-image Save contract; 2 and above save as
// an ordered set of independent images in delivery order. The page evidence for each entry sits
// with its fixtures (`providers/poyo/ideogram-set.fixture.ts`).
import type { QueueKey } from "./queue-row";

type CountKey = Extract<QueueKey<"text-to-image" | "reference-image-edit">, { provider: "poyo" }>;

export type ImageCount = {
	readonly key: CountKey;
	/** The documented maximum. The minimum and the default are 1. */
	readonly max: number;
};

const route = "POST /api/generate/submit";

export const imageCounts: readonly ImageCount[] = [
	// `ideogram-v4-6.md:37` and `ideogram-v4-6-edit.md:52`: `n` is 1–8.
	{ key: { provider: "poyo", model: "ideogram-v4.6", route, operation: "text-to-image" }, max: 8 },
	{
		key: {
			provider: "poyo",
			model: "ideogram-v4.6-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 8,
	},
];

/** The Images admission of an exact operation, or undefined when it queues one image. */
export function imageCountFor(key: {
	readonly provider?: string;
	readonly model?: string;
	readonly route?: string;
	readonly operation?: string | null;
}) {
	return imageCounts.find(
		(entry) =>
			entry.key.provider === key.provider &&
			entry.key.model === key.model &&
			(key.route === undefined || entry.key.route === key.route) &&
			entry.key.operation === key.operation,
	);
}

/** The composer's Images field on a row that offers it: `n`, a whole number from 1. */
export function imagesField<Field extends { readonly wire: string; readonly kind: string }>(row: {
	readonly fields: readonly Field[];
}) {
	return row.fields.find((field) => field.wire === "n" && field.kind === "integer");
}
