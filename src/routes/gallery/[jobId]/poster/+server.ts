import { posterResponse } from "#lib/server/services/gallery/poster-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, request }) =>
	posterResponse(locals.studio, params.jobId, request);

export const POST = GET;
