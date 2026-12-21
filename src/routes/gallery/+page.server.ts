import { mergeTiles } from "#lib/server/services/gallery/pair-tiles.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, request }) => {
	const { gallery } = locals.studio;
	const ordinary = await gallery.list();
	const pairs = await gallery.pairTiles?.(request.signal);
	return {
		images: mergeTiles(ordinary, pairs),
		pending: !!pairs && !!(await gallery.pendingPairRemoval?.(request.signal)),
	};
};
