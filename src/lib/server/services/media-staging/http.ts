import { json, type RequestEvent } from "@sveltejs/kit";
import { qwenWebpProfile, qwenWebpProfileHeader } from "../../../shared/image-studio/local-webp";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	extensionMp4ProfileHeader,
	isStageGeneration,
	type Mp4Facts,
	type Mp4StageProfile,
	type PreparedStageMedia,
	stageGenerationHeader,
	type WavFacts,
	type WavStageProfile,
} from "../../../shared/media-staging/descriptor";
import { maxMp4AttachedBytes } from "../../../shared/media-staging/limits";
import { PreparationError, type PreparationStop } from "../media-cleanup/preparation";
import { maxWavAttachedBytes, WavPreparationError } from "../media-cleanup/wav";
import { opaqueId } from "./opaque-id";
import { SourceReceiveError } from "./receive-source";
import { ScratchFull } from "./scratch";
import { CleaningChangedError, maxStageBytes, StageError, type StreamedStageMedia } from "./stages";

const formats = {
	image: { name: "Image", limit: maxStageBytes },
	audio: { name: "WAV", limit: maxWavAttachedBytes },
	video: { name: "MP4", limit: maxMp4AttachedBytes },
};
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
 * Prepare one local image, WAV or MP4 and stage the verified copy for this owner, session and
 * draft. Staging makes no provider calls and works with no provider connected.
 */
export async function stageFile(event: RequestEvent, kind: keyof typeof formats = "image") {
	const { locals, request, params } = event;
	const scope = scopeFor(event, params.draft);
	if (!scope || !request.body) return json({ error: "Unavailable." }, { status: 400 });
	if (request.headers.get("content-type") !== "application/octet-stream")
		return new Response(null, { status: 415 });
	const header = request.headers.get(stageGenerationHeader);
	if (kind !== "image" && header === null) return json({ error: "Unavailable." }, { status: 400 });
	const generation = header === null ? undefined : Number(header);
	if (header !== null && (!isStageGeneration(generation) || String(generation) !== header))
		return json({ error: "Unavailable." }, { status: 400 });
	if (
		request.headers.has(extensionMp4ProfileHeader) &&
		(kind !== "video" || request.headers.has(qwenWebpProfileHeader))
	)
		return json({ error: "MP4 preparation profile unavailable." }, { status: 400 });
	const profile = kind === "image" ? request.headers.get(qwenWebpProfileHeader) : null;
	if (profile !== null && profile !== qwenWebpProfile)
		return json({ error: "Image preparation profile unavailable." }, { status: 400 });
	const declared = request.headers.get("content-length");
	const { name, limit } = formats[kind];
	if (kind !== "image" && declared === null) return new Response(null, { status: 411 });
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) ||
			Number(declared) > limit ||
			(kind !== "image" && Number(declared) === 0))
	)
		return new Response(null, { status: 413 });
	// Report the setting this preparation was admitted under when available.
	let admitted: CleaningSetting | null = null;
	const current = () => locals.studio.cleaning.read().catch(() => null);
	// The staged bytes' oriented size, which only this owner's browser reads, to preselect the
	// closest ratio (G15).
	let shape: { width: number; height: number } | null = null;
	let wav: WavFacts | undefined;
	let mp4: Mp4Facts | undefined;
	const stageOptions = (stop: PreparationStop) => ({
		...stop,
		generation,
		async valid() {
			// A session lookup can queue behind a database write. On timeout let the
			// stage roll back immediately, even if the lookup has not settled yet.
			if (stop.signal.aborted) return false;
			const cancelled = Promise.withResolvers<null>();
			const cancel = () => cancelled.resolve(null);
			stop.signal.addEventListener("abort", cancel, { once: true });
			try {
				const owner = await Promise.race([
					locals.studio.access.live(scope.session),
					cancelled.promise,
				]);
				return owner === scope.owner;
			} finally {
				stop.signal.removeEventListener("abort", cancel);
			}
		},
	});
	const stageImage = (media: PreparedStageMedia, stop: PreparationStop) => {
		shape = { width: media.width, height: media.height };
		return locals.studio.stages.put(scope, media, stageOptions(stop));
	};
	const stageStreamed = async (
		media: StreamedStageMedia<WavStageProfile | Mp4StageProfile>,
		stop: PreparationStop,
	) => {
		const descriptor = await locals.studio.stages.put(scope, media, stageOptions(stop));
		wav = media.wav;
		mp4 = media.mp4;
		return descriptor;
	};
	const noted = (setting: CleaningSetting) => {
		admitted = setting;
	};
	try {
		if (kind !== "image") event.platform?.server.timeout(request, 35);
		const received = () => event.platform?.server.timeout(request, 65);
		const stage =
			kind === "image"
				? await locals.studio.prepareMedia(
						request.body,
						request.signal,
						stageImage,
						noted,
						profile ?? undefined,
					)
				: kind === "audio"
					? await locals.studio.prepareLocalWav(request, stageStreamed, received, noted)
					: await locals.studio.prepareLocalMp4(request, stageStreamed, received, noted);
		return json({
			stage,
			...(kind === "image" && { shape }),
			wav,
			mp4,
			...settingFields(admitted),
		});
	} catch (error) {
		// Streamed receipt and preparation have separate deadlines. A refusal must be able to
		// answer even when a settings read still holds the preparation slot.
		if (error instanceof CleaningChangedError)
			return json(
				{
					error: "The cleaning setting changed.",
					code: "cleaning-changed",
					...settingFields(kind !== "image" ? null : await current()),
				},
				{ status: 409 },
			);
		const [code, message] =
			error instanceof PreparationError || error instanceof WavPreparationError
				? [error.code, `${error.message} ${error.advice}`]
				: error instanceof SourceReceiveError
					? [error.code, error.message]
					: error instanceof StageError || error instanceof ScratchFull
						? ["stage", error.message]
						: ["unavailable", `${name} preparation unavailable.`];
		const setting = admitted ?? (kind !== "image" ? null : await current());
		return json({ error: message, code, ...settingFields(setting) }, { status: 422 });
	}
}

/** Discard every copy of this draft, including one from a request the browser abandoned. */
export async function discardDraft(event: RequestEvent) {
	const scope = scopeFor(event, event.params.draft);
	if (!scope) return new Response(null, { status: 404 });
	await event.locals.studio.stages.discardDraft(scope);
	return new Response(null, { status: 204 });
}
