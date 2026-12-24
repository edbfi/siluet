import { error } from "@sveltejs/kit";
import { layerFileName, mediaFileName } from "../../../shared/gallery/file-name";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { mediaHeaders } from "../../http/security-headers";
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

export function parsePairReference({ position, revision }: { position: string; revision: string }) {
	if ((position !== "1" && position !== "2") || !/^[a-f0-9]{32}$/.test(revision)) return null;
	return { position: position === "1" ? 1 : 2, revision } as const;
}

// Only the guarded fixture supplies a pair reader. Never fall back to ordinary media.
export async function pairMedia(
	{
		gallery,
		origin,
	}: { gallery: Pick<ReturnType<typeof createGallery>, "openPairMedia">; origin: URL },
	id: string,
	position: number,
	revision: string,
	request: Request,
) {
	if (request.method !== "GET" && request.method !== "HEAD") error(405, "Use GET or HEAD.");
	const url = new URL(request.url);
	if (url.origin !== origin.origin) error(403, "Open the saved media from Gallery.");
	checkMediaOrigin(origin, request);
	const header = request.headers.get("x-siluet-revision");
	if (header !== null && header !== revision) error(404, "The saved file is unavailable.");
	const opened = await gallery
		.openPairMedia?.(id, position, revision, request.method === "HEAD", request.signal)
		.catch(() => error(503, "The saved file could not be read."));
	if (!opened) error(404, "The saved file is unavailable.");
	const filename = mediaFileName(
		id,
		opened.kind === "video" ? "video/mp4" : "image/jpeg",
		opened.kind === "video" ? 1 : 2,
	);
	switch (opened.kind) {
		case "video": {
			const response = await videoResponse(
				request,
				url,
				opened.video,
				filename,
				opened.guard,
			).catch(() => error(503, "The saved file could not be read."));
			// A bodyless response has no pull to check access after closing the descriptor.
			if (!response.body && !opened.guard.enabled()) error(404, "The saved file is unavailable.");
			return response;
		}
		case "head":
			if (!opened.guard.enabled()) error(404, "The saved file is unavailable.");
			return imageHead(opened.image, url, filename);
		case "image":
			return imageResponse(opened.image, url, filename, opened.guard);
	}
}

export async function thumbnailResponse(
	{ gallery, origin }: { gallery: ReturnType<typeof createGallery>; origin: URL },
	id: string,
	request: Request,
	frame?: string,
) {
	checkMediaOrigin(origin, request);
	const retained = request.headers.get("x-siluet-revision");
	const head = request.method === "HEAD";
	if (frame !== undefined) {
		if (new URL(request.url).origin !== origin.origin)
			error(403, "Open the saved media from Gallery.");
		if (retained !== null && retained !== frame) error(404, "The saved image is unavailable.");
	}
	const read =
		frame === undefined
			? gallery.thumbnail(id, request.signal, retained)
			: gallery.pairThumbnail?.(id, frame, head, request.signal, retained);
	const result = await read?.catch(() => error(503, "Preview unavailable."));
	if (!result) error(404, "The saved image is unavailable.");
	const { revision, bytes } = result;
	const headers = { ...mediaHeaders("image"), "x-siluet-revision": revision };
	if (frame !== undefined && head)
		return new Response(null, { headers: { ...headers, "Content-Type": "image/webp" } });
	if (!bytes) return new Response(null, { status: 204, headers });
	return new Response(bytes, {
		headers: {
			...headers,
			"Content-Type": "image/webp",
			"Content-Length": String(bytes.length),
		},
	});
}
