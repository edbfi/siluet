import { isUnsent, type JobState } from "../core/job";

/** Bytes of a file handed over so far. */
export type Transfer = { sent: number; total: number };

export type ActivityItem = {
	job: string;
	/** The model's name. */
	title: string;
	/** The provider's name. */
	provider: string;
	state: JobState;
	/** Percent, as the provider reports it. */
	progress?: number;
	upload?: Transfer;
	/** Nothing more happens until the owner acts. */
	paused?: true;
};

/** What `GET /activity` answers. It never holds a prompt, file name, link or provider text. */
export type Activity = {
	/** Jobs that are under way or need the owner, most urgent first. */
	items: ActivityItem[];
	/** How many more there are. */
	more: number;
	/** Ended jobs whose charge is still awaited. */
	charging: string[];
	/** The version of the models and prices, as a studio page shows it. */
	catalog: string;
};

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
