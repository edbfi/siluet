// The image operations whose `n` the composer offers as Images (multi-output image sets spec,
// "Request and composer"). Images = 1 keeps the single-image Save contract; 2 and above save as
// an ordered set of independent images in delivery order. The page evidence for each entry sits
// with its fixtures (`providers/poyo/ideogram-set.fixture.ts`, `per-image-sets.fixture.ts`,
// `gpt-image-sets.fixture.ts`, `kling-images.fixture.ts`, `seedream-sets.fixture.ts`,
// `kling-o-images.fixture.ts`, `wan-image-sets.fixture.ts`, `kling-series.fixture.ts`, and ToAPIs'
// `providers/toapis/image-sets.fixture.ts`).
import type { QueueKey } from "./queue-row";

type CountKey = QueueKey<"text-to-image" | "reference-image-edit" | "sequential-image-set">;

export type ImageCount = {
	readonly key: CountKey;
	/** The documented maximum. */
	readonly max: number;
	/** The documented minimum, which is also where Images starts; 1 unless stated. */
	readonly min?: number;
	/**
	 * A documented bound on references plus images together, where the page states one. It counts
	 * the `image_urls` references only: "The total of `image_urls` plus `n`" (`seedream-4.md:26`).
	 */
	readonly total?: number;
	/**
	 * A refund the `n` text documents without a count binding to read it: "partial" where credits
	 * are "partially refunded if the final number of generated images is smaller".
	 */
	readonly refund?: "partial";
	/**
	 * "position" where the result places each image at its request position: H3 Image's
	 * `image_index`, "the zero-based index of the original request" (`minimax-h3-image/
	 * generation.md:165`). Otherwise the result's order is its delivery order.
	 */
	readonly order?: "position";
};

const route = "POST /api/generate/submit" as const;
const toapisRoute = "POST /v1/images/generations" as const;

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
	// `seedream-4.md:25–26`: "`n` supports `1-15`" and "The total of `image_urls` plus `n` must not
	// exceed `15`". The text row sends no `image_urls`; the edit takes 1–10. `:189–191`: credits
	// "are pre-deducted based on this count and partially refunded if the final number of
	// generated images is smaller".
	{
		key: { provider: "poyo", model: "seedream-4", route, operation: "text-to-image" },
		max: 15,
		refund: "partial",
	},
	{
		key: { provider: "poyo", model: "seedream-4-edit", route, operation: "reference-image-edit" },
		max: 15,
		total: 15,
		refund: "partial",
	},
	// `seedream-4-5.md:314–317`: "Number of images to generate (1-6)", maximum 6. The catalog's
	// 1–15 is question 8, so 7–15 stay unoffered.
	{ key: { provider: "poyo", model: "seedream-4.5", route, operation: "text-to-image" }, max: 6 },
	{
		key: {
			provider: "poyo",
			model: "seedream-4.5-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 6,
	},
	// `seedream-5-0-lite.md:317–320`: "Number of images to generate (1-15)". With up to 10
	// references (`:7`), it states no combined rule.
	{
		key: { provider: "poyo", model: "seedream-5.0-lite", route, operation: "text-to-image" },
		max: 15,
	},
	{
		key: {
			provider: "poyo",
			model: "seedream-5.0-lite-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 15,
	},
	// `kling-o1.md:29` and `kling-o3.md:30`: `n` is 1–9 on all three models. Their rates are per
	// request by tier while the model pages say "per image", so more than one image has no known
	// price.
	{
		key: {
			provider: "poyo",
			model: "kling-o1-image-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 9,
	},
	{ key: { provider: "poyo", model: "kling-o3-image", route, operation: "text-to-image" }, max: 9 },
	{
		key: {
			provider: "poyo",
			model: "kling-o3-image-edit",
			route,
			operation: "reference-image-edit",
		},
		max: 9,
	},
	// `wan-2-7-image.md:32` and `wan-2-7-image-pro.md:32`: `n` is 1–4, one model ID each for text
	// and edit. Their rates are fixed per request while the schema says "charged by image count",
	// so more than one image has no known price.
	...(["wan-2.7-image", "wan-2.7-image-pro"] as const).flatMap((model) =>
		(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
			key: { provider: "poyo" as const, model, route, operation },
			max: 4,
		})),
	),
	// `kling-4-0-image.md:45–46`: "`true` generates a coherent image series of `n` images, returned
	// in order", and "When `enable_sequential` is `true`: 2–10, default 4". Images starts on 2, a
	// reviewed spending-safety exception to the documented default (multi-output image sets spec,
	// open question 2). The series saves on the 8K profile (G13b, S9).
	{
		key: { provider: "poyo", model: "kling-4.0-image", route, operation: "sequential-image-set" },
		min: 2,
		max: 10,
	},
	// ToAPIs (multi-output image sets spec, T2): top-level `n` only. `minimax-h3-image/
	// generation.md:37`: "range 1-10 (defaults to `1` when omitted …). The actual number of
	// successful images may be lower than requested." Each image keeps its request position (:165).
	...(["text-to-image", "reference-image-edit"] as const).map(
		(operation): ImageCount => ({
			key: { provider: "toapis", model: "minimax-h3-image", route: toapisRoute, operation },
			max: 10,
			order: "position",
		}),
	),
	// `gpt-image-2.6-official.md:95`: "Generates 1 to 4 images per request", for both IDs; `n` must
	// be 1 only for SVG, which Siluet does not offer.
	...(["gpt-image-2.6-flare-official", "gpt-image-2.6-sunburst-official"] as const).flatMap(
		(model) =>
			(["text-to-image", "reference-image-edit"] as const).map(
				(operation): ImageCount => ({
					key: { provider: "toapis", model, route: toapisRoute, operation },
					max: 4,
				}),
			),
	),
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

/** The composer's Images field on a row that offers it: `n`, a whole number from its minimum. */
export function imagesField<Field extends { readonly wire: string; readonly kind: string }>(row: {
	readonly fields: readonly Field[];
}) {
	return row.fields.find((field) => field.wire === "n" && field.kind === "integer");
}
