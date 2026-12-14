import { deliverCapture } from "#lib/server/services/gallery/export-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, url, request, platform }) =>
	deliverCapture(locals.studio, params, url, request, platform);
export const POST = GET;
