import { error } from "@sveltejs/kit";
import { refuse } from "#lib/server/refused.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, params, request }) => {
	const { studio, session, onBytes } = locals;
	const response =
		session &&
		(await studio.media.reply(request, params.id, session.digest, onBytes).catch(refuse));
	return response || error(404, "This file is not available.");
};
