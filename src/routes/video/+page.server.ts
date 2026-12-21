import { loadRunAgain } from "#lib/server/services/prompts/run-again.ts";
import { videoPrefill } from "#lib/server/services/prompts/video-prefill.ts";
import { prepareVideoComposer } from "#lib/server/services/video-studio/composer.ts";
import * as videoQueue from "#lib/shared/media-catalog/video-queue.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ url, locals }) => {
	const offlinePair = false;
	const composer = prepareVideoComposer(videoQueue, url.searchParams.get("model"));
	const saved = await loadRunAgain(locals.studio, "video", url.searchParams);
	const prefill =
		saved &&
		("draft" in saved
			? {
					...videoPrefill(
						saved.draft,
						saved.prompt,
						composer.flashEditAvailable || composer.localFlashMp4Qualified,
						undefined,
						offlinePair,
					),
					revision: saved.revision,
					startupId: locals.studio.startupId,
					sessionId: locals.session?.sessionId,
				}
			: saved);
	const provider =
		prefill && "model" in prefill ? (prefill.derived ?? prefill.model)?.provider : null;
	const disconnected =
		provider &&
		!(await locals.studio.providers.statuses()).some(
			(status) => status.id === provider && status.state === "connected",
		)
			? provider
			: null;
	return {
		// A local frame's preparation mode (G8c). An unreadable setting leaves it unknown; preparation
		// and Review refuse on the server.
		cleaning: await locals.studio.cleaning.read().catch(() => null),
		...composer,
		offlinePair,
		...(prefill && { prefill, disconnected }),
	};
};
