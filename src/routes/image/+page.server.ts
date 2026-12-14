import { poyoLayerAdmission } from "#lib/server/providers/poyo/layer-admission.ts";
import { loadStudioPricingFeeds } from "#lib/server/services/pricing/studio-feeds.ts";
import { imagePrefill } from "#lib/server/services/prompts/image-prefill.ts";
import { loadRunAgain } from "#lib/server/services/prompts/run-again.ts";
import { reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import {
	poyoImageComposer,
	queueRows,
	toapisImageComposer,
} from "#lib/shared/media-catalog/image-queue.ts";
import { queueImageRows, reviewOnlyImageRows } from "#lib/shared/media-catalog/picker.ts";
import { tabulate } from "#lib/shared/media-catalog/projection-tables.ts";
import type { PageServerLoad } from "./$types";

const positionedLayer = poyoLayerAdmission()?.row;
const layerChoices = positionedLayer
	? [{ provider: positionedLayer.key.provider, model: positionedLayer.key.model }]
	: [];

// Pack once per process; the browser expands these projections before mounting the composer.
// Guidance follows the same row order, including the optional layer operation last.
const guidance = tabulate(
	[...queueRows, ...(positionedLayer ? [positionedLayer] : [])].map(reviewGuidance),
	{
		columns: true,
		tables: [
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
		],
	},
);
const imageComposer = Buffer.from(
	Bun.gzipSync(
		JSON.stringify({ poyoImageComposer, toapisImageComposer, positionedLayer, guidance }),
		{ level: 8 },
	),
).toString("base64");
const imageChoices = [
	...queueImageRows.map(({ provider, model }) => ({ provider, model })),
	...layerChoices,
];

export const load: PageServerLoad = async ({ locals, url }) => {
	const pricingNowMs = Date.now();
	const [availability, pricingFeeds, cleaning, refusals, saved] = await Promise.all([
		locals.studio.providers.imageAvailability(),
		loadStudioPricingFeeds(pricingNowMs),
		// An unreadable setting leaves the mode unknown; preparation and Review refuse on the server.
		locals.studio.cleaning.read().catch(() => null),
		// Poyo.ai models the current key was refused for, which Review shows with their date.
		locals.studio.refusals.current("poyo"),
		loadRunAgain(locals.studio, "image", url.searchParams),
	]);
	const prefill =
		saved &&
		("draft" in saved
			? {
					...imagePrefill(saved.draft, saved.prompt, availability.eligibleProviders[0] ?? null),
					revision: saved.revision,
					startupId: locals.studio.startupId,
					sessionId: locals.session?.sessionId,
				}
			: saved);
	return {
		...availability,
		pricingFeeds,
		pricingNowMs,
		cleaning,
		refusals,
		...(prefill && { prefill }),
		imageComposer,
		queueImageRows: imageChoices,
		reviewOnlyImageRows: positionedLayer
			? reviewOnlyImageRows.filter(({ model }) => model !== positionedLayer.key.model)
			: reviewOnlyImageRows,
	};
};
