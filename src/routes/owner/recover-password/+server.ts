import type { RequestHandler } from "./$types";

export const POST: RequestHandler = ({ locals, request }) =>
	locals.browserSessions.recoverPassword(request);
