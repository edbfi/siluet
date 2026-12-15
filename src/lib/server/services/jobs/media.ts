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
import { h3LocalReferenceKey } from "../../../shared/video-studio/h3-local-references";
import { poyoFrameLabels } from "../../../shared/video-studio/poyo-frames";
import { poyoReferenceLabel } from "../../../shared/video-studio/poyo-references";
import {
	seedanceImageAudioSlots,
	seedanceReferenceLabel,
} from "../../../shared/video-studio/seedance-references";
import type { FileSlotRow } from "../../db/file-attempt";
import { contractSources } from "../../db/file-positions";
import { type ImageJob, isVideoJob } from "../../db/image-job-store";
import {
	contractFrames,
	contractMediaCounts,
	contractReferenceMedia,
	contractReferenceUploads,
	contractSeedanceReferenceKind,
	contractShared,
	contractSubjectViews,
	contractWanVideo,
	isToapisHappyWanReferenceJob,
} from "../queue/contract";

export const audioPosition = seedanceImageAudioSlots.indexOf("audio") + 1;

export type FileSlotSummary = Omit<FileSlotRow, "job_id">;

// Media wording names what the job sent: frames, a source clip, reference images (every image
// job, including legacy rows without an operation) or, for other video, nothing specific.
export type MediaKind =
	| "frame"
	| "source"
	| "reference"
	| "mini-image"
	| "wan-video"
	| "toapis-happywan-audio"
	| "happywan-audio"
	| "mini-video"
	| "mini-image-audio"
	| "other";
const keyframeOperations: readonly (string | null)[] = seedanceKeyframeOperations.map(
	(entry) => entry.key.operation,
);

function videoInputs(job: ImageJob) {
	const media = contractReferenceMedia(job.contract, job);
	// HappyWan's versioned counts are its only source of input roles.
	const contract = isToapisHappyWanReferenceJob(job) ? null : job.contract;
	return {
		mediaCounts: contractMediaCounts(contract),
		frames: contractFrames(contract, job),
		referenceCount: media?.references,
		referenceAudio: media?.referenceAudio,
		subjectViews: contractSubjectViews(contract, job),
		referenceKind: contractSeedanceReferenceKind(contract),
		wanVideo: contractWanVideo(contract),
	};
}

function mediaKind(job: ImageJob, inputs: ReturnType<typeof videoInputs> | undefined): MediaKind {
	if (!inputs) return "reference";
	if (inputs.referenceCount && isToapisHappyWanReferenceJob(job))
		return inputs.referenceAudio ? "toapis-happywan-audio" : "reference";
	if (inputs.referenceAudio) return "happywan-audio";
	if (job.provider === "poyo" && inputs.wanVideo) return "wan-video";
	if (job.provider !== "toapis")
		return inputs.referenceCount ? "reference" : inputs.frames ? "frame" : "other";
	const { referenceKind } = inputs;
	if (
		(job.model === "muse-video" || job.model === "happyhorse-1.1") &&
		job.operation === "image-reference-to-video"
	)
		return "reference";
	if (referenceKind === "image") return "mini-image";
	if (referenceKind === "video") return "mini-video";
	if (referenceKind === "image-audio") return "mini-image-audio";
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
		: job.file_phase ||
				(!video &&
					job.provider === "poyo" &&
					job.model === "kling-4.0-image" &&
					(job.operation === "reference-image-edit" || job.operation === "sequential-image-set"))
			? contractSources(job.contract, job.file_references, job.operation)
			: undefined;
	// One upload fills every frame its file fills, so its slot names them all.
	const shared =
		referenceUploads?.shared ?? (roles ? contractShared(job.contract) : undefined) ?? {};
	const max = localReferences ? (job.file_references ?? 0) : (roles?.length ?? 0);
	const slotWord = localReferences ? "reference image" : "reference";
	const uploadLabel = (position: number) => {
		if (local === "video") return seedanceReferenceLabel("video", position, referenceCount);
		if (local === "source" && position === 1) return "Source clip";
		if (local === "audio" && position === audioPosition) return "Audio reference";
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
	// The image-and-audio key names its slots from its stored per-medium counts (G11c).
	const mediaCounts = inputs?.mediaCounts;

	const labels = {
		...(sources &&
			"elementViews" in sources && {
				references: Array.from(
					{ length: sources.references + sources.elementViews.reduce((sum, n) => sum + n, 0) },
					(_, index) => slotLabel(index + 1, sources),
				),
			}),
		...(frames && {
			frames: frames.map((role) => poyoFrameLabels[role]),
		}),
		// A reference job's references by position; their links never return (G8b).
		...(referenceCount && {
			references: [
				...Array.from({ length: referenceCount }, (_, index) =>
					referenceKind
						? seedanceReferenceLabel(referenceKind, index + 1, referenceCount)
						: wanVideo
							? "Reference video"
							: poyoReferenceLabel(index + 1),
				),
				...(inputs?.referenceAudio ? ["Reference audio 1"] : []),
				...(inputs?.subjectViews?.map((n, i) => `@Element${i + 1} · ${n} views`) ?? []),
			],
		}),
		...(mediaCounts && {
			references: seedanceImageAudioSlots.map((_, index) =>
				seedanceReferenceLabel("image-audio", index + 1),
			),
		}),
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
		referenceCount,
		referenceUploads,
		stoppedBeforeGeneration,
		labels,
	};
}
export type JobMedia = ReturnType<typeof jobMedia>;
