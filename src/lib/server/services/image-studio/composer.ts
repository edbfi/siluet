import { reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import { referenceRequirement } from "#lib/shared/image-studio/derived-review.ts";
import { referenceCap } from "#lib/shared/image-studio/references.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import { imageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import { seedreamChoices } from "#lib/shared/image-studio/seedream.ts";
import type * as imageQueue from "#lib/shared/media-catalog/image-queue.ts";
import {
	modelGroups,
	queueImageRows,
	reviewOnlyImageRows,
} from "#lib/shared/media-catalog/picker.ts";
import { poyoLayerRow as positionedLayer } from "#lib/shared/media-catalog/poyo-layer.ts";
import { tabulate } from "#lib/shared/media-catalog/projection-tables.ts";
import {
	releasedImageModels,
	releasedImageOperations,
} from "#lib/shared/media-catalog/registry.ts";

/** Pack once per process before the browser mounts the composer. */
export function prepareImageComposer({
	queueRows,
	poyoImageComposer,
	toapisImageComposer,
}: typeof imageQueue) {
	// Queue rows include the layer operation last.
	// Released operations bind no D4 wording and need only a filtering index in registry order.
	const guidance = tabulate(
		[
			...queueRows.map((row) => {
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
				"colorPreference",
				"samePath",
				"gallery",
				"fileLimits",
				"reference",
				"access",
				"d4",
				"d4Notes",
				"priceNotes",
				"groundingNote",
				"safetyNote",
				"jpegDefault",
				"promptNote",
				"held8k",
				"autoSize",
				"unenhancedNote",
				"help",
				"imageCount",
				"setOrder",
				"setTransfer",
				"setRefund",
				"setEstimate",
				"autoWithReferences",
				"groundingChoices",
				"setSizes",
				"singleSizes",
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
				review: imageReviewGuidance,
				seedreamRequirement: referenceRequirement({ min: 1, max: referenceCap }),
				guidance,
			}),
			{ level: 8 },
		),
	).toString("base64");

	return {
		seedreamChoices,
		imageComposer,
		modelGroups: modelGroups(
			"image",
			releasedImageModels.map((model) => ({ label: model.family, routes: [model] })),
			queueImageRows.map(({ provider, model }) => ({ provider, model })),
			reviewOnlyImageRows,
		),
		reviewOnlyImageRows,
	};
}
