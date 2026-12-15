import { layerOperation } from "../../../shared/gallery/positioned-layers";
import {
	hasCorrelation,
	type ImageJob,
	isReadPaused,
	isVideoJob,
	type SaveHold,
	type StatusNote,
} from "../../db/image-job-store";
import { retryTime } from "../../db/provider-gate";
import type {
	PositionedEntry,
	SetEntry,
	TaskBilling,
	TaskFailureReason,
	TaskObservation,
} from "../../providers/image-job";
import { hasSetBinding } from "../queue/contracts/original-set-binding";
import { retryDelay } from "../queue/submit-gate";
import { poyoResultWindowMs, saveExpiresAt } from "./result-window";
import { mergeBilling, storedBilling } from "./settlement";
import { isActive } from "./state";

function automaticRetryState(
	job: ImageJob,
	observation: TaskObservation,
	billing: TaskBilling | null,
) {
	if (!job.retry_state || job.retry_state === "done") return job.retry_state;
	if (
		job.completion_seen ||
		observation.kind === "paused" ||
		billing?.status === "settled" ||
		billing?.status === "conflicting"
	)
		return "done";
	if (observation.kind !== "observed") return job.retry_state;
	if (
		(job.retry_state !== "watch" && observation.state !== "failed") ||
		observation.state === "completed" ||
		observation.billing?.status === "settled" ||
		observation.billing?.status === "conflicting"
	)
		return "done";
	if (observation.state !== "failed") return job.retry_state;
	if (!observation.transientFailure) return "done";
	if (observation.billing?.status === "refunded") return "ready";
	return observation.settlementPending ? "settlement" : "done";
}

// Only the observer that reserved an automatic read may alter this evidence.
export function retryEvidence(
	job: ImageJob,
	observation: TaskObservation,
	billing: TaskBilling | null,
	finished: number,
	random: () => number,
): { state: ImageJob["retry_state"]; at: number | null } {
	const state = automaticRetryState(job, observation, billing);
	if (state !== "ready") return { state, at: null };
	if (job.retry_state === "ready") return { state, at: job.retry_at };
	const at = Math.max(
		finished + retryDelay(job.attempt ?? 1, random),
		retryTime(observation.retryAfter, finished),
	);
	return { state, at };
}

/**
 * What a status read records. `closesAt` is the end of the status-check span open when an
 * automatic read was reserved (G13e): an ordinary delay never crosses it, so after an automatic
 * read a later next read always comes from a provider `Retry-After`. It is `Infinity` for Refresh,
 * Check submission and Save reads, and for any read started outside an open span.
 */
export function statusUpdate(
	job: ImageJob,
	observation: TaskObservation,
	now: number,
	interval: number,
	closesAt = Infinity,
) {
	const failures = observation.kind === "temporary" ? Math.min(job.read_failures + 1, 8) : 0;
	const delay = Math.min(60_000, interval * 2 ** failures);
	const ordinary = Math.min(now + delay, closesAt);
	let note: StatusNote | null = null;
	let state = job.state;
	let failureReason: TaskFailureReason | null = null;
	let billing = storedBilling(job);
	let expiresAt = job.expires_at;
	let resultUrl: string | null = null;
	let resultSet: readonly SetEntry[] | undefined;
	let positionedLayers: readonly PositionedEntry[] | undefined;
	let saveHold: SaveHold | null = null;

	if (observation.kind === "paused") note = observation.reason;
	if (observation.kind === "temporary")
		note = isReadPaused(job.pause_reason) ? job.pause_reason : "temporary";
	if (observation.kind === "observed") {
		const terminalConflict =
			job.provider === "toapis" &&
			((job.state === "completed" && observation.state === "failed") ||
				(job.state === "failed" && observation.state === "completed"));
		const regressedLayer =
			job.operation === layerOperation &&
			job.state === "running" &&
			observation.state === "waiting";
		const validTransition =
			!regressedLayer &&
			(isActive(job) ||
				(hasCorrelation(job) && job.state === "unknown") ||
				job.state === observation.state);
		const merged = mergeBilling(billing, observation.billing, terminalConflict);
		if (validTransition || merged?.status === "conflicting") billing = merged;

		// A completed batch result is still available to save even if its charge is disputed.
		if (
			validTransition ||
			(terminalConflict && job.batch_id && observation.state === "completed")
		) {
			state = observation.state;
			failureReason = observation.failureReason;
			expiresAt = observation.expiresAt ?? job.expires_at;
			if (state === "completed") {
				if (job.operation === layerOperation) {
					// The Poyo guide caps file URLs at one day and media retention at three days.
					// A later successful status read does not prove that the links were renewed.
					expiresAt ??= Math.min(
						now + 86_400_000,
						(job.submission_recorded_at ?? job.created_at) + poyoResultWindowMs,
					);
				}
				// A guarded Poyo set can reach its cutoff during this read without a provider timestamp.
				const deadline = expiresAt ?? saveExpiresAt(job);
				const expired = deadline !== null && deadline <= now;
				resultUrl = expired ? null : observation.resultUrl;
				resultSet = expired ? undefined : observation.resultSet;
				positionedLayers = expired ? undefined : observation.positionedLayers;
				const unsupported =
					observation.unsupportedVideoResult ||
					observation.multipleImageResult ||
					observation.unsupportedImageSet ||
					observation.unsupportedLayers;
				if (!resultUrl && !resultSet && !positionedLayers)
					note = observation.unsupportedLayers
						? "unsupported-layers"
						: observation.unsupportedVideoResult
							? "unsupported-video-result"
							: observation.multipleImageResult
								? "multiple-image-result"
								: observation.unsupportedImageSet
									? "unsupported-image-set"
									: "result-unavailable";
				// A link-less first completion shows its final state at once; the worker clears an expired one.
				if (observation.unsupportedImageSet && hasSetBinding(job)) saveHold = "unsupported";
				else if (!resultUrl && !resultSet && !positionedLayers && !expired)
					saveHold = unsupported ? "unsupported" : "failed";
			}
		} else {
			note = "unknown-status";
		}
	}

	return {
		update: {
			completedObservation: observation.kind === "observed" && observation.state === "completed",
			state,
			billing,
			expiresAt,
			note,
			failureReason,
			transientFailure:
				observation.kind === "observed" && state === "failed"
					? (observation.transientFailure ?? null)
					: null,
			failures,
			nextReadAt:
				observation.kind === "observed" && !isVideoJob(job)
					? ordinary
					: Math.max(
							ordinary,
							observation.retryAfter === null ? 0 : retryTime(observation.retryAfter, now),
						),
			saveHold,
		},
		resultUrl,
		...(resultSet && { resultSet }),
		...(positionedLayers && { positionedLayers }),
	};
}
