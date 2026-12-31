import type { RequestHandler } from "./$types";

/** Lock now, for every browser. Their sessions go on, so the password is enough afterwards. */
export const POST: RequestHandler = ({ locals }) => {
	locals.door.lock();
	return new Response(null, { status: 204 });
};
