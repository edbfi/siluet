import { json, type RequestEvent } from "@sveltejs/kit";
import { parseMediaPosition } from "../../../shared/gallery/positioned-layers";
import { diskFull } from "../media-staging/disk-space";
import type { createGallery } from "./gallery";
import { checkMediaOrigin, parsePairReference } from "./media-route";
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
	return exportResponse(request, platform, () =>
		gallery.exportOriginal(params.jobId, request.signal, position),
	);
}

export async function exportPairMedia({
	locals,
	params,
	url,
	request,
	platform,
}: RequestEvent<{ jobId: string; position: string; revision: string }>) {
	const { gallery, origin } = locals.studio;
	checkMediaOrigin(origin, request);
	if (url.search || request.headers.has("range") || request.body !== null)
		return new Response(null, { status: 400 });
	const ref = parsePairReference(params);
	if (!ref) return new Response(null, { status: 404 });
	return exportResponse(request, platform, () =>
		gallery.exportPairMedia?.(params.jobId, request.signal, ref),
	);
}

async function exportResponse(
	request: Request,
	platform: RequestEvent["platform"],
	copy: () => Promise<{ path: string } | null> | undefined,
) {
	try {
		// Waiting for the copy slot, hashing twice and syncing can exceed Bun's 10 s idle limit.
		platform?.server.timeout(request, 120);
		const result = await copy();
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
	if (request.method === "POST")
		return exportResponse(request, platform, () =>
			gallery.exportOriginal(jobId, request.signal, ref),
		);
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
