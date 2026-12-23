import { isExtMixedJob, isExtModel } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isKling4Model } from "#lib/shared/media-catalog/toapis-kling4.ts";
import { capitalised } from "#lib/shared/text.ts";
import { isKlingElementJob } from "../../../shared/gallery/kling-image-set";
import {
	type FrameSources,
	labelList,
	type SlotSources,
	slotLabel,
} from "../../../shared/image-studio/references";
import {
	flashEditOperation,
	seedanceEditOperation,
	seedanceKeyframeOperations,
} from "../../../shared/media-catalog/registry";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import { extMixedLabels } from "../../../shared/video-studio/ext-mixed";
import { h3LocalReferenceKey } from "../../../shared/video-studio/h3-local-references";
import { clipLabel } from "../../../shared/video-studio/omni-clips";
import { poyoFrameLabels } from "../../../shared/video-studio/poyo-frames";
import { poyoReferenceLabel } from "../../../shared/video-studio/poyo-references";
import { seedanceReferenceLabel } from "../../../shared/video-studio/seedance-references";
import type { FileSlotRow } from "../../db/file-attempt";
import { contractSources } from "../../db/file-positions";
import { type ImageJob, isVideoJob } from "../../db/image-job-store";
import {
	contractClips,
	contractExtCounts,
	contractFrames,
	contractMediaCounts,
	contractReferenceMedia,
	contractReferenceUploads,
	contractSeedanceReferenceKind,
	contractShared,
	contractSubjectLabels,
	contractSubjectViews,
	contractWanVideo,
	isToapisHappyWanReferenceJob,
} from "../queue/contract";

export type FileSlotSummary = Omit<FileSlotRow, "job_id">;

// Media wording names what the job sent: frames, a source clip, reference images (every image
// job, including legacy rows without an operation) or, for other video, nothing specific.
export type MediaKind =
	| "frame"
	| "source"
	| "reference"
	| "mini-image"
	| "wan-video"
	| "omni-clips"
	| "ext-mixed"
	| "toapis-happywan-audio"
	| "happywan-audio"
	| "mini-video"
	| "mini-image-audio"
	| "other";
const keyframeOperations: readonly (string | null)[] = seedanceKeyframeOperations.map(
	(entry) => entry.key.operation,
);

function videoInputs(job: ImageJob) {
	// The two multimodal operations have separate count contracts. Never infer their roles
	// from generic frame or reference fields if those counts are missing or invalid.
	const mini =
		job.provider === miniImageAudioKey.provider &&
		job.model === miniImageAudioKey.model &&
		job.operation === miniImageAudioKey.operation;
	const media = mini ? undefined : contractReferenceMedia(job.contract, job);
	const counts = mini ? contractMediaCounts(job.contract) : undefined;
	const contract = mini || isToapisHappyWanReferenceJob(job) ? null : job.contract;
	return {
		// Only a single audio reference can be a local WAV.
		mediaCounts: job.file_phase && counts?.audio !== 1 ? undefined : counts,
		frames: contractFrames(contract, job),
		referenceCount: media?.references,
		referenceAudio: media?.referenceAudio,
		subjectViews: contractSubjectViews(contract, job),
		subjects: contractSubjectLabels(contract, job),
		referenceKind: contractSeedanceReferenceKind(contract),
		wanVideo: contractWanVideo(contract),
		clips: contractClips(contract),
		mixed: contractExtCounts(contract, job),
	};
}

function mediaKind(job: ImageJob, inputs: ReturnType<typeof videoInputs> | undefined): MediaKind {
	if (!inputs) return "reference";
	if (inputs.referenceCount && isToapisHappyWanReferenceJob(job))
		return inputs.referenceAudio ? "toapis-happywan-audio" : "reference";
	if (inputs.referenceAudio) return "happywan-audio";
	if (job.provider === "poyo" && inputs.wanVideo) return "wan-video";
	if (job.provider === "poyo" && inputs.clips) return "omni-clips";
	if (job.provider !== "toapis")
		return inputs.referenceCount ? "reference" : inputs.frames ? "frame" : "other";
	if (isExtMixedJob(job)) return "ext-mixed";
	const { referenceKind } = inputs;
	if (
		(isExtModel(job.model) ||
			job.model === "muse-video" ||
			job.model === "happyhorse-1.1" ||
			job.model === "grok-video-1.5" ||
			job.model === "kling-v3-omni" ||
			isKling4Model(job.model)) &&
		job.operation === "image-reference-to-video"
	)
		return "reference";
	if (referenceKind === "image") return "mini-image";
	if (referenceKind === "video") return "mini-video";
	if (inputs.mediaCounts) return "mini-image-audio";
	if (job.operation === seedanceEditOperation.key.operation) return "source";
	return keyframeOperations.includes(job.operation) ? "frame" : "other";
}

function localMedium(job: ImageJob, kind: MediaKind) {
	if (!job.file_phase) return;
	if (kind === "mini-video") return "video";
	if (kind === "mini-image-audio") return "audio";
	if (
		job.provider === "toapis" &&
		(job.model === seedanceEditOperation.key.model || job.model === flashEditOperation.key.model) &&
		kind === "source"
	)
		return "source";
	if (
		job.provider === h3LocalReferenceKey.provider &&
		job.model === h3LocalReferenceKey.model &&
		job.operation === h3LocalReferenceKey.operation
	)
		return "image";
}

function imageSources(job: ImageJob, video: boolean) {
	if (job.operation === "localized-mask-image-edit") {
		if (
			video ||
			job.file_phase ||
			job.file_references !== null ||
			job.provider !== "poyo" ||
			job.model !== "ideogram-v4.6-edit"
		)
			return;
	} else if (!job.file_phase && (video || !isKlingElementJob(job))) return;
	return contractSources(job.contract, job.file_references, job.operation);
}

export function jobMedia(job: ImageJob, slots: readonly FileSlotSummary[]) {
	const video = isVideoJob(job);
	const inputs = video ? videoInputs(job) : undefined;
	const { frames, referenceCount, referenceKind } = inputs ?? {};
	const kind = mediaKind(job, inputs);
	const local = video ? localMedium(job, kind) : undefined;
	const localReferences = local === "image";
	const referenceUploads = localReferences
		? contractReferenceUploads(
				job.contract,
				job.file_references,
				slots.map(({ position }) => position),
			)
		: undefined;
	const roles = job.file_phase ? frames : undefined;
	const sources: SlotSources | FrameSources | undefined = roles
		? { frames: roles }
		: imageSources(job, video);
	// One upload fills every frame its file fills, so its slot names them all.
	const shared =
		referenceUploads?.shared ?? (roles ? contractShared(job.contract) : undefined) ?? {};
	const max = localReferences ? (job.file_references ?? 0) : (roles?.length ?? 0);
	const slotWord = localReferences ? "reference image" : "reference";
	const counts = inputs?.mediaCounts;
	const mixedLabels =
		counts &&
		Array.from({ length: counts.image + counts.audio }, (_, i) =>
			seedanceReferenceLabel("image-audio", i + 1, counts.image + counts.audio, counts.audio),
		);
	const uploadLabel = (position: number) => {
		if (local === "video") return seedanceReferenceLabel("video", position, referenceCount);
		if (local === "source" && position === 1) return "Source clip";
		if (local === "audio" && mixedLabels?.[position - 1]) return mixedLabels[position - 1];
		const assigned = slots.find((slot) => slot.position === position)?.assignment;
		if (assigned && assigned.positions.length > 1)
			return labelList(assigned.positions, sources, slotWord);
		const targets = Object.keys(shared).flatMap((target) =>
			shared[target] === position && Number(target) <= max ? [Number(target)] : [],
		);
		return targets.length
			? labelList([position, ...targets], sources, slotWord)
			: slotLabel(position, sources, slotWord);
	};
	// These terminal phases end a job before its video request, whether the dispatcher stopped it
	// or a restart recovered it.
	const stoppedBeforeGeneration =
		localReferences &&
		(job.file_phase === "unsent" ||
			job.file_phase === "stored" ||
			job.file_phase === "upload-rejected" ||
			job.file_phase === "upload-unknown");

	const wanVideo = referenceCount === 1 && job.provider === "poyo" && inputs?.wanVideo;

	const labels = {
		...(sources &&
			"guides" in sources &&
			"masks" in sources && {
				references: Array.from({ length: 2 + sources.guides }, (_, index) =>
					capitalised(slotLabel(index + 1, sources)),
				),
			}),
		...(sources &&
			"elementViews" in sources && {
				references: Array.from(
					{ length: sources.references + sources.elementViews.reduce((sum, n) => sum + n, 0) },
					(_, index) => capitalised(slotLabel(index + 1, sources)),
				),
			}),
		...(frames && {
			frames: frames.map((role) => poyoFrameLabels[role]),
		}),
		// A reference job's references by position; their links never return (G8b).
		...((referenceCount || inputs?.clips) && {
			references: [
				...Array.from({ length: referenceCount ?? 0 }, (_, index) =>
					referenceKind
						? seedanceReferenceLabel(referenceKind, index + 1, referenceCount)
						: wanVideo
							? "Reference video"
							: poyoReferenceLabel(index + 1),
				),
				...Array.from({ length: inputs?.clips ?? 0 }, (_, index) => clipLabel(index + 1)),
				...(inputs?.referenceAudio ? ["Reference audio 1"] : []),
				...(inputs?.subjectViews?.map((n, i) => `@Element${i + 1} · ${n} views`) ?? []),
			],
		}),
		...(inputs?.subjects && { references: inputs.subjects }),
		...(mixedLabels && { references: mixedLabels }),
		...(inputs?.mixed && { references: extMixedLabels(inputs.mixed) }),
		...(job.file_phase && {
			filePhase: job.file_phase,
			file: {
				references: job.file_references ?? slots.length,
				...(sources && { sources }),
				slots: slots.map((slot) => ({ ...slot, label: uploadLabel(slot.position) })),
			},
		}),
	};
	return {
		video,
		kind,
		roles,
		sources,
		uploadLabel,
		local,
		referenceCount: counts?.image ?? referenceCount,
		referenceUploads,
		stoppedBeforeGeneration,
		labels,
	};
}
export type JobMedia = ReturnType<typeof jobMedia>;
