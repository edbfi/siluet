import type { VideoComposerRow } from "#lib/shared/media-catalog/queue-row.ts";
import { flashEditOperation } from "#lib/shared/media-catalog/registry.ts";
import { isWan26Generation } from "#lib/shared/media-catalog/toapis-wan26.ts";
import type { DerivedVideoDraft } from "#lib/shared/video-studio/derived-video.ts";
import type { FrameRole } from "#lib/shared/video-studio/keyframes.ts";
import type { videoDefaults } from "#lib/shared/video-studio/seedance.ts";
import { seedanceReferenceKind } from "#lib/shared/video-studio/seedance-references.ts";
import { type Accepted, type Editor, queueEnvelope, reviewSlot } from "../studio/batch.ts";
import type { LocalCopies } from "../studio/local-copy.svelte.ts";
import { frameRoles, type Operation } from "./released.ts";
import type { VideoReview } from "./review.ts";

type Submission = {
	queue: boolean;
	editor: Editor | undefined;
	reviewed: VideoReview | null;
	accepted: Accepted;
};

type Released = {
	operation: Operation;
	draft: typeof videoDefaults;
	frames: Record<FrameRole, string>;
	usesMp4: boolean;
	generation?: { seed?: number; watermark?: boolean; tools?: "web_search" };
	extension?: { duration: number | null; watermark: boolean; seed?: number };
	acceptTerms: boolean;
	acceptTransfer: boolean;
};

type Derived = {
	row: VideoComposerRow;
	prompt: string;
	options: DerivedVideoDraft["options"];
	ratioChosen?: boolean;
	frames: Record<string, string>;
	separateClosingLink?: boolean;
	frameFiles: readonly (File | null)[];
	references: readonly string[];
	referenceFiles: readonly (File | null)[];
	localVideo: boolean;
	referenceVideo?: string;
	referenceAudio?: string;
	audioCount?: number;
	/** How many references are clips, after the images. */
	clipCount?: number;
	/** How many references are sounds, after the clips. */
	soundCount?: number;
	extra?: Pick<DerivedVideoDraft, "startImage" | "subjects" | "namedSubjects">;
};

/** One ordered list as its images, clips and sounds. An empty list of clips or sounds is left out. */
export function splitReferences(values: readonly string[], clipCount: number, soundCount: number) {
	const sounds = values.length - soundCount;
	const clips = sounds - clipCount;
	return {
		references: values.slice(0, clips),
		...(clipCount && { referenceVideos: values.slice(clips, sounds) }),
		...(soundCount && { referenceAudioUrls: values.slice(sounds) }),
	};
}

/** Queue reuses the copy signed at Review, even if a newer stage is now ready. */
export function videoBody(
	{ queue, editor, reviewed, accepted }: Submission,
	localCopies: Pick<LocalCopies, "at">,
	selection: Released | Derived,
) {
	function stageSlot(index: number) {
		const position = index + 1;
		const stage = queue && reviewed?.files?.find((file) => file.position === position)?.stage;
		if (stage) return { kind: "file", stage };
		const copy = localCopies.at(position);
		return copy && reviewSlot(copy);
	}
	const envelope =
		queue && editor && reviewed?.batch
			? queueEnvelope(editor, reviewed.batch.terms, accepted)
			: { batch: editor };

	if ("row" in selection) {
		const {
			row,
			prompt,
			options,
			ratioChosen,
			frames,
			frameFiles,
			references,
			referenceFiles,
			localVideo,
			referenceVideo,
			referenceAudio,
			audioCount = 1,
			clipCount = 0,
			soundCount = 0,
		} = selection;
		// Public Mini audio needs an explicit role. The tagged WAV stays in the final file slot.
		const audioLink =
			seedanceReferenceKind(row.key) === "image-audio" && !referenceFiles[references.length - 1];
		return JSON.stringify({
			...envelope,
			...(ratioChosen !== undefined && { ratioChosen }),
			draft: {
				...selection.extra,
				model: row.key.model,
				operation: row.key.operation,
				prompt,
				options,
				...(row.frames && {
					...(selection.separateClosingLink && { separateClosingLink: true }),
					frames: row.frames.map(({ role }, index) =>
						frameFiles[index] ? stageSlot(index) : (frames[role] ?? ""),
					),
				}),
				...(isWan26Generation(row.key) && referenceAudio && { referenceAudio }),
				...(referenceVideo !== undefined
					? { referenceVideo }
					: clipCount || soundCount
						? splitReferences(references, clipCount, soundCount)
						: audioLink
							? {
									references: references.slice(0, -audioCount),
									...(audioCount === 1
										? { referenceAudio: references.at(-1) }
										: { referenceAudioUrls: references.slice(-audioCount) }),
								}
							: row.references && {
									referenceAudio,
									references: references.map((url, index) =>
										localVideo || referenceFiles[index] ? stageSlot(index) : url,
									),
								}),
			},
			operationKey: row.key,
			count: 1,
			retryLimit: 0,
			acceptUnknown: queue && accepted.acceptUnknown,
			...(queue && { token: reviewed?.token }),
		});
	}
	const { operation, acceptTerms, acceptTransfer, extension, draft } = selection;
	const separateConsent = operation === flashEditOperation || !!extension;
	return JSON.stringify({
		batch: envelope.batch,
		draft: extension
			? {
					prompt: draft.prompt,
					resolution: draft.resolution,
					generate_audio: draft.generate_audio,
					...extension,
					frames: [stageSlot(0)],
				}
			: releasedDraft(selection, stageSlot),
		operationKey: extension ? { ...operation.key, operation: "video-extension" } : operation.key,
		count: 1,
		retryLimit: 0,
		acceptTerms: separateConsent ? queue && acceptTransfer : acceptTerms,
		...(separateConsent && { acceptUnknown: queue && acceptTerms }),
		...(queue && { token: reviewed?.token }),
	});
}

function releasedDraft(
	{ operation, draft, frames, usesMp4, generation }: Released,
	stageSlot: (index: number) => unknown,
) {
	const roles = frameRoles(operation);
	if (roles.length) {
		const { prompt, duration, resolution, generate_audio } = draft;
		const slots = usesMp4 ? [stageSlot(0)] : roles.map((role) => ({ role, url: frames[role] }));
		if (operation.mode === "edit") return { prompt, resolution, generate_audio, frames: slots };
		return { prompt, duration, resolution, generate_audio, frames: slots, ...generation };
	}
	if (!("descriptor" in operation)) return { ...draft, ...generation };
	const { prompt, duration, resolution, aspect_ratio } = draft;
	return { prompt, duration, resolution, aspect_ratio };
}

/** A frame file body sends staged frames, so it goes to the file routes (G8c). */
const sendsFiles = (body: string) => {
	const draft = (JSON.parse(body) as { draft?: { frames?: unknown[]; references?: unknown[] } })
		.draft;
	return (draft?.frames ?? draft?.references ?? []).some(
		(slot) =>
			!!slot &&
			typeof slot === "object" &&
			["file", "pending"].includes(String((slot as { kind?: unknown }).kind)),
	);
};

/** A retry follows its original body, even if the current attachments changed. */
export function videoEndpoint(body: string, queue: boolean) {
	const files = sendsFiles(body);
	const route = files
		? queue
			? "/video/file-queue"
			: "/video/file-review"
		: queue
			? "/video/queue"
			: "/video/review";
	return { files, route };
}
