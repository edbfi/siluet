import { json, type RequestEvent } from "@sveltejs/kit";
import {
	qwenWebpProfile,
	qwenWebpProfileHeader,
	qwenWebpQualified,
} from "../../../shared/image-studio/local-webp";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import { privateMediaResponse } from "../media/private-response";
import { PreparationError } from "../media-cleanup/preparation";
import { opaqueId } from "../media-staging/opaque-id";
import { CleaningChangedError, maxStageBytes, StageError } from "../media-staging/stages";
import { parseFileRequest } from "./request";

const settingFields = (setting: CleaningSetting | null) => ({
	enabled: setting?.enabled ?? null,
	revision: setting?.revision ?? null,
});

/** The signed-in owner and the internal digest of the session the bearer belongs to. */
function ownerScope({ locals }: RequestEvent) {
	return locals.session ? { owner: locals.session.username, session: locals.session.digest } : null;
}

function scopeFor(event: RequestEvent, draft: unknown) {
	const scope = ownerScope(event);
	return scope && opaqueId(draft) ? { ...scope, draft } : null;
}

/**
 * Prepare one local image and stage the verified copy for this owner, session and
 * draft. Staging makes no provider calls and works with no provider connected.
 */
export async function stageFile(event: RequestEvent) {
	const { locals, request, params } = event;
	const scope = scopeFor(event, params.draft);
	if (!scope || !request.body) return json({ error: "Unavailable." }, { status: 400 });
	if (request.headers.get("content-type") !== "application/octet-stream")
		return new Response(null, { status: 415 });
	const profile = request.headers.get(qwenWebpProfileHeader);
	if (profile !== null && (!qwenWebpQualified || profile !== qwenWebpProfile))
		return json({ error: "Image preparation profile unavailable." }, { status: 400 });
	const declared = request.headers.get("content-length");
	if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxStageBytes))
		return new Response(null, { status: 413 });
	// The setting this preparation was admitted under, so another tab can tell when a
	// change in Settings made this copy or refusal stale and describe the current mode.
	let admitted: CleaningSetting | null = null;
	const current = async () =>
		settingFields(admitted ?? (await locals.studio.cleaning.read().catch(() => null)));
	// The staged bytes' oriented size, which only this owner's browser reads, to preselect the
	// closest ratio (G15). The seven-key descriptor stays as it is.
	let shape: { width: number; height: number } | null = null;
	try {
		const stage = await locals.studio.prepareMedia(
			request.body,
			request.signal,
			(media, stop) => {
				shape = { width: media.width, height: media.height };
				return locals.studio.stages.put(scope, media, {
					...stop,
					// A bearer expiring mid-upload leaves its session, and so the stage, valid.
					valid: async () => (await locals.studio.access.live(scope.session)) === scope.owner,
				});
			},
			(setting) => {
				admitted = setting;
			},
			profile ?? undefined,
		);
		return json({ stage, shape, ...settingFields(admitted) });
	} catch (error) {
		if (error instanceof CleaningChangedError)
			return json(
				{
					error: "The cleaning setting changed.",
					code: "cleaning-changed",
					...settingFields(await locals.studio.cleaning.read().catch(() => null)),
				},
				{ status: 409 },
			);
		const [code, message] =
			error instanceof PreparationError
				? [error.code, `${error.message} ${error.advice}`]
				: error instanceof StageError
					? ["stage", error.message]
					: ["unavailable", "Image preparation unavailable."];
		return json({ error: message, code, ...(await current()) }, { status: 422 });
	}
}

/** Discard every copy of this draft, including one from a request the browser abandoned. */
export async function discardDraft(event: RequestEvent) {
	const scope = scopeFor(event, event.params.draft);
	if (!scope) return new Response(null, { status: 404 });
	await event.locals.studio.stages.discardDraft(scope);
	return new Response(null, { status: 204 });
}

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
 * edit, Seedream 5.5 or a derived Poyo.ai row; on the video routes a derived Poyo.ai frame
 * request (G8c). Each route accepts only its own media.
 */
export async function fileAction(
	event: RequestEvent,
	operation: "review" | "submit",
	media: "image" | "video",
) {
	if (event.request.headers.get("content-type")?.split(";")[0] !== "application/json")
		return json({ error: "invalid" }, { status: 415 });
	const parsed = parseFileRequest(await event.request.json().catch(() => null), operation);
	const scope = ownerScope(event);
	// Positions are answered only to the signed-in owner's session.
	if (!scope || !parsed) return json({ error: "invalid" }, { status: 400 });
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
