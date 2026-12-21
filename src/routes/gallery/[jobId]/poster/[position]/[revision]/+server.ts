import { error } from "@sveltejs/kit";
import { parsePairReference } from "#lib/server/services/gallery/media-route.ts";
import { posterResponse } from "#lib/server/services/gallery/poster-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, request }) => {
	const ref = parsePairReference(params);
	if (ref?.position !== 1) error(404, "No video preview.");
	return posterResponse(locals.studio, params.jobId, request, ref.revision);
};

export const POST = GET;
