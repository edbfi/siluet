import { error } from "@sveltejs/kit";
import { mediaHeaders } from "#lib/server/http/security-headers.ts";
import { checkMediaOrigin } from "#lib/server/services/gallery/media-route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, params, request }) => {
	const { gallery, origin } = locals.studio;
	checkMediaOrigin(origin, request);
	const result = await gallery
		.thumbnail(params.jobId, request.signal, request.headers.get("x-siluet-revision"))
		.catch(() => error(503, "Preview unavailable."));
	if (!result) error(404, "The saved image is unavailable.");
	const { revision, bytes } = result;
	const headers = { ...mediaHeaders("image"), "x-siluet-revision": revision };
	if (!bytes) return new Response(null, { status: 204, headers });
	return new Response(bytes, {
		headers: {
			...headers,
			"Content-Type": "image/webp",
			"Content-Length": String(bytes.length),
		},
	});
};
