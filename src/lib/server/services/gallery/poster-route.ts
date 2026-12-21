import { error } from "@sveltejs/kit";
import { mediaHeaders } from "../../http/security-headers";
import { diskFull } from "../media-staging/disk-space";
import { ordinaryRequest } from "../owner/request-limit";
import type { createGallery } from "./gallery";
import { checkMediaOrigin } from "./media-route";

export async function posterResponse(
	{ gallery, origin }: { gallery: ReturnType<typeof createGallery>; origin: URL },
	id: string,
	request: Request,
	video?: string,
) {
	checkMediaOrigin(origin, request);
	const { signal } = request;
	const header = request.headers.get("x-siluet-revision");
	if (video !== undefined) {
		if (new URL(request.url).origin !== origin.origin)
			error(403, "Open the saved media from Gallery.");
		if (!gallery.pairPosterEnabled()) error(404, "No video preview.");
	}
	if (request.method !== "POST") {
		if (video !== undefined && header !== null && header !== video) error(404, "No video preview.");
		const poster =
			video === undefined
				? await gallery.poster(id)
				: await gallery
						.pairPoster?.(id, video, signal)
						.catch(() => error(503, "Preview unavailable."));
		if (!poster) error(404, "No video preview.");
		return new Response(poster, {
			headers: {
				...mediaHeaders("image"),
				...(video === undefined ? {} : { "x-siluet-revision": video }),
				"Content-Type": "image/webp",
				"Content-Length": String(poster.length),
			},
		});
	}
	const mime = request.headers.get("content-type");
	if (!mime || !header || (video === undefined ? !/^[a-f0-9]{64}$/.test(header) : header !== video))
		error(400, "Missing video revision or format.");
	if (video !== undefined && mime !== "image/jpeg" && mime !== "image/webp")
		error(400, "Invalid preview format.");
	const bounded = video === undefined ? request : await ordinaryRequest(request);
	if (!bounded) {
		if (signal.aborted) error(503, "Preview interrupted.");
		error(413, "Preview too large.");
	}
	const bytes = Buffer.from(await bounded.arrayBuffer());
	const save =
		video === undefined
			? gallery.savePoster(id, header, mime, bytes, signal)
			: gallery.savePairPoster?.(id, video, mime, bytes, signal);
	const saved = await save?.catch((cause) => {
		if (signal.aborted) error(503, "Preview interrupted.");
		if (diskFull(cause)) error(507, "Insufficient space for a preview.");
		if (video !== undefined) error(503, "Preview unavailable.");
		throw cause;
	});
	if (saved === "unavailable" || saved === undefined) error(404, "No video preview.");
	if (saved === null) error(422, "Invalid preview frame.");
	if (!saved) error(409, "The video changed or a preview already exists.");
	return new Response(null, { status: 204 });
}
