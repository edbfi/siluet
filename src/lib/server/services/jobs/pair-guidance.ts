import { sql } from "drizzle-orm";
import { isFresh } from "../../../shared/providers/inventory";
import { automaticDue, cycleSpan, type ImageJob, isReadPaused } from "../../db/image-job-store";
import { endOf, nextCheckAt, readsInSpan } from "../../db/status-cycle";
import { isActive } from "./state";
import type { JobSummary } from "./summary";

export type PairGuidance =
	| { kind: "overview" | "hidden" | "key" | "listing" | "blocked" }
	| {
			kind: "ready";
			gate: number;
			checkedAt: number;
			at: number;
			timer: number | "checking" | null;
	  };

/** A closed build's own notes do not stop a pair's checks. */
export function pairNote(note: ImageJob["pause_reason"]) {
	return note === "held-contract" || note === "credential-changed" ? null : note;
}
/** The notes that `pairNote` ignores. */
export const closedNoteSql = sql`image_job.pause_reason IN ('held-contract','credential-changed')`;

type Guidance = Pick<JobSummary, "tracking" | "checksResumeAt" | "trackingEnd"> & {
	guidance?: string;
};

// A scheduled wake still has to pass the shared provider gate and inventory check.
// Only the manual cooldown determines when the Refresh button can be used.
export function pairCycle(
	job: ImageJob,
	access: PairGuidance,
	note: ImageJob["pause_reason"],
): Guidance {
	const idle = { checksResumeAt: null, trackingEnd: null };
	const unavailable = "Refresh status is unavailable for this task.";
	const manual = "Use Refresh status to check this task manually.";
	if (access.kind === "hidden") return { ...idle, tracking: "paused", guidance: unavailable };
	if (access.kind === "key") return { ...idle, tracking: "paused" };
	const paused = isReadPaused(note);
	if (access.kind === "blocked" || access.kind === "listing")
		return {
			...idle,
			tracking: paused ? "paused" : "unscheduled",
			guidance:
				access.kind === "listing"
					? "Check the ToAPIs model list again before refreshing this task."
					: unavailable,
		};
	if (!isActive(job))
		return {
			...idle,
			tracking: paused ? "paused" : "done",
			guidance: "Open the job for file and status details.",
		};
	if (paused)
		return { ...idle, tracking: "paused", ...(access.kind === "ready" && { guidance: manual }) };
	if (access.kind !== "ready")
		return { ...idle, tracking: "detail", guidance: "Open the job for status check details." };
	const now = access.at;
	const span = cycleSpan(job);
	const end = endOf(span);
	const none: Guidance = {
		...idle,
		tracking: "unscheduled",
		guidance: `No automatic check is scheduled. ${manual}`,
	};
	if (
		!end ||
		!Number.isSafeInteger(end.endAt) ||
		end.endAt < 0 ||
		end.endAt > 8.64e15 ||
		(end.endAt === 0 && job.expires_at !== 0)
	)
		return none;
	if (end.endAt <= now) return { ...idle, tracking: "manual", trackingEnd: end.kind };
	if (access.timer === "checking")
		return { ...idle, tracking: "automatic", guidance: "Checking status now." };
	const due = automaticDue(job, now);
	if (access.timer === null || due === null) return none;
	const next = nextCheckAt(span, due, now, Math.max(access.timer, access.gate));
	if (next === null || !Number.isSafeInteger(next) || next > 8.64e15) return none;
	if (!isFresh(access.checkedAt, next))
		return {
			...none,
			guidance: "Check the ToAPIs model list again to keep automatic checks running.",
		};
	return readsInSpan(span, next, now)
		? { ...idle, tracking: "automatic", guidance: "Automatic status checks are on." }
		: { ...idle, tracking: "resting", checksResumeAt: next };
}
