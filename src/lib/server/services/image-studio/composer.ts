import { poyoLayerAdmission } from "#lib/server/providers/poyo/layer-admission.ts";
import { reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import type * as imageQueue from "#lib/shared/media-catalog/image-queue.ts";
import { queueImageRows, reviewOnlyImageRows } from "#lib/shared/media-catalog/picker.ts";
import { tabulate } from "#lib/shared/media-catalog/projection-tables.ts";
import { releasedImageOperations } from "#lib/shared/media-catalog/registry.ts";

/** Pack once per process before the browser mounts the composer. */
export function prepareImageComposer({
	queueRows,
	poyoImageComposer,
	toapisImageComposer,
}: typeof imageQueue) {
	const positionedLayer = poyoLayerAdmission()?.row;
	const layerChoices = positionedLayer
		? [{ provider: positionedLayer.key.provider, model: positionedLayer.key.model }]
		: [];

	// Keep derived guidance in Queue order, including the optional layer operation last.
	// Released operations bind no D4 wording and need only a filtering index in registry order.
	const rows = [...queueRows, ...(positionedLayer ? [positionedLayer] : [])];
	const guidance = tabulate(
		[
			...rows.map((row) => {
				const notes = reviewGuidance(row);
				return { ...notes, filtering: imageReviewFiltering(row.d4, row.key.provider, notes.d4) };
			}),
			...releasedImageOperations.map(({ key, evidence }) => ({
				filtering: imageReviewFiltering(evidence, key.provider),
			})),
		],
		{
			columns: true,
			tables: [
				"filtering",
				"samePath",
				"gallery",
				"fileLimits",
				"reference",
				"access",
				"d4",
				"d4Notes",
				"priceNotes",
				"groundingNote",
				"promptNote",
				"held8k",
				"autoSize",
				"unenhancedNote",
				"help",
				"setOrder",
				"setTransfer",
				"setRefund",
				"setEstimate",
				"sizing",
				"groundingChoices",
				"setSizes",
				"fixedSize",
				"defaults",
				"tiers",
				"pixelLimit",
			],
		},
	);
	const imageComposer = Buffer.from(
		Bun.gzipSync(
			JSON.stringify({
				poyoImageComposer,
				toapisImageComposer,
				positionedLayer,
				guidance,
			}),
			{ level: 8 },
		),
	).toString("base64");
	const imageChoices = [
		...queueImageRows.map(({ provider, model }) => ({ provider, model })),
		...layerChoices,
	];

	return {
		imageComposer,
		queueImageRows: imageChoices,
		reviewOnlyImageRows: positionedLayer
			? reviewOnlyImageRows.filter(({ model }) => model !== positionedLayer.key.model)
			: reviewOnlyImageRows,
	};
}
