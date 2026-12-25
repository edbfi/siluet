import type { JobState } from "../core/job";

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
};

/** What `GET /activity` answers. It never holds a prompt, file name, link or provider text. */
export type Activity = {
	/** Jobs that are under way or need the owner, most urgent first. */
	items: ActivityItem[];
	/** How many more there are. */
	more: number;
};
