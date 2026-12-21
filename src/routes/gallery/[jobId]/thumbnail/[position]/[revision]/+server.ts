import { error } from "@sveltejs/kit";
import { parsePairReference, thumbnailResponse } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, request }) => {
	const ref = parsePairReference(params);
	if (ref?.position !== 2) error(404, "The saved image is unavailable.");
	return thumbnailResponse(locals.studio, params.jobId, request, ref.revision);
};

export const HEAD = GET;
