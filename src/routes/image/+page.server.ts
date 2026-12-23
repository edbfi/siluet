import { prepareImageComposer } from "#lib/server/services/image-studio/composer.ts";
import { loadStudioPricingFeeds } from "#lib/server/services/pricing/studio-feeds.ts";
import { imagePrefill } from "#lib/server/services/prompts/image-prefill.ts";
import { nanoPrefill } from "#lib/server/services/prompts/nano-prefill.ts";
import { loadRunAgain } from "#lib/server/services/prompts/run-again.ts";
import * as imageQueue from "#lib/shared/media-catalog/image-queue.ts";
import type { PageServerLoad } from "./$types";

const imageComposerData = prepareImageComposer(imageQueue);

export const load: PageServerLoad = async ({ locals, url }) => {
	const pricingNowMs = Date.now();
	const [availability, pricingFeeds, cleaning, refusals, saved] = await Promise.all([
		locals.studio.providers.imageAvailability(),
		loadStudioPricingFeeds(pricingNowMs),
		// An unreadable setting leaves the mode unknown; preparation and Review refuse on the server.
		locals.studio.cleaning.read().catch(() => null),
		// Poyo.ai models the current key was refused for, which Review shows with their date.
		locals.studio.refusals.current("poyo"),
		url.searchParams.has("continue")
			? nanoPrefill(locals.studio, url.searchParams)
			: loadRunAgain(locals.studio, "image", url.searchParams),
	]);
	let prefill:
		| (Partial<ReturnType<typeof imagePrefill>> & {
				message: string;
				revision?: number;
				blankSettings?: boolean;
		  })
		| null = null;
	if (saved && "draft" in saved) {
		const restored = imagePrefill(
			saved.draft,
			saved.prompt,
			availability.eligibleProviders[0] ?? null,
			saved.elements,
			saved.continued,
		);
		prefill = { ...restored, revision: saved.revision };
	} else prefill = saved;
	return {
		...availability,
		pricingFeeds,
		pricingNowMs,
		cleaning,
		refusals,
		...(prefill && {
			prefill: {
				...prefill,
				...("revision" in prefill && {
					startupId: locals.studio.startupId,
					sessionId: locals.session?.sessionId,
				}),
			},
		}),
		...imageComposerData,
	};
};
