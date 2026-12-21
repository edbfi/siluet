import { error } from "@sveltejs/kit";
import { capturedPositions } from "#lib/server/services/gallery/original-status.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = async ({ locals, params, request }) => {
	const image = await locals.studio.gallery.get(params.jobId);
	if (!image) {
		const pair = await locals.studio.gallery.pairDetail?.(params.jobId, request.signal, true);
		if (!pair?.gallery) error(404, "This item is no longer in Gallery.");
		return { pair: { jobId: params.jobId, ...pair.gallery } };
	}
	const captured =
		image.set && image.set.saved < image.set.requested
			? capturedPositions(await locals.studio.gallery.originals([image.jobId]))
			: undefined;
	return { image, captured };
};
