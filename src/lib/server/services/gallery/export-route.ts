import { json, type RequestEvent } from "@sveltejs/kit";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { parseMediaPosition } from "../../../shared/gallery/positioned-layers";
import { diskFull } from "../media-staging/disk-space";
import type { CaptureRef } from "./captured-original";
import type { createGallery } from "./gallery";
import { checkMediaOrigin } from "./media-route";
import { ExportLinkRefused } from "./original-export";

export async function exportOriginal({
	locals,
	params,
	url,
	request,
	platform,
}: RequestEvent<{ jobId: string; position?: string }>) {
	const { gallery, origin } = locals.studio;
	checkMediaOrigin(origin, request);
	if (url.search || request.body !== null) return new Response(null, { status: 400 });
	const position = params.position === undefined ? undefined : parseMediaPosition(params.position);
	if (position === null) return new Response(null, { status: 404 });
	return exportResponse(gallery, params.jobId, request, platform, position);
}

async function exportResponse(
	gallery: ReturnType<typeof createGallery>,
	id: string,
	request: Request,
	platform: RequestEvent["platform"],
	position?: SetPosition | CaptureRef,
) {
	try {
		// Waiting for the copy slot, hashing twice and syncing can exceed Bun's 10 s idle limit.
		platform?.server.timeout(request, 120);
		const result = await gallery.exportOriginal(id, request.signal, position);
		return result ? json(result) : new Response(null, { status: 404 });
	} catch (cause) {
		if (cause instanceof ExportLinkRefused) return new Response(null, { status: 501 });
		return new Response(null, { status: diskFull(cause) ? 507 : 503 });
	}
}

export async function deliverCapture(
	{ gallery, origin }: { gallery: ReturnType<typeof createGallery>; origin: URL },
	params: { jobId: string; position: string; revision: string },
	url: URL,
	request: Request,
	platform?: RequestEvent["platform"],
) {
	checkMediaOrigin(origin, request);
	if (url.search || request.headers.has("range") || request.body !== null)
		return new Response(null, { status: 400 });
	const { jobId, position, revision } = params;
	const parsed = parseMediaPosition(position);
	if (parsed === null || !/^[a-f0-9]{32}$/.test(revision))
		return new Response(null, { status: 404 });
	const ref = { position: parsed, revision };
	if (request.method === "POST") return exportResponse(gallery, jobId, request, platform, ref);
	if (request.method !== "GET") return new Response(null, { status: 405 });
	try {
		return (
			(await gallery.downloadCapture(jobId, ref, request.signal)) ??
			new Response(null, { status: 404 })
		);
	} catch {
		return new Response(null, { status: 503 });
	}
}
