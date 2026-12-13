import { json, type RequestEvent } from "@sveltejs/kit";
import { qwenWebpProfile, qwenWebpProfileHeader } from "../../../shared/image-studio/local-webp";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	isStageGeneration,
	type PreparedStageMedia,
	type StageProfile,
	stageGenerationHeader,
	type WavFacts,
} from "../../../shared/media-staging/descriptor";
import { PreparationError, type PreparationStop } from "../media-cleanup/preparation";
import { maxWavAttachedBytes, WavPreparationError } from "../media-cleanup/wav";
import { opaqueId } from "./opaque-id";
import { CleaningChangedError, maxStageBytes, StageError } from "./stages";

const settingFields = (setting: CleaningSetting | null) => ({
	enabled: setting?.enabled ?? null,
	revision: setting?.revision ?? null,
});

/** The signed-in owner and the internal digest of the session the bearer belongs to. */
export function ownerScope({ locals }: RequestEvent) {
	return locals.session ? { owner: locals.session.username, session: locals.session.digest } : null;
}

export function scopeFor(event: RequestEvent, draft: unknown) {
	const scope = ownerScope(event);
	return scope && opaqueId(draft) ? { ...scope, draft } : null;
}

/**
 * Prepare one local image or WAV and stage the verified copy for this owner, session and
 * draft. Staging makes no provider calls and works with no provider connected.
 */
export async function stageFile(event: RequestEvent, kind: "image" | "audio" = "image") {
	const { locals, request, params } = event;
	const scope = scopeFor(event, params.draft);
	if (!scope || !request.body) return json({ error: "Unavailable." }, { status: 400 });
	if (request.headers.get("content-type") !== "application/octet-stream")
		return new Response(null, { status: 415 });
	const header = request.headers.get(stageGenerationHeader);
	const generation = header === null ? undefined : Number(header);
	if (header !== null && (!isStageGeneration(generation) || String(generation) !== header))
		return json({ error: "Unavailable." }, { status: 400 });
	const profile = kind === "image" ? request.headers.get(qwenWebpProfileHeader) : null;
	if (profile !== null && profile !== qwenWebpProfile)
		return json({ error: "Image preparation profile unavailable." }, { status: 400 });
	const declared = request.headers.get("content-length");
	if (kind === "audio" && declared === null) return new Response(null, { status: 411 });
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) ||
			Number(declared) > (kind === "audio" ? maxWavAttachedBytes : maxStageBytes) ||
			(kind === "audio" && Number(declared) === 0))
	)
		return new Response(null, { status: 413 });
	// The setting this preparation was admitted under, so another tab can tell when a
	// change in Settings made this copy or refusal stale and describe the current mode.
	let admitted: CleaningSetting | null = null;
	const current = async () =>
		settingFields(admitted ?? (await locals.studio.cleaning.read().catch(() => null)));
	// The staged bytes' oriented size, which only this owner's browser reads, to preselect the
	// closest ratio (G15).
	let shape: { width: number; height: number } | null = null;
	let wav: WavFacts | undefined;
	const commit = <P extends StageProfile>(media: PreparedStageMedia<P>, stop: PreparationStop) => {
		if (kind === "image") shape = { width: media.width, height: media.height };
		else wav = media.wav;
		return locals.studio.stages.put(scope, media, {
			...stop,
			generation,
			valid: async () => (await locals.studio.access.live(scope.session)) === scope.owner,
		});
	};
	const noted = (setting: CleaningSetting) => {
		admitted = setting;
	};
	try {
		if (kind === "audio") event.platform?.server.timeout(request, 35);
		const stage =
			kind === "image"
				? await locals.studio.prepareMedia(
						request.body,
						request.signal,
						commit,
						noted,
						profile ?? undefined,
					)
				: await locals.studio.prepareLocalWav(
						request.body,
						request.signal,
						commit,
						() => {
							event.platform?.server.timeout(request, 65);
						},
						request.headers,
						noted,
					);
		return json({ stage, ...(kind === "image" ? { shape } : { wav }), ...settingFields(admitted) });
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
			error instanceof PreparationError || error instanceof WavPreparationError
				? [error.code, `${error.message} ${error.advice}`]
				: error instanceof StageError
					? ["stage", error.message]
					: [
							"unavailable",
							kind === "audio" ? "WAV preparation unavailable." : "Image preparation unavailable.",
						];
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
