// The image operations whose `n` the composer offers as Images (multi-output image sets spec,
// "Request and composer"). Images = 1 keeps the single-image Save contract; 2 and above save as
// an ordered set of independent images in delivery order. The page evidence for each entry sits
// with its fixtures (`providers/poyo/ideogram-set.fixture.ts`, `per-image-sets.fixture.ts`,
// `gpt-image-sets.fixture.ts`, `kling-images.fixture.ts`, `seedream-sets.fixture.ts`,
// `kling-o-images.fixture.ts`, `wan-image-sets.fixture.ts`, `kling-series.fixture.ts`, and ToAPIs'
// `providers/toapis/image-sets.fixture.ts` and `sequential-sets.fixture.ts`).
import type { QueueKey } from "./queue-row";

type CountKey = QueueKey<
	"text-to-image" | "reference-image-edit" | "sequential-image-set" | "localized-mask-image-edit"
>;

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
	 * A refund the page documents without a count binding to read it: "partial" where credits are
	 * "partially refunded if the final number of generated images is smaller", and "undelivered"
	 * where settlement counts only the images delivered and refunds the rest. Review's set line
	 * (`derived-review.ts`) reads both for any provider. The ToAPIs quote (`derived-estimate.ts`)
	 * reads "undelivered" and gives more than one image `count-unestimated`: no local estimate,
	 * never that billing is undocumented.
	 */
	readonly refund?: "partial" | "undelivered";
	/**
	 * "position" where the result places each image at its request position: H3 Image's
	 * `image_index`, "the zero-based index of the original request" (`minimax-h3-image/
	 * generation.md:165`). Otherwise the result's order is its delivery order.
	 */
	readonly order?: "position";
};

/** The draft needs bounds and settlement. The key and delivery order stay in the registry. */
export type ImageCountRule = Pick<ImageCount, "min" | "max" | "total" | "refund">;

const route = "POST /api/generate/submit" as const;
const toapisRoute = "POST /v1/images/generations" as const;
const text = "text-to-image";
const edit = "reference-image-edit";
type Operation = CountKey["operation"];

/** Wan 2.7 shares the same size presets across both S7 modes. */
export const isWanImage = (key: QueueKey) =>
	key.provider === "poyo" &&
	key.route === route &&
	(key.model === "wan-2.7-image" || key.model === "wan-2.7-image-pro") &&
	(key.operation === text || key.operation === edit);

// Each provider uses one route for these operations.
const poyo = (
	model: string,
	operation: Operation,
	max: number,
	more?: Omit<ImageCount, "key" | "max">,
): ImageCount => ({ key: { provider: "poyo", model, route, operation }, max, ...more });
const toapis = (
	model: string,
	operation: Operation,
	max: number,
	more?: Omit<ImageCount, "key" | "max">,
): ImageCount => ({
	key: { provider: "toapis", model, route: toapisRoute, operation },
	max,
	...more,
});

const buildImageCounts = (): readonly ImageCount[] => [
	// `flux-3-klein.md:31, 53` (both modes): `n` is 1 through 4.
	poyo("flux-3-klein", text, 4),
	poyo("flux-3-klein-edit", edit, 4),
	// `grok-imagine-image-2-0.md:18, 148–153`: one model ID for both, `n` is 1–4.
	poyo("grok-imagine-image-2.0", text, 4),
	poyo("grok-imagine-image-2.0", edit, 4),
	// `ideogram-v4-5.md:29, 420–426`: `n` is 1–8 on both models.
	poyo("ideogram-v4.5", text, 8),
	poyo("ideogram-v4.5-edit", edit, 8),
	// `ideogram-v4-6.md:37` and `ideogram-v4-6-edit.md:60`: `n` is 1–8.
	poyo("ideogram-v4.6", text, 8),
	poyo("ideogram-v4.6-edit", edit, 8),
	poyo("ideogram-v4.6-edit", "localized-mask-image-edit", 8),
	// `gpt-4o-image.md:143–151` and `gpt-image-1.5.md:148–156`: `n` is the enum 1–4 on both models
	// of each page. Their rates are fixed per request, so more than one image has no known price.
	poyo("gpt-4o-image", text, 4),
	poyo("gpt-4o-image", edit, 4),
	poyo("gpt-4o-image-edit", edit, 4),
	poyo("gpt-image-1.5", text, 4),
	poyo("gpt-image-1.5", edit, 4),
	poyo("gpt-image-1.5-edit", edit, 4),
	// `kling-4-0-image.md:34, 53–54`: up to 9 independent images with `enable_sequential: false`,
	// which both rows send; 10 belongs to the series. Both save on the 8K profile (G13b).
	poyo("kling-4.0-image", text, 9),
	poyo("kling-4.0-image", edit, 9),
	// `seedream-4.md:25–26`: "`n` supports `1-15`" and "The total of `image_urls` plus `n` must not
	// exceed `15`". The text row sends no `image_urls`; the edit takes 1–10. `:189–191`: credits
	// "are pre-deducted based on this count and partially refunded if the final number of
	// generated images is smaller".
	poyo("seedream-4", text, 15, { refund: "partial" }),
	poyo("seedream-4-edit", edit, 15, { total: 15, refund: "partial" }),
	// `seedream-4-5.md:314–317`: "Number of images to generate (1-6)", maximum 6. The catalog's
	// 1–15 is question 8, so 7–15 stay unoffered.
	poyo("seedream-4.5", text, 6),
	poyo("seedream-4.5-edit", edit, 6),
	// `seedream-5-0-lite.md:317–320`: "Number of images to generate (1-15)". With up to 10
	// references (`:7`), it states no combined rule.
	poyo("seedream-5.0-lite", text, 15),
	poyo("seedream-5.0-lite-edit", edit, 15),
	// `image-series/kling-o1.md:29` and `image-series/kling-o3.md:30`: all three models take
	// 1–9. Their rates are per request by tier while the model pages say "per image", so more than
	// one image has no known price.
	poyo("kling-o1-image-edit", edit, 9),
	poyo("kling-o3-image", text, 9),
	poyo("kling-o3-image-edit", edit, 9),
	// `wan-2-7-image.md:32` and `wan-2-7-image-pro.md:32`: `n` is 1–4, one model ID each for text
	// and edit. Their rates are fixed per request while the schema says "charged by image count",
	// so more than one image has no known price.
	poyo("wan-2.7-image", text, 4),
	poyo("wan-2.7-image", edit, 4),
	poyo("wan-2.7-image-pro", text, 4),
	poyo("wan-2.7-image-pro", edit, 4),
	// `kling-4-0-image.md:53–54`: "`true` generates a coherent image series of `n` images, returned
	// in order", and "When `enable_sequential` is `true`: 2–10, default 4". Images starts on 2, the
	// documented minimum, as every count starts on its minimum (owner decision, 2026-12-09). The
	// series saves on the 8K profile (G13b, S9).
	poyo("kling-4.0-image", "sequential-image-set", 10, { min: 2 }),
	// ToAPIs (multi-output image sets spec, T2): top-level `n` only. `minimax-h3-image/
	// generation.md:37`: "range 1-10 (defaults to `1` when omitted …). The actual number of
	// successful images may be lower than requested." Each image keeps its request position (:165).
	toapis("minimax-h3-image", text, 10, { order: "position" }),
	toapis("minimax-h3-image", edit, 10, { order: "position" }),
	// `gpt-image-2.6-official.md:95`: "Generates 1 to 4 images per request", for both IDs; `n` must
	// be 1 only for SVG, which Siluet does not offer.
	toapis("gpt-image-2.6-flare-official", text, 4),
	toapis("gpt-image-2.6-flare-official", edit, 4),
	toapis("gpt-image-2.6-sunburst-official", text, 4),
	toapis("gpt-image-2.6-sunburst-official", edit, 4),
	// `kling-image-4.0/generation.md:65`: `n` "Accepts an integer from `1` to `9` (default `1`)";
	// `:83` "1 to 9 images per request"; `:130–132` `result.data[].url` holds "up to `n` items"; and
	// `:98` settles on "the actual number of images successfully delivered" and refunds the rest. It
	// states no position, no `failed_images` and no order, so a set keeps delivery order.
	toapis("kling-image-4.0", text, 9, { refund: "undelivered" }),
	toapis("kling-image-4.0", edit, 9, { refund: "undelivered" }),
	// ToAPIs Seedream sequential sets (T3): N 2–15 with references + N ≤ 15; evidence in
	// `providers/toapis/sequential-sets.fixture.ts`.
	...["4-0", "4-5", "5-0", "5-0-lite"].map((version) =>
		toapis(`doubao-seedream-${version}`, "sequential-image-set", 15, { min: 2, total: 15 }),
	),
];

// The composer receives only each operation's count rule with its packed guidance.
export const imageCounts = /* @__PURE__ */ buildImageCounts();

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
