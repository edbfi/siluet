import type { Category, DiagnosticEvent, DiagnosticProvider, Level } from "./event";

export type LogFilters = {
	level?: Level;
	category?: Category;
	provider?: DiagnosticProvider;
	job?: string;
	from?: string;
	to?: string;
};

export type LogView = {
	filters: LogFilters;
	errors: Partial<Record<keyof LogFilters, string>>;
	events: DiagnosticEvent[];
	older: string | null;
	newer: string | null;
	notice: "cleared" | "no-older" | "no-newer" | "read-failed" | null;
};
