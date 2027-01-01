import type { JobState } from "./job";

export const maxLibraryIds = 200;

export type LibraryFilters = {
	model?: string;
	provider?: string;
	kind?: "image" | "video" | "other";
	from?: string;
	to?: string;
	state?: JobState;
	/** Private, sent in the request body only. */
	prompt?: string;
};

export type LibrarySearch = {
	view: "gallery" | "jobs";
	filters: LibraryFilters;
	after?: string;
	before?: string;
	around?: string;
	/** Refresh just these files or jobs, without paging. */
	ids?: string[];
};
