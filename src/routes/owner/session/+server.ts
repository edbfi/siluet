import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

/** The bearer's live session IDs. Nothing is issued. A tab also asks only to count as use. */
export const GET: RequestHandler = ({ locals }) => {
	const { sessionId, loginId } = locals.session ?? {};
	return json({ sessionId, loginId }, { headers: { "cache-control": "no-store" } });
};
