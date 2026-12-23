import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { layerCountText, layerOperation } from "../../../shared/gallery/positioned-layers";
import { labelInSentence, sentNoun, slotLabel } from "../../../shared/image-studio/references";
import { isGeminiOmniModel } from "../../../shared/media-catalog/gemini-omni";
import { isHailuoModel } from "../../../shared/media-catalog/hailuo";
import { isLegacyKlingFrameJob } from "../../../shared/media-catalog/legacy-kling-frames";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { isViduFrameJob } from "../../../shared/media-catalog/vidu-frames";
import { capitalised } from "../../../shared/text";
import { toapisWanFrame } from "../../../shared/video-studio/wan-frames";
import {
	excludedLinkOutcome,
	hasModelHandoff,
	type ImageJob,
	type StatusNote,
} from "../../db/image-job-store";
import { nanoBindingPrefix } from "../../db/nano-continuation";
import type { Rejection } from "../../providers/image-job";
import { isProductionOriginal, isSharedOriginal } from "../queue/review-signature";
import type { FileSlotSummary, JobMedia, MediaKind } from "./media";

/**
 * Why a file job stopped before its edit, naming the slots it concerns, by role where it has them.
 * A local-frame video's (G8c) names its frames and says "video" for "edit". Elements alone say "generation".
 */
function fileStopMessage(job: ImageJob, media: JobMedia) {
	const { local: references, sources, uploadLabel, referenceCount } = media;
	const slot = job.file_stop_slot;
	const what = sentNoun(sources, !!references || (!!sources && "frames" in sources));
	const slotName = (position: number | null) => {
		if (position === null) return "the file";
		if (references === "source") return "the source clip";
		if (references === "audio") {
			const label = uploadLabel(position).toLowerCase();
			return referenceCount === 1 || position === (referenceCount ?? 0) + 1
				? `the ${label}`
				: label;
		}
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

const mediaRejections: Record<MediaKind, string> = {
	"toapis-happywan-audio":
		"ToAPIs refused the references before creating a task. Check the image and audio links and the limits shown in Review.",
	"happywan-audio":
		"Poyo.ai could not use a reference image or the audio clip and created no task. Check the public links and file limits shown in Review.",
	"wan-video":
		"Poyo.ai could not use the reference video and created no task. Check that the link is public and points to an MP4 or MOV clip lasting 1–15 seconds at 16 fps or more.",
	"ext-mixed":
		"ToAPIs refused a reference before creating a task. Check that each link is public and points to a readable image, video or audio file.",
	"omni-clips":
		"Poyo.ai could not use a reference and created no task. Check that each link is public and each clip fits the length shown in Review.",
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
	"toapis-happywan-audio": "ToAPIs could not read the references.",
	"happywan-audio": "The provider could not read a reference image or the audio clip.",
	"wan-video": null,
	"omni-clips": null,
	"ext-mixed": null,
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
	"private-task-id":
		"Siluet withheld the task ID to protect your privacy and cannot check this submission. You may still be charged. Check provider history before authorizing another request.",
	"unknown-status": "The provider returned an unrecognized task status.",
	"status-size": "The provider result details exceeded the supported size.",
	"held-contract":
		"A newer version of Siluet recorded this job. Update Siluet to check its status.",
	"credential-changed":
		"Status and downloads of unsaved results require the original API key for this job.",
	temporary: "The provider status is temporarily unavailable.",
	"unsupported-video-result":
		"The provider did not return a video result Gallery can save. Check provider history.",
	"returned-input":
		"The returned link matches a video or audio file you submitted, so Siluet didn’t save it. Check provider history.",
	"unverified-link":
		"Siluet can no longer check this job’s links against your inputs, so it can’t save this video. Check provider history.",
	"multiple-image-result":
		"The provider returned more than one image for a one-image request, so Siluet saved none of them. Check provider history.",
	"unsupported-layers":
		"Gallery could not verify the complete positioned result. Nothing from this result was saved.",
	"unsupported-image-result":
		"The provider did not return a single image result. Gallery saved nothing. Check provider history.",
	"unsupported-image-set":
		"The provider's result does not match the requested set: more images than requested, a file that is not an image, unexpected image positions or no images at all. Gallery saved nothing from it. Check provider history.",
	"result-unavailable":
		"The provider has no usable image link. Try again or check provider history.",
};

function mediaRejection(job: ImageJob, media: JobMedia) {
	const { kind, local, referenceUploads, roles, referenceCount } = media;
	if (local === "image" && job.file_phase === "edit-recorded") {
		const fileAdvice = "Use still JPEG or PNG files.";
		return `Poyo.ai could not use a reference image and created no task. ${referenceUploads?.allLocal ? fileAdvice : `Check that each public link points to a readable still image. ${fileAdvice}`}`;
	}
	if (job.provider === "poyo" && kind === "frame") return poyoFrameRejection(job);
	if (job.provider === "toapis" && job.model === "wan2.6")
		return "ToAPIs refused the media before creating a task. Check that each link is public and the files meet the limits shown in Review.";
	if (job.provider === "toapis" && isGeminiOmniModel(job.model) && kind === "frame")
		return "ToAPIs refused the starting image before creating a task. Check that the link is public and the image is readable.";
	if (
		job.provider === "toapis" &&
		(job.model === "happyhorse-1.1" || job.model === "kling-4.0-flash") &&
		kind === "frame"
	)
		return "ToAPIs refused the starting frame before creating a task. Check that the public link points to a readable image within the limits shown in Review.";
	if (job.provider === "toapis" && job.model === "magi-2" && kind === "frame")
		return "ToAPIs refused a frame before creating a task. Check that each link is public and points to a readable JPEG, PNG or WebP image without requiring credentials.";
	if (
		(job.provider === "toapis" &&
			(job.model === "grok-video-1.5" || job.model === "kling-v3-omni") &&
			kind === "frame") ||
		toapisWanFrame(job) ||
		isLegacyKlingFrameJob(job) ||
		isViduFrameJob(job) ||
		(job.provider === "toapis" && kind === "frame" && isHailuoModel(job.model))
	)
		return "ToAPIs refused a frame before creating a task. Check that each frame link is public and points to a readable still image.";
	if (
		job.provider === "toapis" &&
		kind === "frame" &&
		roles?.length === 1 &&
		roles[0] === "start" &&
		job.file_phase === "edit-recorded"
	)
		return "The Starting frame uploaded successfully. ToAPIs refused it before creating a video task.";
	if (local === "video" && job.file_phase === "edit-recorded")
		return "ToAPIs refused the uploaded video references before creating a task. Check the video limits shown in Review.";
	if (local === "audio" && job.file_phase === "edit-recorded")
		return `The WAV uploaded successfully. ToAPIs refused ${referenceCount === 1 ? "the" : "a"} reference image or the uploaded audio before creating a task. Check the image and audio limits shown in Review.`;
	if (kind === "mini-image-audio" && (media.labels.references?.length ?? 0) > 2)
		return "ToAPIs refused a reference image or audio clip before creating a task. Check that each URL is publicly reachable without credentials, that each image is a JPEG, PNG or WebP within 30 MB, and that each audio clip is a WAV or MP3 file lasting 2–15 seconds and within 15 MB.";
	if (local === "source" && job.file_phase === "edit-recorded")
		return "ToAPIs refused the uploaded clip before creating a task. Check the video limits shown in Review.";
	if (kind === "source" && job.model === seedanceEditOperation.key.model && !job.file_phase)
		return "ToAPIs refused the source clip before creating a task. Check that the URL is publicly reachable, points to a readable MP4 or MOV video within the official 50 MB per-file limit (100 MiB platform preparation ceiling), and has no credentials. ToAPIs lists 2–30 seconds per clip and 30 seconds total.";
	if (kind === "mini-video" && (referenceCount ?? 0) > 1)
		return "ToAPIs refused the video references before creating a task. Check that each URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.";
	return mediaRejections[kind];
}

/** A file stop takes precedence over a submission note. Later outcomes can supersede both. */
export function jobMessage(
	job: ImageJob & { dispatch_started_at?: number | null },
	media: JobMedia,
	slots: readonly FileSlotSummary[],
	note: StatusNote | null,
	lookupPending: boolean,
	expired: boolean,
	savedLayers: number | undefined,
	workClosed: boolean,
	refreshClosed: boolean,
) {
	const { video, kind, local, stoppedBeforeGeneration } = media;
	let message =
		note === "unsupported-image-set" && isKlingSet(job)
			? klingSeriesNote
			: note
				? statusNotes[note]
				: null;
	if (
		!workClosed &&
		!refreshClosed &&
		(note === "unknown-status" || note === "status-size") &&
		job.state !== "completed"
	)
		message += " Refresh status to check again.";
	if (note === "unsupported-image-result" && job.save_hold !== "unsupported")
		message =
			"The latest status did not include a single image. Refresh the job before retrying the download.";
	if (job.rejection === "media-input") message = mediaRejection(job, media);
	else if (job.rejection)
		message =
			job.provider === "toapis" && video && job.rejection === "authorization"
				? "ToAPIs denied this submission."
				: rejections[job.rejection];
	if (local === "image" && job.rejection === "quota")
		message =
			job.file_phase === "upload-rejected"
				? "Poyo.ai refused the upload because the account has insufficient credits."
				: "Poyo.ai reported insufficient credits for this generation.";
	if (video && note === "unknown-status")
		message = "Task identity or status could not be verified. Check provider history.";
	if (video && note === "result-unavailable")
		message =
			job.save_hold === "unsupported" || job.save_hold === "webm"
				? statusNotes["unsupported-video-result"]
				: workClosed
					? "No usable video result was available. Check provider history."
					: "No usable video result was available. Check provider history or Retry download.";
	// Upload-only attempts have no model charge to check.
	if (job.state === "unknown" && hasModelHandoff(job) && note !== "private-task-id") {
		if (note === "missing-task") message = "The provider could not find this task.";
		if (lookupPending && note === "unknown-status")
			message = "Task identity or status could not be verified.";
		const warning =
			"This attempt may still cost credits. Check provider history before authorizing another request.";
		message = message ? `${message} ${warning}` : warning;
	}
	const reason = job.file_stop ?? job.skipped;
	if (reason === "continuation-refused" || reason === "continuation-unconfirmed") {
		message =
			reason === "continuation-refused"
				? "ToAPIs declined this follow-up."
				: "Siluet could not confirm that ToAPIs allows this follow-up.";
		message += " No generation request was sent.";
	} else if (
		(job.file_stop === "cooldown" ||
			(job.skipped === "cooldown" && job.binding?.startsWith(nanoBindingPrefix))) &&
		job.retry_at !== null
	) {
		message = `Provider cooldown until ${new Date(job.retry_at).toISOString()}. Review again before queuing.`;
	} else if (job.file_stop) message = fileStopMessage(job, media) ?? message;
	else if (job.skipped === "retry-evidence")
		message = "Not submitted. New task evidence ruled out this retry.";
	else if (job.skipped)
		message =
			job.skipped === "cooldown"
				? "Not submitted. A provider cooldown was active. Review again before queuing."
				: "Not submitted. The dispatch window closed before sending.";
	else if (job.throttle && job.batch_id) message = "Not admitted · throttled";
	if (
		(reason === "continuation-refused" ||
			reason === "continuation-unconfirmed" ||
			(job.file_stop && job.binding?.startsWith(nanoBindingPrefix))) &&
		// Before dispatch, a shared copy can only be another job's upload.
		job.dispatch_started_at !== null &&
		slots.some((slot) => slot.outcome !== "unsent")
	) {
		if (reason === "cancelled")
			message = "A required upload was cancelled. No generation request was sent.";
		if (reason === "key-changed")
			message = "The provider key changed. No generation request was sent.";
		message = message
			? `${message} Uploads may still cost credits.`
			: "Uploads may still cost credits.";
	}
	if (job.state === "failed") {
		const unreadable =
			job.failure_reason === "reference_media_unreadable" ? unreadableMedia[kind] : null;
		if (job.transient_failure) {
			const reason =
				job.transient_failure === "service_busy"
					? "The provider reported that its service was busy."
					: "The provider reported a task rate limit.";
			message = message ? `${reason} ${message}` : reason;
		} else if (unreadable) {
			message = message ? `${unreadable} ${message}` : unreadable;
		} else if (kind === "source") {
			// Any other edit failure points back at the source limits disclosed at Review,
			// also when a later status read adds its own note.
			const guidance = "Check the source clip against the limits shown at Review.";
			message = message
				? `${guidance} ${message}`
				: `The provider reported that the job failed. ${guidance}`;
		} else message ??= "The provider reported that the job failed.";
	}
	if (stoppedBeforeGeneration) {
		const acknowledged = slots.filter(
			({ outcome }) => outcome === "stored" || outcome === "unusable",
		).length;
		const unknown = slots.filter(({ outcome }) => outcome === "unknown").length;
		const counts = `${acknowledged} acknowledged ${acknowledged === 1 ? "upload" : "uploads"}${unknown ? ` and ${unknown} unconfirmed` : ""}.`;
		message = `${job.state === "unknown" ? "" : message ? `${message} ` : ""}${counts} No video request was sent.`;
	}
	// A shared task can reach retention without ever producing a file.
	if (isSharedOriginal(job.id) && job.state !== "completed") return message;
	if (expired && isProductionOriginal(job.id) && (!message || note === "result-unavailable"))
		return `The time to retrieve this ${video ? "video" : "image"} has passed.`;
	// These reasons are final whatever the link's age. Any other gives way to the expiry.
	const final =
		note === "returned-input" ||
		note === "unverified-link" ||
		(note === "unsupported-video-result" && job.save_outcome === excludedLinkOutcome);
	if ((!message || (video && !final)) && expired)
		message =
			job.operation === layerOperation
				? "New layer links cannot restart the Gallery download."
				: `The provider's last reported ${video ? "video" : "image"} expiry has passed.`;

	return savedLayers === undefined ? message : layerCountText(savedLayers);
}
