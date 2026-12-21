import { error } from "@sveltejs/kit";
import { pairMedia, parsePairReference } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, request }) => {
	const ref = parsePairReference(params);
	if (!ref) error(404, "The saved file is unavailable.");
	return pairMedia(locals.studio, params.jobId, ref.position, ref.revision, request);
};

export const HEAD = GET;
