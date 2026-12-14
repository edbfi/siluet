import { cycleSpan, type ImageJob, isReadPaused, isVideoJob } from "../../db/image-job-store";
import { nextCheckAt } from "../../db/status-cycle";
import { isActive } from "./summary";

// setTimeout's longest delay; a later read wakes early, reads nothing and re-arms.
const maxTimerMs = 2_147_483_647;

export function scheduleReadTimer(read: () => Promise<void>, delay: number) {
	const timer = setTimeout(() => void read(), Math.min(maxTimerMs, delay)).unref();
	return () => clearTimeout(timer);
}

export const initialWait = { poyo: 2_000, toapis: 5_000 };
export const intervalJitter = { poyo: 3_000, toapis: 5_000 };
// ToAPIs `tasks/video-status.md`, for `in_progress`: "Wait 10-15 seconds" (G13e).
const runningVideoWait = { initial: 10_000, jitter: 5_000 };

/**
 * The wait before a job's next read. A ToAPIs video waits 10–15 s once its stored state is
 * running, so the first `in_progress` read lags by one interval.
 */
export function readInterval(job: ImageJob, random: () => number) {
	const wait =
		job.provider === "toapis" && isVideoJob(job) && job.state === "running"
			? runningVideoWait
			: { initial: initialWait[job.provider], jitter: intervalJitter[job.provider] };
	return wait.initial + Math.floor(random() * (wait.jitter + 1));
}

export function autoTrack(job: ImageJob) {
	if (job.pause_reason === "credential-changed") return false;
	return (
		(isActive(job) && !isReadPaused(job.pause_reason)) ||
		job.retry_state === "watch" ||
		job.retry_state === "settlement"
	);
}

export function createPolling(
	now: () => number,
	scheduleRead: typeof scheduleReadTimer,
	refresh: (id: string) => Promise<unknown>,
) {
	const timers = new Map<string, () => void>();
	let closed = false;
	function cancelTimer(id: string) {
		timers.get(id)?.();
		timers.delete(id);
	}

	function schedule(job: ImageJob, earliest = 0) {
		cancelTimer(job.id);
		if (closed || !autoTrack(job) || job.next_read_at === null) return;
		const due = nextCheckAt(cycleSpan(job), job.next_read_at, now(), earliest);
		if (due === null) return;
		const cancel = scheduleRead(
			async () => {
				timers.delete(job.id);
				await refresh(job.id).catch(() => schedule(job, now() + initialWait[job.provider]));
			},
			Math.min(maxTimerMs, Math.max(0, due - now())),
		);
		timers.set(job.id, cancel);
	}

	return {
		schedule,
		close() {
			closed = true;
			for (const cancel of timers.values()) cancel();
			timers.clear();
		},
	};
}
