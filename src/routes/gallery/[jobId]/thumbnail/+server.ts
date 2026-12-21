import { thumbnailResponse } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, request }) =>
	thumbnailResponse(locals.studio, params.jobId, request);
