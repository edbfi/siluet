import {
	activityEndingKey,
	type RecentPhase,
	type SaveFailure,
} from "../../../shared/activity/activity";
import { reconcileWallet, type WalletScope } from "../../../shared/billing/wallet";
import type { SetSummary } from "../../../shared/gallery/image-set";
import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { layerCountText, layerOperation } from "../../../shared/gallery/positioned-layers";
import {
	capitalised,
	type FrameSources,
	labelInSentence,
	labelList,
	type SlotSources,
	slotLabel,
} from "../../../shared/image-studio/references";
import { modelDisplay } from "../../../shared/media-catalog/model-name";
import {
	flashEditOperation,
	seedanceEditOperation,
	seedanceKeyframeOperations,
} from "../../../shared/media-catalog/registry";
import type { PriceEstimate } from "../../../shared/pricing/estimate";
import type { ProviderId } from "../../../shared/providers/connections";
import { h3LocalReferenceKey } from "../../../shared/video-studio/h3-local-references";
import { poyoFrameLabels } from "../../../shared/video-studio/poyo-frames";
import { poyoReferenceLabel } from "../../../shared/video-studio/poyo-references";
import {
	seedanceImageAudioSlots,
	seedanceReferenceLabel,
} from "../../../shared/video-studio/seedance-references";
import { toapisWanFrame } from "../../../shared/video-studio/wan-frames";
import type { FileSlotRow } from "../../db/file-attempt";
import {
	cycleSpan,
	hasCorrelation,
	hasModelHandoff,
	type ImageJob,
	isReadPaused,
	isVideoJob,
	type JobState,
	type StatusNote,
} from "../../db/image-job-store";
import { type CycleEnd, endOf, nextCheckAt, readsInSpan } from "../../db/status-cycle";
import type { Rejection, TaskBilling } from "../../providers/image-job";
import {
	contractFrames,
	contractMediaCounts,
	contractReferences,
	contractReferenceUploads,
	contractSeedanceReferenceKind,
	contractSetSave,
	contractShared,
	contractSources,
	contractWanVideo,
} from "../queue/contract";
import { linksExpireAt } from "./result-window";

type JobWallet =
	| {
			status: "observed";
			before: string;
			after: string;
			afterAt: number;
			beforeAt: number;
			delta: string;
	  }
	| { status: "unavailable"; reason: "missing" | "overlap" | "uncertain" | "upload-uncertain" };

/** Where a completed result stands in the local Gallery (D9), most decisive first. */
export type LibraryState =
	| "saved"
	| "unavailable"
	| "removed"
	| "unsupported"
	| "webm"
	| "failed"
	| "expired"
	| "needs-key"
	| "paused"
	| "saving"
	| "waiting"
	| "none";
/** The job's Gallery row, if any. */
export type GalleryState = "saved" | "unavailable" | "unavailable-set" | "deleting" | null;

export const jobSummaryState = (job: Pick<ImageJob, "state" | "skipped">): JobSummary["state"] =>
	job.skipped ? "unsent" : job.state;

export type JobSummary = {
	batchId: string | null;
	slot: number | null;
	attempt: number | null;
	taskId: string | null;
	throttled: boolean;
	retryPending: boolean;
	skipped: ImageJob["skipped"];
	id: string;
	provider: ProviderId;
	model: string;
	modelDisplay: ReturnType<typeof modelDisplay>;
	operation: ImageJob["operation"];
	/** Label for a historical edit outside the released operation list. */
	operationLabel?: string;
	/** A local-file edit's upload and edit boundary. */
	filePhase?: NonNullable<ImageJob["file_phase"]>;
	/** Earlier entries in this provider's upload line, when waiting. */
	ahead?: number;
	/** A file edit's references and each file slot's upload outcome by its lowercase name. */
	file?: {
		references: number;
		/** Role counts, or a local-frame video's frames by role (G8c). */
		sources?: SlotSources | FrameSources;
		slots: (FileSlotSummary & { label: string })[];
	};
	state: JobState | "unsent";
	createdAt: number;
	updatedAt: number;
	/** The terminal Activity outcome and time or saved set revision this snapshot reflects. */
	activityEnding: string | null;
	nextReadAt: number | null;
	/** A pending provider cooldown from a skipped job or a throttled video submission. A fresh Review can queue after it. */
	submitAfter: number | null;
	/**
	 * Automatic in a status-check span; resting between spans or while a provider hold runs past
	 * one; manual once automatic reads have ended (G13e).
	 */
	tracking: "automatic" | "resting" | "manual" | "paused" | "done";
	/** When a resting job's automatic checks resume. */
	checksResumeAt: number | null;
	/** What ended a manual job's automatic checks; null for a NULL deadline. */
	trackingEnd: CycleEnd["kind"] | null;
	message: string | null;
	quote: PriceEstimate;
	billing: TaskBilling | null;
	wallet: JobWallet | null;
	expiresAt: number | null;
	canRefresh: boolean;
	canLookup: boolean;
	progress: number | null;
	library: LibraryState;
	/** A held set whose result does not match the request: its status note explains why. */
	unsupportedSet?: true;
	/** Retry download or Download again may arm this job now. */
	retryable: boolean;
	/** An ordered set's requested, delivered and saved counts with each position's outcome. */
	set?: SetSummary;
	/** Retry missing positions may fetch the set's unavailable positions now. */
	missingRetryable: boolean;
	/** The provider's links for this set have expired, so Download again cannot recover it. */
	linksExpired: boolean;
	video: boolean;
	/** A frame job's frames by role, from its stored contract (G8). */
	frames?: string[];
	/** A reference job's references by position, from its stored contract (G8b). */
	references?: string[];
};

const audioPosition = seedanceImageAudioSlots.indexOf("audio") + 1;

type FileSlotSummary = Omit<FileSlotRow, "job_id">;

/**
 * Why a file job stopped before its edit, naming the slots it concerns, by role where it has them.
 * A local-frame video's (G8c) names its frames and says "video" for "edit".
 */
function fileStopMessage(
	job: ImageJob,
	sources: SlotSources | FrameSources | undefined,
	references: "image" | "audio" | "source" | "video" | undefined,
	uploadLabel: (position: number) => string,
) {
	const slot = job.file_stop_slot;
	const what = references || (sources && "frames" in sources) ? "video" : "edit";
	const slotName = (position: number | null) => {
		if (position === null) return "the file";
		if (references === "source") return "the source clip";
		if (references === "audio")
			return position === audioPosition ? "the audio reference" : "the reference image";
		return references ? uploadLabel(position) : labelInSentence(position, sources);
	};
	switch (job.file_stop) {
		case "stage-changed": {
			const name =
				slot === null
					? "The staged file"
					: references === "audio" || references === "source" || references === "video"
						? uploadLabel(slot)
						: slotLabel(slot, sources, references ? "reference image" : "reference");
			return `${capitalised(name)} changed or could not be read after Review, so nothing more was sent.`;
		}
		case "duplicate":
			return `The upload for ${slotName(slot)} returned the same link as ${slotName(job.file_other_slot)}, so the ${what} was not sent.`;
		case "expired-link":
			return slot
				? `The hosted link for ${slotName(slot)} expired before the ${what} was sent.`
				: `A hosted link expired before the ${what} was sent.`;
		case "unusable":
			return slot
				? `The upload for ${slotName(slot)} returned a link the ${what} cannot use.`
				: `The uploaded links do not fit this model's request, so the ${what} was not sent.`;
		case "interrupted":
			return slot
				? `Siluet stopped before ${slotName(slot)} was sent.`
				: `Siluet stopped before the ${what} was sent.`;
		case "key-changed":
			return "The provider key changed while this job was waiting. Nothing was sent.";
		case "cancelled":
			return "Left the upload line. Nothing was sent.";
		case "destination":
			return slot
				? `The provider address could not be verified, so ${slotName(slot)} was not sent.`
				: `The provider address could not be verified, so the ${what} was not sent.`;
		default:
			return null;
	}
}

const rejections: Record<Exclude<Rejection, "media-input">, string> = {
	permission: "Poyo.ai refused this model for this key. The saved key is unchanged.",
	authorization: "The provider rejected the API key or its permissions.",
	validation: "The provider rejected the request parameters.",
	quota: "The provider rejected the submission because of insufficient credits or quota.",
	filtering: "The provider rejected the submission during content review.",
};

// Media wording names what the job sent: frames, a source clip, reference images (every image
// job, including legacy rows without an operation) or, for other video, nothing specific.
type MediaKind =
	| "frame"
	| "source"
	| "reference"
	| "mini-image"
	| "wan-video"
	| "mini-video"
	| "mini-image-audio"
	| "other";
const keyframeOperations: readonly (string | null)[] = seedanceKeyframeOperations.map(
	(entry) => entry.key.operation,
);
function mediaKind(job: ImageJob, video: boolean): MediaKind {
	if (!video) return "reference";
	// A Poyo.ai frame job (G8, G8c) stores its frames in its contract, and a reference job (G8b) how
	// many references it sent.
	if (job.provider === "poyo" && contractWanVideo(job.contract)) return "wan-video";
	if (job.provider !== "toapis")
		return contractFrames(job.contract)
			? "frame"
			: contractReferences(job.contract)
				? "reference"
				: "other";
	const referenceKind = contractSeedanceReferenceKind(job.contract);
	if (job.model === "muse-video" && job.operation === "image-reference-to-video")
		return "reference";
	if (referenceKind === "image") return "mini-image";
	if (referenceKind === "video") return "mini-video";
	if (referenceKind === "image-audio") return "mini-image-audio";
	if (job.operation === seedanceEditOperation.key.operation) return "source";
	return keyframeOperations.includes(job.operation) ? "frame" : "other";
}
const mediaRejections: Record<MediaKind, string> = {
	"wan-video":
		"Poyo.ai could not use the reference video and created no task. Check that the link is public and points to an MP4 or MOV clip lasting 1–15 seconds at 16 fps or more.",
	frame:
		"ToAPIs refused a frame before creating a task. Check that each URL is publicly reachable, points to a readable still image within 30 MB, and has no credentials.",
	source:
		"ToAPIs refused the source clip before creating a task. Check that the URL is publicly reachable, points to a readable MP4 or MOV video that is 2–15 seconds and within the official 50 MB per-file limit (100 MiB platform preparation ceiling), and has no credentials.",
	reference:
		"The provider refused a reference image before creating a task. Check that each URL is public and readable.",
	"mini-image":
		"ToAPIs refused a reference image before creating a task. Check that each URL is publicly reachable, points to a readable JPEG, PNG or WebP within 30 MB, and has no credentials.",
	"mini-video":
		"ToAPIs refused the video reference before creating a task. Check that the URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.",
	// ToAPIs does not say which link it refused, so both slots are named.
	"mini-image-audio":
		"ToAPIs refused the reference image or audio reference before creating a task. Check that both URLs are publicly reachable without credentials, that the image is a JPEG, PNG or WebP within 30 MB, and that the audio is a WAV or MP3 that is 2–15 seconds long and within 15 MB.",
	other: "The provider rejected the request's media input.",
};
/**
 * Poyo.ai's 400 `file_format_error` on a frame body (G8c): a local file's upload, or a link the
 * creator entered (G8).
 */
const poyoFrameRejection = (job: ImageJob) =>
	`Poyo.ai could not read a frame image and created no task. ${job.file_phase ? "Use a JPEG or PNG still." : "Check that each frame link is public and points to a readable still image."}`;
const unreadableMedia: Record<MediaKind, string | null> = {
	frame: "The provider could not read a frame image.",
	source: "The provider could not read the source clip.",
	reference: "The provider could not read one or more reference images.",
	"mini-image": null,
	"wan-video": null,
	"mini-video": null,
	"mini-image-audio": null,
	other: null,
};

/** The Kling series keeps its shipped panel wording for a set Gallery cannot save. */
const klingSeriesNote =
	"The provider returned an unexpected set of panels. Gallery could not save the series.";
const statusNotes: Record<StatusNote, string> = {
	authorization:
		"The provider denied access to this task. Check the original API key and its permissions.",
	"missing-task":
		"The provider could not find this task. Check provider history before reviewing another request.",
	"unknown-status":
		"The provider returned an unrecognized task status. Refresh status to check again.",
	"status-size":
		"The provider result details exceeded the supported size. Refresh status to check again.",
	"held-contract":
		"A newer version of Siluet recorded this job. Update Siluet to check its status.",
	"credential-changed":
		"Status and downloads of unsaved results require the original API key for this job.",
	temporary: "The provider status is temporarily unavailable.",
	"unsupported-video-result":
		"The provider did not return a video result Gallery can save. Check provider history.",
	"multiple-image-result":
		"The provider returned more than one image for a one-image request, so Siluet saved none of them. Check provider history.",
	"unsupported-layers":
		"Gallery could not verify the complete positioned result. Nothing from this result was saved.",
	"unsupported-image-set":
		"The provider's result does not match the requested set: more images than requested, a file that is not an image, unexpected image positions or no images at all. Gallery saved nothing from it. Check provider history.",
	"result-unavailable":
		"The provider has no usable image link. Try again or check provider history.",
};

export function isActive(job: ImageJob) {
	return job.state === "waiting" || job.state === "running";
}

export function storedBilling(job: Pick<ImageJob, "billing" | "business_id">): TaskBilling | null {
	if (!job.billing) return null;
	const billing = JSON.parse(job.billing) as TaskBilling;
	if (!hasCorrelation(job) && (billing.status === "settled" || billing.status === "refunded")) {
		if (billing.credits === null || billing.usd === null) return { status: "unknown" };
		if (
			billing.status === "refunded" &&
			(/[1-9]/.test(billing.credits) || /[1-9]/.test(billing.usd))
		)
			return { status: "conflicting" };
	}
	return billing;
}

function walletSummary(job: ImageJob): JobWallet | null {
	if (job.provider !== "poyo") return null;
	if (job.state === "unknown" && job.file_phase !== "upload-unknown")
		return { status: "unavailable", reason: "uncertain" };
	// An uncertain upload withholds the comparison even after a successful retry.
	if (job.file_phase === "upload-unknown" || job.uncertain_from !== null)
		return { status: "unavailable", reason: "upload-uncertain" };
	if (job.wallet_overlap) return { status: "unavailable", reason: "overlap" };
	if (
		!job.wallet_before ||
		!job.wallet_after ||
		job.wallet_before_at === null ||
		job.wallet_after_at === null
	)
		return job.state === "completed" || job.state === "failed" || job.state === "rejected"
			? { status: "unavailable", reason: "missing" }
			: null;
	const scope: WalletScope = { account: String(job.revision), provider: "poyo", unit: "credits" };
	const comparison = reconcileWallet({
		scope,
		before: { ...scope, amount: job.wallet_before, observedAt: job.wallet_before_at },
		after: { ...scope, amount: job.wallet_after, observedAt: job.wallet_after_at },
		startedAt: job.wallet_before_at,
		finishedAt: job.wallet_after_at,
		overlaps: false,
	});
	return comparison.status === "observed"
		? {
				status: "observed",
				before: comparison.before.amount,
				beforeAt: comparison.before.observedAt,
				afterAt: comparison.after.observedAt,
				after: comparison.after.amount,
				delta: comparison.delta,
			}
		: { status: "unavailable", reason: "missing" };
}

function libraryState(
	job: ImageJob,
	gallery: GalleryState,
	readable: boolean,
	expired: boolean,
): LibraryState {
	if (job.state !== "completed") return "none";
	if (gallery === "saved") return "saved";
	if (gallery === "unavailable") return "unavailable";
	if (job.save_hold) return job.save_hold;
	if (gallery === "unavailable-set" && job.save_due === null) return "unavailable";
	if (expired) return "expired";
	if (job.save_due === null) return "none";
	if (!readable) return "needs-key";
	// A read pause stops automatic Save until Refresh; nothing polls.
	if (isReadPaused(job.pause_reason)) return "paused";
	return job.save_attempt ? "saving" : "waiting";
}

/** Match the recent-job projection in activity-store, including late Save failures. */
function activityEnding(job: ImageJob, gallery: GalleryState): RecentPhase | SaveFailure | null {
	if (job.state === "unknown") return "uncertain";
	if (job.state === "failed" || job.state === "rejected") return "failed";
	if (
		job.state !== "completed" ||
		job.save_due !== null ||
		job.save_attempt !== null ||
		job.save_hold === "removed"
	)
		return null;
	if (job.save_hold !== null) return job.save_hold === "failed" ? "download-failed" : job.save_hold;
	return gallery === "saved" ? "saved" : "completed";
}

/**
 * The status-check cycle as Jobs shows it (G13e). A job rests only when a timer will resume it,
 * and is manual, naming what ended it, when none will.
 */
function trackingCycle(
	job: ImageJob,
	note: StatusNote | null,
	now: number,
): Pick<JobSummary, "tracking" | "checksResumeAt" | "trackingEnd"> {
	const idle = { checksResumeAt: null, trackingEnd: null };
	if (isReadPaused(note)) return { tracking: "paused", ...idle };
	if (!isActive(job)) return { tracking: "done", ...idle };
	const span = cycleSpan(job);
	const next = nextCheckAt(span, job.next_read_at, now, 0);
	if (next === null)
		return { tracking: "manual", checksResumeAt: null, trackingEnd: endOf(span)?.kind ?? null };
	return readsInSpan(span, job.next_read_at, now)
		? { tracking: "automatic", ...idle }
		: { tracking: "resting", checksResumeAt: next, trackingEnd: null };
}

/** A set that saved no member records its outcomes on the job (multi-output image sets spec). */
function failedSet(job: ImageJob): SetSummary | undefined {
	if (!job.save_outcome) return undefined;
	try {
		const parsed = JSON.parse(job.save_outcome) as SetSummary;
		return Array.isArray(parsed.members) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function summarizeJob(
	job: ImageJob,
	readable: boolean,
	now: number,
	gallery: GalleryState = null,
	slots: readonly FileSlotSummary[] = [],
	savedSet?: SetSummary,
	setRevision?: string,
	layerCount?: number,
): JobSummary {
	const canRefresh = job.task_id !== null && readable;
	// A second-role edit's role counts, or a local-frame video's frames (G8c), read defensively:
	// anything else names positions.
	const video = isVideoJob(job);
	const localReferences =
		video &&
		!!job.file_phase &&
		job.provider === h3LocalReferenceKey.provider &&
		job.model === h3LocalReferenceKey.model &&
		job.operation === h3LocalReferenceKey.operation;
	const referenceUploads = localReferences
		? contractReferenceUploads(
				job.contract,
				job.file_references,
				slots.map(({ position }) => position),
			)
		: undefined;
	const localClip =
		video &&
		!!job.file_phase &&
		job.provider === "toapis" &&
		(job.model === seedanceEditOperation.key.model || job.model === flashEditOperation.key.model) &&
		mediaKind(job, video) === "source";
	const localVideos = video && !!job.file_phase && mediaKind(job, video) === "mini-video";
	const localWav = video && !!job.file_phase && mediaKind(job, video) === "mini-image-audio";
	const roles = video && job.file_phase ? contractFrames(job.contract) : undefined;
	const sources: SlotSources | FrameSources | undefined = roles
		? { frames: roles }
		: job.file_phase
			? contractSources(job.contract, job.file_references)
			: undefined;
	// One upload fills every frame its file fills, so its slot names them all.
	const shared =
		referenceUploads?.shared ?? (roles ? contractShared(job.contract) : undefined) ?? {};
	const max = localReferences ? (job.file_references ?? 0) : (roles?.length ?? 0);
	const slotWord = localReferences ? "reference image" : "reference";
	const uploadLabel = (position: number) => {
		if (localVideos) return seedanceReferenceLabel("video", position, referenceCount);
		if (localClip && position === 1) return "Source clip";
		if (localWav && position === audioPosition) return "Audio reference";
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
	const expired = job.expires_at !== null && job.expires_at <= now;
	const library = libraryState(job, gallery, canRefresh, expired);
	const ending = activityEnding(job, gallery);
	// A saved set's counts show only while it is saved; an unavailable revision never stands in
	// for a running or failed Download again.
	const set = library === "saved" ? savedSet : library === "failed" ? failedSet(job) : undefined;
	const linkEnd = set ? linksExpireAt(job) : null;
	const linksExpired = linkEnd !== null && linkEnd <= now;
	const lookupPending = hasCorrelation(job) && hasModelHandoff(job) && job.state === "unknown";
	// A completed set held as unsupported, read from its stored set contract and Save hold, which
	// no later read or key change overwrites. No read can change it, so its reason comes first.
	const unsupportedSet =
		library === "unsupported" && (isKlingSet(job) || contractSetSave(job.contract) !== null);
	const note: StatusNote | null =
		library === "unsupported" && job.operation === layerOperation
			? "unsupported-layers"
			: unsupportedSet
				? "unsupported-image-set"
				: (job.task_id || lookupPending) && !readable
					? "credential-changed"
					: job.pause_reason;
	let message =
		note === "unsupported-image-set" && isKlingSet(job)
			? klingSeriesNote
			: note
				? statusNotes[note]
				: null;
	const referenceCount = video ? contractReferences(job.contract) : undefined;
	if (job.rejection === "media-input") {
		const kind = mediaKind(job, video);
		if (localReferences && job.file_phase === "edit-recorded") {
			const fileAdvice = "Use still JPEG or PNG files.";
			message = `Poyo.ai could not use a reference image and created no task. ${referenceUploads?.allLocal ? fileAdvice : `Check that each public link points to a readable still image. ${fileAdvice}`}`;
		} else if (job.provider === "poyo" && kind === "frame") message = poyoFrameRejection(job);
		else if (toapisWanFrame(job))
			message =
				"ToAPIs refused a frame before creating a task. Check that each frame link is public and points to a readable still image.";
		else if (
			job.provider === "toapis" &&
			kind === "frame" &&
			roles?.length === 1 &&
			roles[0] === "start" &&
			job.file_phase === "edit-recorded"
		)
			message =
				"The Starting frame uploaded successfully. ToAPIs refused it before creating a video task.";
		else if (localVideos && job.file_phase === "edit-recorded")
			message =
				"ToAPIs refused the uploaded video references before creating a task. Check the video limits shown in Review.";
		else if (localWav && job.file_phase === "edit-recorded")
			message =
				"The WAV uploaded successfully. ToAPIs refused the reference image or the uploaded audio before creating a task. Check the image and audio limits shown in Review.";
		else if (localClip && job.file_phase === "edit-recorded")
			message =
				"ToAPIs refused the uploaded clip before creating a task. Check the video limits shown in Review.";
		else if (kind === "source" && job.model === seedanceEditOperation.key.model && !job.file_phase)
			message =
				"ToAPIs refused the source clip before creating a task. Check that the URL is publicly reachable, points to a readable MP4 or MOV video within the official 50 MB per-file limit (100 MiB platform preparation ceiling), and has no credentials. ToAPIs lists 2–30 seconds per clip and 30 seconds total.";
		else if (kind === "mini-video" && (referenceCount ?? 0) > 1)
			message =
				"ToAPIs refused the video references before creating a task. Check that each URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.";
		else message = mediaRejections[kind];
	} else if (job.rejection)
		message =
			job.provider === "toapis" && video && job.rejection === "authorization"
				? "ToAPIs denied this submission."
				: rejections[job.rejection];
	if (localReferences && job.rejection === "quota")
		message =
			job.file_phase === "upload-rejected"
				? "Poyo.ai refused the upload because the account has insufficient credits."
				: "Poyo.ai reported insufficient credits for this generation.";
	if (video && note === "unknown-status")
		message = "Task identity or status could not be verified. Check provider history.";
	if (video && note === "result-unavailable")
		message = "No usable video result was available. Check provider history or Retry download.";
	// Upload-only attempts have no model charge to check.
	if (job.state === "unknown" && hasModelHandoff(job)) {
		if (note === "missing-task") message = "The provider could not find this task.";
		if (lookupPending && note === "unknown-status")
			message = "Task identity or status could not be verified.";
		const warning =
			"This attempt may still cost credits. Check provider history before authorizing another request.";
		message = message ? `${message} ${warning}` : warning;
	}
	if (job.file_stop === "cooldown" && job.retry_at !== null)
		message = `Provider cooldown until ${new Date(job.retry_at).toISOString()}. Review again before queuing.`;
	else if (job.file_stop)
		message =
			fileStopMessage(
				job,
				sources,
				localVideos
					? "video"
					: localClip
						? "source"
						: localWav
							? "audio"
							: localReferences
								? "image"
								: undefined,
				uploadLabel,
			) ?? message;
	else if (job.skipped === "retry-evidence")
		message = "Not submitted. New task evidence ruled out this retry.";
	else if (job.skipped)
		message =
			job.skipped === "cooldown"
				? "Not submitted. A provider cooldown was active. Review again before queuing."
				: "Not submitted. The dispatch window closed before sending.";
	else if (job.throttle && job.batch_id) message = "Not admitted · throttled";
	if (job.state === "failed") {
		const unreadable =
			job.failure_reason === "reference_media_unreadable"
				? unreadableMedia[mediaKind(job, video)]
				: null;
		if (job.transient_failure) {
			const reason =
				job.transient_failure === "service_busy"
					? "The provider reported that its service was busy."
					: "The provider reported a task rate limit.";
			message = message ? `${reason} ${message}` : reason;
		} else if (unreadable) {
			message = message ? `${unreadable} ${message}` : unreadable;
		} else if (mediaKind(job, video) === "source") {
			// Any other edit failure points back at the source limits disclosed at Review,
			// also when a later status read adds its own note.
			const guidance = "Check the source clip against the limits shown at Review.";
			message = message
				? `${guidance} ${message}`
				: `The provider reported that the job failed. ${guidance}`;
		} else message ??= "The provider reported that the job failed.";
	}
	// These terminal phases end a job before its video request, whether the dispatcher stopped it
	// or a restart recovered it.
	const stoppedBeforeGeneration =
		localReferences &&
		(job.file_phase === "unsent" ||
			job.file_phase === "stored" ||
			job.file_phase === "upload-rejected" ||
			job.file_phase === "upload-unknown");
	if (stoppedBeforeGeneration) {
		const acknowledged = slots.filter(
			({ outcome }) => outcome === "stored" || outcome === "unusable",
		).length;
		const unknown = slots.filter(({ outcome }) => outcome === "unknown").length;
		const counts = `${acknowledged} acknowledged ${acknowledged === 1 ? "upload" : "uploads"}${unknown ? ` and ${unknown} unconfirmed` : ""}.`;
		message = `${job.state === "unknown" ? "" : message ? `${message} ` : ""}${counts} No video request was sent.`;
	}
	if ((!message || video) && job.expires_at !== null && job.expires_at <= now)
		message =
			job.operation === layerOperation
				? "The estimated layer link expiry has passed."
				: `The provider's last reported ${video ? "video" : "image"} expiry has passed.`;
	if (library === "saved" && layerCount !== undefined) message = layerCountText(layerCount);
	const cycle = trackingCycle(job, note, now);
	const referenceKind = video && contractSeedanceReferenceKind(job.contract);
	const wanVideo =
		referenceCount === 1 && job.provider === "poyo" && contractWanVideo(job.contract);
	// The image-and-audio key names its slots from its stored per-medium counts (G11c).
	const mediaCounts = video ? contractMediaCounts(job.contract) : undefined;
	return {
		id: job.id,
		batchId: job.batch_id,
		slot: job.slot,
		attempt: job.attempt,
		taskId: job.task_id,
		skipped: job.skipped,
		throttled: !!job.throttle,
		retryPending:
			job.retry_state === "ready" ||
			job.retry_state === "settlement" ||
			job.retry_state === "watch",
		provider: job.provider,
		model: job.model,
		modelDisplay: modelDisplay(job),
		...(job.operation === layerOperation && { operationLabel: "Decompose image" }),
		...(job.provider === flashEditOperation.key.provider &&
			job.model === flashEditOperation.key.model &&
			job.operation === flashEditOperation.key.operation && {
				operationLabel: flashEditOperation.label,
			}),
		...(video &&
			contractFrames(job.contract) && {
				frames: contractFrames(job.contract)?.map((role) => poyoFrameLabels[role]),
			}),
		// A reference job's references by position; their links never return (G8b).
		...(referenceCount && {
			references: Array.from({ length: referenceCount }, (_, index) =>
				referenceKind
					? seedanceReferenceLabel(referenceKind, index + 1, referenceCount)
					: wanVideo
						? "Reference video"
						: poyoReferenceLabel(index + 1),
			),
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
		operation: job.operation,
		state: jobSummaryState(job),
		createdAt: job.created_at,
		updatedAt: job.updated_at ?? job.created_at,
		activityEnding:
			ending && job.phase_changed_at !== null
				? activityEndingKey(
						ending,
						job.phase_changed_at,
						ending === "saved" ? setRevision : undefined,
					)
				: null,
		nextReadAt: job.next_read_at ?? (lookupPending ? job.created_at + 5_000 : null),
		submitAfter:
			(job.skipped === "cooldown" || (video && job.throttle)) &&
			job.retry_at !== null &&
			job.retry_at > now
				? job.retry_at
				: null,
		...cycle,
		message,
		quote: JSON.parse(job.quote) as PriceEstimate,
		billing:
			storedBilling(job) ??
			(job.task_id && job.provider === "toapis" ? { status: "unknown" } : null),
		wallet:
			job.skipped ||
			(job.file_phase === "unsent" && job.uncertain_from === null) ||
			(stoppedBeforeGeneration && job.state !== "unknown" && job.uncertain_from === null) ||
			(job.batch_id && (job.slot !== 1 || job.attempt !== 1))
				? null
				: walletSummary(job),
		expiresAt: job.expires_at,
		canRefresh,
		canLookup: lookupPending && readable,
		progress: job.video_progress ?? null,
		video,
		library,
		retryable:
			canRefresh &&
			!expired &&
			!job.save_attempt &&
			((library === "paused" && job.pause_reason === "status-size") ||
				(!isReadPaused(job.pause_reason) &&
					(library === "failed" || library === "removed" || library === "unavailable"))) &&
			// A set whose every recorded position is final has nothing left to download.
			!(library === "failed" && set?.members.every((member) => member.state !== "unavailable")),
		...(set && { set }),
		...(unsupportedSet && { unsupportedSet: true as const }),
		missingRetryable:
			library === "saved" &&
			!!set?.members.some((member) => member.state === "unavailable") &&
			canRefresh &&
			!linksExpired &&
			!isReadPaused(job.pause_reason) &&
			!job.save_attempt &&
			job.save_due === null,
		linksExpired,
	};
}
