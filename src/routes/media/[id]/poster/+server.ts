import { refuse } from "#lib/server/jobs/refused.ts";
import type { RequestHandler } from "./$types";

/** Takes a still that the page made from a video, since the server cannot read video. */
export const PUT: RequestHandler = async ({ locals, params, request }) => {
	const image = Buffer.from(await request.arrayBuffer());
	return locals.studio.gallery
		.setPoster(params.id, image)
		.then(() => new Response(null, { status: 204 }), refuse);
};
