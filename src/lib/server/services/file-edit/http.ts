import { json, type RequestEvent } from "@sveltejs/kit";
import { isRecord } from "../../providers/connection-check";
import { privateMediaResponse } from "../media/private-response";
import { ownerScope, scopeFor } from "../media-staging/http";
import { opaqueId } from "../media-staging/opaque-id";
import { readDraft } from "../queue/draft-http";
import { type FileScope, parseComposer } from "./draft-review";
import { parseLocalMp4 } from "./local-mp4";
import { parseMiniMp4 } from "./mini-mp4";
import { parseMiniWav } from "./mini-wav";
import { localExtensionQualified } from "./mp4-qualification";
import { projectPending } from "./pending";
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
	"dispatch-full": 503,
	closing: 503,
	unavailable: 503,
	"signing-key": 503,
	access: 409,
	stale: 409,
	changed: 409,
	cooldown: 409,
	limit: 413,
	invalid: 400,
	duplicate: 400,
	uploads: 400,
	"frame-shape": 400,
	"combined-media": 400,
} as const;

/**
 * Review or Queue a request with ordered staged files and public URLs. Image routes accept
 * edits, Seedream 5.5 and derived Poyo.ai rows. Video routes accept a local frame, an image
 * reference, a Mini WAV or a local source clip.
 */
export async function fileAction(
	event: RequestEvent,
	operation: "review" | "submit",
	media: "image" | "video",
	extensionQualified = localExtensionQualified,
) {
	if (event.request.headers.get("content-type")?.split(";")[0] !== "application/json")
		return json({ error: "invalid" }, { status: 415 });
	const value = await readDraft(event.request, media);
	const owner = ownerScope(event);
	// Positions are answered only to the signed-in owner's session.
	if (!owner || !isRecord(value)) return json({ error: "invalid" }, { status: 400 });
	const { batch, ...body } = value;
	const scope: FileScope = owner;
	if ("batch" in value) {
		const editor = parseComposer(
			batch,
			operation,
			media === "image" ? body.operationKey : undefined,
		);
		if (!editor?.attachments.length) return json({ error: "invalid" }, { status: 400 });
		scope.batch = editor;
		// An incomplete draft invalidates its old Review. Submit checks exact replay first.
		if (operation === "review") {
			const queue = media === "image" ? event.locals.studio.queue : event.locals.studio.videoQueue;
			const error = await queue.observe(scope.owner, { ...editor, session: scope.session });
			if (error) return json({ error }, { status: statusFor[error] });
		}
	}
	// Extension can wait for a measured Review. Never accept whenReady on submit.
	if (isRecord(body.operationKey) && body.operationKey.operation === "video-extension") {
		if (
			!extensionQualified ||
			media !== "video" ||
			!scope.batch ||
			"ratioChosen" in body ||
			(operation === "review" && !projectPending(body, scope))
		)
			return json({ error: "invalid" }, { status: 400 });
		const result = await event.locals.studio.files.extension[operation](scope, body);
		return json(result, { status: "error" in result ? statusFor[result.error] : 200 });
	}
	if (operation === "review" && !projectPending(body, scope))
		return json({ error: "invalid" }, { status: 400 });
	if (operation === "submit" && "whenReady" in body) {
		if (typeof body.whenReady !== "string" || body.whenReady.length > 8192)
			return json({ error: "invalid" }, { status: 400 });
		scope.whenReady = body.whenReady;
		delete body.whenReady;
	}
	const mp4 = media === "video" && parseLocalMp4(body, operation);
	if (mp4) {
		const result = await event.locals.studio.files.mp4[operation](scope, mp4);
		return json(result, { status: "error" in result ? statusFor[result.error] : 200 });
	}
	const mini = media === "video" && parseMiniMp4(body, operation);
	if (mini) {
		const result = await event.locals.studio.files.miniMp4[operation](scope, mini);
		return json(result, { status: "error" in result ? statusFor[result.error] : 200 });
	}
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
