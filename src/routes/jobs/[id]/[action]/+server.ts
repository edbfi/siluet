import { refuse } from "#lib/server/jobs/refused.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = ({ locals, params }) =>
	locals.studio.jobs
		.act(params.id, params.action)
		.then(() => new Response(null, { status: 204 }), refuse);
