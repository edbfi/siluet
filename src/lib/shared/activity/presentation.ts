import {
	type Activity,
	type ActivityItem,
	type ActivityWait,
	recentJobEndingKey,
	recentWindowMs,
	type SaveFailure,
} from "./activity";

export const phaseLabel = {
	queued: "Queued for upload",
	uploading: "Uploading",
	submitting: "Submitting",
	tracking: "Tracking generation",
	saving: "Saving to Gallery",
	saved: "Saved to Gallery",
	completed: "Completed",
	failed: "Failed",
	uncertain: "Outcome uncertain",
	stopped: "Dispatch stopped",
};

const saveFailureLabel: Record<SaveFailure, string> = {
	"download-failed": "Download failed",
	unsupported: "Result incompatible with Gallery",
	webm: "Gallery cannot save WebM or Matroska files",
};

const waitLabel: Record<ActivityWait, string> = {
	line: "Waiting for the upload slot",
	window: "Waiting for Poyo.ai's upload allowance",
	hold: "Waiting for the provider",
	backoff: "Waiting to retry upload",
};

export function uploadLineStatus(ahead?: number) {
	return ahead
		? `${waitLabel.line} · ${ahead} upload ${ahead === 1 ? "entry" : "entries"} ahead`
		: waitLabel.line;
}

export function activityStatus(item: ActivityItem, includeDetails = true) {
	if ("dispatch" in item) {
		const status = item.members.length ? `${item.members.length} active` : "Awaiting dispatch";
		return `${status} · ${item.requests} ${item.requests === 1 ? "request" : "requests"}`;
	}
	if ("files" in item && item.ahead !== null) return uploadLineStatus(item.ahead);
	if (!("files" in item) || (item.phase !== "uploading" && !item.wait))
		return phaseLabel[item.phase];
	const phase = item.wait
		? waitLabel[item.wait]
		: item.confirming
			? "Confirming upload"
			: phaseLabel[item.phase];
	if (!includeDetails) return phase;
	const file = item.position !== null ? ` · file ${item.position}` : "";
	const attempt = item.attempt && item.attempt > 1 ? ` · attempt ${item.attempt}` : "";
	return `${phase}${file}${attempt}`;
}

export function activityFigure(item: ActivityItem) {
	if ("dispatch" in item) return null;
	if (item.phase === "tracking" && "progress" in item) return item.progress ?? null;
	if (
		item.phase === "uploading" &&
		"files" in item &&
		!item.confirming &&
		!item.wait &&
		item.total &&
		item.sent !== null
	)
		return Math.round((100 * item.sent) / item.total);
	return null;
}

/** Approximate file bytes produced by the transfer, in the same unit for both counts. */
export function activityBytes(item: ActivityItem) {
	if (!("files" in item) || item.total === null || item.sent === null) return undefined;
	const { sent, total } = item;
	if (total < 1_000_000) return `About ${sent} of ${total} bytes sent`;
	const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
	return `About ${mb(sent)} of ${mb(total)} MB sent`;
}

export const jobLabel = (name: string, job: string) => `${name} job ${job.slice(0, 8)}`;
const dispatchLabel = (name: string, id: string) => `${name} dispatch ${id.slice(0, 8)}`;
export const attemptLabel = (position: number, attempt: number) =>
	`request ${position}, attempt ${attempt}`;
export const dispatchAttempt = (name: string, id: string, position: number, attempt: number) =>
	`${dispatchLabel(name, id)}, ${attemptLabel(position, attempt)}`;

/** A tab announces new transitions, including jobs that finish between two polls. */
export function activityAnnouncements(started: number) {
	const phases = new Map<string, { stamp: string; observed: number }>();
	const endings = new Map<string, number>();
	return ({ items, recent }: Activity, now = Date.now()) => {
		const messages: string[] = [];
		const cutoff = now - recentWindowMs;
		for (const [key, time] of endings) if (time <= cutoff) endings.delete(key);
		for (const [job, event] of phases) if (event.observed <= cutoff) phases.delete(job);
		function phase(job: string, since: number, label: string, status: string) {
			const stamp = `${since}:${status}`;
			if (phases.get(job)?.stamp !== stamp) messages.push(`${label}. ${status}.`);
			phases.set(job, { stamp, observed: now });
		}
		for (const item of items) {
			if ("dispatch" in item) {
				if (item.members.length) phases.delete(item.dispatch);
				else
					phase(
						item.dispatch,
						item.since,
						dispatchLabel(item.name, item.dispatch),
						"Awaiting dispatch",
					);
				for (const member of item.members)
					phase(
						member.job,
						member.since,
						dispatchAttempt(item.name, item.dispatch, member.position, member.attempt),
						phaseLabel[member.phase],
					);
			} else {
				const status =
					"files" in item && item.ahead !== null ? waitLabel.line : activityStatus(item);
				phase(item.job, item.since, jobLabel(item.name, item.job), status);
			}
		}
		for (const ending of [...recent].reverse()) {
			const key =
				ending.phase === "stopped"
					? `${ending.dispatch}:${ending.time}:stopped`
					: `${ending.job}:${recentJobEndingKey(ending)}`;
			if (endings.has(key) || ending.time < started) continue;
			endings.set(key, ending.time);
			const label =
				ending.phase === "stopped"
					? dispatchLabel(ending.name, ending.dispatch)
					: ending.dispatch === undefined
						? jobLabel(ending.name, ending.job)
						: dispatchAttempt(ending.name, ending.dispatch, ending.position, ending.attempt);
			const status =
				ending.phase !== "stopped" && ending.saveFailure
					? saveFailureLabel[ending.saveFailure]
					: phaseLabel[ending.phase];
			messages.push(`${label}. ${status}.`);
		}
		return messages.join(" ");
	};
}
