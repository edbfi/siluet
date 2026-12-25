import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = ({ locals, params }) => {
	if (!locals.session) error(401);
	return json({ code: locals.studio.media.createCode(params.id, locals.session.digest) });
};
