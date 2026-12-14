import { json, type RequestEvent } from "@sveltejs/kit";
import { parseMediaPosition } from "../../../shared/gallery/positioned-layers";
import { ScratchFull } from "../media-staging/scratch";
import { checkMediaOrigin } from "./media-route";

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
	try {
		// Waiting for the copy slot, hashing twice and syncing can exceed Bun's 10 s idle limit.
		platform?.server.timeout(request, 120);
		const result = await gallery.exportOriginal(params.jobId, request.signal, position);
		return result ? json(result) : new Response(null, { status: 404 });
	} catch (cause) {
		const full =
			cause instanceof ScratchFull ||
			(cause instanceof Error &&
				"code" in cause &&
				(cause.code === "ENOSPC" || cause.code === "EDQUOT"));
		return new Response(null, { status: full ? 507 : 503 });
	}
}
