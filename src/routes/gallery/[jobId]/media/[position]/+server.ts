import { error } from "@sveltejs/kit";
import { savedMedia } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals, params, url, request }) => {
	const { position } = params;
	if (position !== "1" && position !== "2") error(404, "The saved file is unavailable.");
	return savedMedia(locals.studio, params.jobId, url, request, position === "1" ? 1 : 2);
};

export const HEAD = GET;
