import { json, type RequestEvent } from "@sveltejs/kit";
import { privateMediaResponse } from "../media/private-response";
import { ownerScope, scopeFor } from "../media-staging/http";
import { opaqueId } from "../media-staging/opaque-id";
import { parseMiniWav } from "./mini-wav";
import { parseFileRequest } from "./request";

export async function stagedPreview(event: RequestEvent) {
	const scope = scopeFor(event, event.params.draft);
	const handle = event.params.handle;
	if (!scope || !opaqueId(handle)) return new Response(null, { status: 404 });
	const lease = await event.locals.studio.stages.openPreview(scope, handle).catch(() => null);
	if (!lease) return new Response(null, { status: 404 });
	return privateMediaResponse(event.request, lease);
}

const statusFor = {
	busy: 503,
	closing: 503,
	unavailable: 503,
	stale: 409,
	cooldown: 409,
	limit: 413,
	invalid: 400,
	duplicate: 400,
	uploads: 400,
	"frame-shape": 400,
	"combined-media": 400,
} as const;

/**
 * Review or Queue one request with ordered staged files and public URLs: on the image routes an
 * edit, Seedream 5.5 or a derived Poyo.ai row; on the video routes a derived video request with a local frame, image reference or Mini WAV. Each route accepts only its own media.
 */
export async function fileAction(
	event: RequestEvent,
	operation: "review" | "submit",
	media: "image" | "video",
) {
	if (event.request.headers.get("content-type")?.split(";")[0] !== "application/json")
		return json({ error: "invalid" }, { status: 415 });
	const body = await event.request.json().catch(() => null);
	const scope = ownerScope(event);
	// Positions are answered only to the signed-in owner's session.
	if (!scope) return json({ error: "invalid" }, { status: 400 });
	const wav = media === "video" && parseMiniWav(body, operation);
	if (wav) {
		const result = await event.locals.studio.files.wav[operation](scope, wav);
		return json(result, { status: "error" in result ? statusFor[result.error] : 200 });
	}
	const parsed = parseFileRequest(body, operation);
	if (!parsed) return json({ error: "invalid" }, { status: 400 });
	if ("error" in parsed) return json(parsed, { status: statusFor[parsed.error] });
	if ("derivedVideoFile" in parsed !== (media === "video"))
		return json({ error: "invalid" }, { status: 400 });
	if (!parsed.files.every(({ stage }) => opaqueId(stage.draft)))
		return json({ error: "invalid" }, { status: 400 });
	const { files } = event.locals.studio;
	const result =
		"derivedVideoFile" in parsed
			? parsed.referenceFiles
				? await files.references[operation](scope, parsed)
				: await files.frames[operation](scope, parsed)
			: await files[operation](scope, parsed);
	return json(result, { status: "error" in result ? statusFor[result.error] : 200 });
}
