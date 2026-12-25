import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, params, request }) => {
	const { studio, session } = locals;
	const response = session && (await studio.media.reply(request, params.id, session.digest));
	return response || error(404, "This file is not available.");
};
