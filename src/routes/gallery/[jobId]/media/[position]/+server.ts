import { error } from "@sveltejs/kit";
import { savedMedia } from "#lib/server/services/gallery/media-route.ts";
import { parseMediaPosition } from "#lib/shared/gallery/positioned-layers.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, url, request }) => {
	const position = parseMediaPosition(params.position);
	if (position === null) error(404, "The saved file is unavailable.");
	return savedMedia(locals.studio, params.jobId, url, request, position);
};

export const HEAD = GET;
