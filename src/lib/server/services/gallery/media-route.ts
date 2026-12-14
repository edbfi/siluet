import { error } from "@sveltejs/kit";
import { layerFileName, mediaFileName } from "../../../shared/gallery/file-name";
import type { SetPosition } from "../../../shared/gallery/image-set";
import type { createGallery } from "./gallery";
import { imageHead, imageResponse } from "./image-response";
import { videoResponse } from "./video-response";

export function checkMediaOrigin(origin: URL, request: Request) {
	const from = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	if (
		(from !== null && from !== origin.origin) ||
		(site !== null && !["same-origin", "none"].includes(site))
	)
		error(403, "Open the saved media from Gallery.");
}

export async function savedMedia(
	{ gallery, origin }: { gallery: ReturnType<typeof createGallery>; origin: URL },
	jobId: string,
	url: URL,
	request: Request,
	position?: SetPosition,
) {
	checkMediaOrigin(origin, request);
	const abort = (cause: unknown): never => {
		if (request.signal.aborted) error(503, "The request ended before the file was read.");
		throw cause;
	};
	const head = request.method === "HEAD";
	if (position === undefined) {
		const revision = request.headers.get("x-siluet-revision");
		const video = await gallery.openVideo(jobId, head, revision, request.signal).catch(abort);
		if (video) return videoResponse(request, url, video, mediaFileName(jobId, "video/mp4"));
		if (revision !== null) error(404, "The saved file is unavailable.");
	}
	const series = position !== undefined && (await gallery.series(jobId));
	const filename = ({ mime, positioned }: { mime: string; positioned?: true }) =>
		positioned
			? layerFileName(jobId, mime, position ?? 1)
			: mediaFileName(jobId, mime, position, series);
	if (head) {
		const image = await gallery.headImage(jobId, request.signal, position).catch(abort);
		if (!image) error(404, "The saved file is unavailable.");
		return imageHead(image, url, filename(image));
	}
	const image = await gallery.openImage(jobId, request.signal, position).catch(abort);
	if (!image) error(404, "The saved file is unavailable.");
	return imageResponse(image, url, filename(image));
}
