import { error } from "@sveltejs/kit";
import { mediaHeaders } from "#lib/server/http/security-headers.ts";
import { checkMediaOrigin } from "#lib/server/services/gallery/media-route.ts";
import { diskFull } from "#lib/server/services/media-staging/disk-space.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, params, request }) => {
	const { gallery, origin } = locals.studio;
	checkMediaOrigin(origin, request);
	const poster = await gallery.poster(params.jobId);
	if (!poster) error(404, "No video preview.");
	return new Response(poster, {
		headers: {
			...mediaHeaders("image"),
			"Content-Type": "image/webp",
			"Content-Length": String(poster.length),
		},
	});
};

export const POST: RequestHandler = async ({ locals, params, request }) => {
	const { gallery, origin } = locals.studio;
	checkMediaOrigin(origin, request);
	const revision = request.headers.get("x-siluet-revision") ?? "";
	const mime = request.headers.get("content-type");
	if (!/^[a-f0-9]{64}$/.test(revision) || !mime) error(400, "Missing video revision or format.");
	// The ordinary request reader caps the body at 512 KiB, including chunked uploads.
	const bytes = Buffer.from(await request.arrayBuffer());
	const saved = await gallery
		.savePoster(params.jobId, revision, mime, bytes, request.signal)
		.catch((cause) => {
			if (request.signal.aborted) error(503, "Preview interrupted.");
			if (diskFull(cause)) error(507, "Insufficient space for a preview.");
			throw cause;
		});
	if (saved === null) error(422, "Invalid preview frame.");
	if (!saved) error(409, "The video changed or a preview already exists.");
	return new Response(null, { status: 204 });
};
