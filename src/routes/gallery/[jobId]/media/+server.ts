import { savedMedia } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, url, request }) =>
	savedMedia(locals.studio, params.jobId, url, request);

export const HEAD = GET;
