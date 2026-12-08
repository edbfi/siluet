// The image operations whose `n` the composer offers as Images (multi-output image sets spec,
// "Request and composer"). Images = 1 keeps the single-image Save contract; 2 and above save as
// an ordered set of independent images in delivery order. The page evidence for each entry sits
// with its fixtures (`providers/poyo/ideogram-set.fixture.ts`, `per-image-sets.fixture.ts`,
// `gpt-image-sets.fixture.ts`).
import type { QueueKey } from "./queue-row";

type CountKey = Extract<QueueKey<"text-to-image" | "reference-image-edit">, { provider: "poyo" }>;

export type ImageCount = {
	readonly key: CountKey;
	/** The documented maximum. The minimum and the default are 1. */
	readonly max: number;
};

const route = "POST /api/generate/submit" as const;

export const imageCounts: readonly ImageCount[] = [
	// `flux-3-klein.md:23, 45` (both modes): `n` is 1 through 4.
	{ key: { provider: "poyo", model: "flux-3-klein", route, operation: "text-to-image" }, max: 4 },
	{
		key: { provider: "poyo", model: "flux-3-klein-edit", route, operation: "reference-image-edit" },
		max: 4,
	},
	// `grok-imagine-image-2-0.md:18, 148–153`: one model ID for both, `n` is 1–4.
	{
		key: { provider: "poyo", model: "grok-imagine-image-2.0", route, operation: "text-to-image" },
		max: 4,
	},
	{
		key: {
			provider: "poyo",
			model: "grok-imagine-image-2.0",
			route,
			operation: "reference-image-edit",
		},
		max: 4,
	},
	// `ideogram-v4-5.md:29, 420–426`: `n` is 1–8 on both models.
	{ key: { provider: "poyo", model: "ideogram-v4.5", route, operation: "text-to-image" }, max: 8 },
	{
		key: {
			provider: "poyo",
			model: "ideogram-v4.5-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 8,
	},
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
	// `gpt-4o-image.md:143–151` and `gpt-image-1.5.md:148–156`: `n` is the enum 1–4 on both models
	// of each page. Their rates are fixed per request, so more than one image has no known price.
	{ key: { provider: "poyo", model: "gpt-4o-image", route, operation: "text-to-image" }, max: 4 },
	{
		key: { provider: "poyo", model: "gpt-4o-image", route, operation: "reference-image-edit" },
		max: 4,
	},
	{
		key: { provider: "poyo", model: "gpt-4o-image-edit", route, operation: "reference-image-edit" },
		max: 4,
	},
	{ key: { provider: "poyo", model: "gpt-image-1.5", route, operation: "text-to-image" }, max: 4 },
	{
		key: { provider: "poyo", model: "gpt-image-1.5", route, operation: "reference-image-edit" },
		max: 4,
	},
	{
		key: {
			provider: "poyo",
			model: "gpt-image-1.5-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 4,
	},
	// `kling-4-0-image.md:26, 45–46`: up to 9 independent images with `enable_sequential: false`,
	// which both rows send; 10 belongs to the series. Both save on the 8K profile (G13b).
	...(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
		key: { provider: "poyo" as const, model: "kling-4.0-image", route, operation },
		max: 9,
	})),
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
