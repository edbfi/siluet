import {
	activityEndingKey,
	type RecentPhase,
	type SaveFailure,
} from "../../../shared/activity/activity";
import { reconcileWallet, type WalletScope } from "../../../shared/billing/wallet";
import type { SetSummary } from "../../../shared/gallery/image-set";
import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { layerOperation } from "../../../shared/gallery/positioned-layers";
import type { FrameSources, SlotSources } from "../../../shared/image-studio/references";
import { modelDisplay } from "../../../shared/media-catalog/model-name";
import { flashEditOperation } from "../../../shared/media-catalog/registry";
import type { PriceEstimate } from "../../../shared/pricing/estimate";
import type { ProviderId } from "../../../shared/providers/connections";
import {
	canLookupSubmission,
	cycleSpan,
	excludedLinkOutcome,
	type ImageJob,
	isReadPaused,
	type JobState,
	returnedInputOutcome,
	type StatusNote,
	unsupportedImageOutcome,
	unverifiedLinkOutcome,
} from "../../db/image-job-store";
import { linksClosed } from "../../db/job-result-links";
import { type CycleEnd, endOf, nextCheckAt, readsInSpan } from "../../db/status-cycle";
import type { TaskBilling } from "../../providers/image-job";
import { contractSetSave } from "../queue/contract";
import { hasPairOutcome } from "../queue/contracts/contract-marker";
import { type FileSlotSummary, jobMedia } from "./media";
import { jobMessage } from "./message";
import { type PairGuidance, pairCycle, pairNote } from "./pair-guidance";
import { linksExpireAt, resultExpiresAt, saveExpired } from "./result-window";
import { displayedBilling, storedBilling } from "./settlement";
import { isActive, jobSummaryState, recoverableSavePause } from "./state";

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
export type GalleryState =
	"verifying" | "saved" | "unavailable" | "unavailable-set" | "deleting" | null;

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
	 * one; manual once automatic reads have ended (G13e). A HappyWan pair with timed checks uses
	 * detail in the overview, and unscheduled when no check is armed or can be offered.
	 */
	tracking: "automatic" | "resting" | "manual" | "paused" | "done" | "detail" | "unscheduled";
	/** When a resting job's automatic checks resume. */
	checksResumeAt: number | null;
	/** What ended a manual job's automatic checks; null for a NULL deadline. */
	trackingEnd: CycleEnd["kind"] | null;
	message: string | null;
	quote: PriceEstimate;
	billing: TaskBilling | null;
	wallet: JobWallet | null;
	expiresAt: number | null;
	/** Uploads, Save and Run again are unavailable. Wan may still allow status checks. */
	extensionClosed?: true;
	/** A dispatched video lacks verifiable input addresses. Only remote delivery is held. */
	inputUnverified?: true;
	/** Save ended over where the link leads, not over the file. */
	withheldLink?: true;
	canRefresh: boolean;
	canLookup: boolean;
	progress: number | null;
	library: LibraryState;
	diskFull?: true;
	retryPreview?: true;
	/** The verified original offered to restore an unavailable Gallery link. */
	previewRevision?: string;
	/** The status note explains why the provider's image response could not be saved. */
	unsupportedImageResult?: true;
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
	if (gallery === "verifying") return "saving";
	if (gallery === "unavailable-set" && job.save_due === null) return "unavailable";
	if (expired) return "expired";
	if (job.save_due === null) return "none";
	if (!readable) return "needs-key";
	// Only an explicit download can resume a paused Save.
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

/** Expose the member report and disk warning independently. Local verification
 * can still be active after the transfer claim has ended. Keep its token private. */
function saveReport(job: ImageJob) {
	if (!job.save_outcome || hasPairOutcome(job.save_outcome)) return;
	try {
		const parsed = JSON.parse(job.save_outcome) as SetSummary & {
			reason?: unknown;
			preview?: unknown;
			captureSet?: unknown;
		};
		const { requested, delivered, saved, members } = parsed;
		return {
			set: Array.isArray(members) ? { requested, delivered, saved, members } : undefined,
			disk: parsed.reason === "disk",
			preview: parsed.preview === true,
			capturing: typeof parsed.captureSet === "string",
		};
	} catch {
		return;
	}
}

const withheldOutcomes = [excludedLinkOutcome, returnedInputOutcome, unverifiedLinkOutcome];

export function summarizeJob(
	job: ImageJob,
	readable: boolean,
	now: number,
	gallery: GalleryState = null,
	slots: readonly FileSlotSummary[] = [],
	savedSet?: SetSummary,
	setRevision?: string,
	layerCount?: number,
	{
		statusClosed = false,
		refreshClosed = false,
		extensionClosed = false,
		inputUnverified = false,
		pairRefreshAt,
		pairGuidance,
	}: {
		statusClosed?: boolean;
		/** Only automatic checks may read this task, so never offer or mention Refresh. */
		refreshClosed?: boolean;
		extensionClosed?: boolean;
		inputUnverified?: boolean;
		// A guarded task without permission to refresh has no date. Other builds omit this field.
		pairRefreshAt?: number | null;
		pairGuidance?: PairGuidance;
	} = {},
): JobSummary {
	const workClosed = statusClosed || extensionClosed;
	const canRefresh = job.task_id !== null && readable && !statusClosed && !refreshClosed;
	const canDownload = canRefresh && !extensionClosed && !inputUnverified && !job.save_attempt;
	const media = jobMedia(job, slots);
	const { video, stoppedBeforeGeneration } = media;
	const expired = saveExpired(job, now);
	const report = saveReport(job);
	const library =
		workClosed && job.save_due !== null && gallery === null && !job.save_hold && !expired
			? "paused"
			: libraryState(job, gallery, canRefresh, expired);
	const retryPreview = !workClosed && library === "failed" && report?.disk && report.preview;
	const ending = activityEnding(job, gallery);
	// A saved set's counts show only while it is saved; an unavailable revision never stands in
	// for a running or failed Download again.
	const failedSet = library === "failed" || library === "removed" ? report?.set : undefined;
	const set =
		library === "saved"
			? savedSet
			: library === "failed" || library === "unsupported"
				? report?.set
				: undefined;
	const missing =
		library === "saved" && !!set?.members.some((member) => member.state === "unavailable");
	const linkEnd = set ? linksExpireAt(job) : null;
	const linksExpired = linkEnd !== null && linkEnd <= now;
	const lookupPending = canLookupSubmission(job);
	// The reason for a Save hold survives later status reads and key changes.
	const unsupportedSet =
		library === "unsupported" && (isKlingSet(job) || contractSetSave(job.contract) !== null);
	const malformedImage = library === "unsupported" && job.save_outcome === unsupportedImageOutcome;
	const returnedInput =
		(library === "unsupported" || library === "failed") &&
		job.save_outcome === returnedInputOutcome;
	// Closed links offer no download, whether the file never arrived, was removed or went missing.
	const closedLinks =
		linksClosed(job) &&
		(library === "failed" ||
			library === "paused" ||
			library === "removed" ||
			library === "unavailable");
	// A replaced key or paused reads are then why Retry download is missing.
	const offersRetry = readable && !isReadPaused(job.pause_reason);
	let note: StatusNote | null = job.pause_reason;
	if (library === "unsupported" && job.operation === layerOperation) note = "unsupported-layers";
	else if (unsupportedSet) note = "unsupported-image-set";
	else if (malformedImage) note = "unsupported-image-result";
	else if (closedLinks) note = "unverified-link";
	else if (returnedInput) note = "returned-input";
	else if (job.save_outcome === excludedLinkOutcome && library === "failed" && offersRetry)
		note = "result-unavailable";
	else if (job.save_outcome === excludedLinkOutcome && library === "unsupported")
		note = "unsupported-video-result";
	else if (job.save_outcome === unverifiedLinkOutcome && library === "unsupported")
		note = "unverified-link";
	else if (pairGuidance?.kind === "key") note = "credential-changed";
	else if (statusClosed && !pairNote(note)) note = null;
	else if (!statusClosed && (job.task_id || lookupPending) && !readable)
		note = "credential-changed";
	else if (
		note === "unsupported-image-result" &&
		(library === "saved" || library === "unsupported" || expired)
	)
		note = null;
	if (inputUnverified && (note === "unsupported-video-result" || note === "result-unavailable"))
		note = null;
	let message = jobMessage(
		job,
		media,
		slots,
		note,
		lookupPending,
		expired,
		library === "saved" ? layerCount : undefined,
		workClosed,
		refreshClosed,
	);
	const { guidance, ...cycle } = pairGuidance
		? pairCycle(job, pairGuidance, note)
		: {
				guidance: closedGuidance(job, pairRefreshAt),
				...trackingCycle(job, statusClosed && isActive(job) ? "held-contract" : note, now),
			};
	if (statusClosed && (job.task_id || lookupPending) && guidance)
		message = message ? `${message} ${guidance}` : guidance;

	let nextReadAt =
		pairRefreshAt ??
		(refreshClosed || (extensionClosed && statusClosed)
			? null
			: (job.next_read_at ?? (lookupPending ? job.created_at + 5_000 : null)));
	if (pairGuidance && pairGuidance.kind !== "overview")
		nextReadAt = pairGuidance.kind === "ready" ? pairGuidance.gate : null;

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
		...media.labels,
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
		...(extensionClosed && { extensionClosed: true as const }),
		...(inputUnverified && { inputUnverified: true as const }),
		nextReadAt,
		submitAfter:
			!extensionClosed &&
			(job.skipped === "cooldown" || (video && job.throttle)) &&
			job.retry_at !== null &&
			job.retry_at > now
				? job.retry_at
				: null,
		...cycle,
		message,
		quote: JSON.parse(job.quote) as PriceEstimate,
		billing:
			displayedBilling(storedBilling(job)) ??
			(job.task_id && job.provider === "toapis" ? { status: "unknown" } : null),
		wallet:
			job.skipped ||
			(job.file_phase === "unsent" && job.uncertain_from === null) ||
			(stoppedBeforeGeneration && job.state !== "unknown" && job.uncertain_from === null) ||
			(job.batch_id && (job.slot !== 1 || job.attempt !== 1))
				? null
				: walletSummary(job),
		expiresAt: resultExpiresAt(job),
		canRefresh: canRefresh || pairGuidance?.kind === "ready" || typeof pairRefreshAt === "number",
		canLookup: lookupPending && readable && !workClosed,
		progress: job.video_progress ?? null,
		video,
		library,
		...(report?.disk && (library === "failed" || missing) && { diskFull: true as const }),
		...(retryPreview && { retryPreview: true as const }),
		retryable:
			canDownload &&
			!retryPreview &&
			!expired &&
			!closedLinks &&
			((library === "paused" && recoverableSavePause(job.pause_reason)) ||
				(!isReadPaused(job.pause_reason) &&
					(library === "failed" || library === "removed" || library === "unavailable"))) &&
			// A set whose every recorded position is final has nothing left to download.
			!failedSet?.members.every((member) => member.state !== "unavailable"),
		...(set && { set }),
		...(library === "unsupported" &&
			withheldOutcomes.includes(job.save_outcome ?? "") && { withheldLink: true as const }),
		...((unsupportedSet || malformedImage) && {
			unsupportedImageResult: true as const,
		}),
		missingRetryable:
			canDownload &&
			missing &&
			!report?.capturing &&
			!linksExpired &&
			!isReadPaused(job.pause_reason) &&
			job.save_due === null,
		linksExpired,
	};
}

function closedGuidance(job: ImageJob, pairRefreshAt?: number | null) {
	if (pairRefreshAt === undefined)
		return "Status checks and downloads from the provider are unavailable in this build.";
	if (pairRefreshAt === null) return "Refresh status is unavailable for this task.";
	if (isActive(job)) return "Use Refresh status to check this task manually.";
}
