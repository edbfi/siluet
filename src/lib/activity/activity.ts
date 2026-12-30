import type { ActivityItem } from "../core/contract";
import { isUnsent, type JobState } from "../core/job";

const states: Record<JobState, { label: string; moving?: true; tone?: "danger" | "warning" }> = {
	uploading: { label: "Uploading", moving: true },
	waiting: { label: "Waiting to send", moving: true },
	submitting: { label: "Sending", moving: true },
	running: { label: "Running", moving: true },
	"needs-input": { label: "Needs input", tone: "warning" },
	saving: { label: "Saving", moving: true },
	done: { label: "Done" },
	"not-saved": { label: "Not saved", moving: true, tone: "warning" },
	failed: { label: "Failed", tone: "danger" },
	uncertain: { label: "Uncertain", tone: "warning" },
	"not-sent": { label: "Not sent", tone: "danger" },
	continued: { label: "Continued" },
};
export const stateTone = ({ state, paused }: ActivityItem) =>
	states[state].tone ?? (paused ? "warning" : undefined);
/** The job changes by itself, so its tab should keep looking. */
export const isMoving = ({ state, paused }: ActivityItem) => !!states[state].moving && !paused;

/** Whole percent done, or null when nobody has said. */
export function percent({ state, progress, upload }: ActivityItem) {
	const value =
		state === "uploading" && upload?.total ? (upload.sent / upload.total) * 100 : progress;
	return value === undefined ? null : Math.floor(Math.min(100, Math.max(0, value)));
}

export function statusText(item: ActivityItem) {
	if (item.paused && isUnsent(item.state)) return "Paused";
	const done = percent(item);
	return isMoving(item) && done !== null
		? `${states[item.state].label} ${done}%`
		: states[item.state].label;
}
