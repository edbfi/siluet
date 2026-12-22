/** Durable facts about one distinct file's numbered transfer. */
export type CopySummary = {
	file: number;
	copy: number;
	outcome:
		| "reserved"
		| "cancelled"
		| "granted"
		| "unsent"
		| "uploading"
		| "retrying"
		| "stored"
		| "unusable"
		| "unknown"
		| "rejected";
	retired: "expired" | "first-use" | "unreadable" | null;
	replacement: CopySummary["retired"] | "failed" | "cancelled";
	attempts: number;
	uncertain: number;
	retriesUsed: number;
	grantedTo: string | null;
	grantedAt: number | null;
	firstTryAt: number | null;
	settledAt: number | null;
	expiresAt: number | null;
};
export type CopyAssignment = CopySummary & {
	batch: string;
	positions: number[];
	authorized: boolean;
	used: boolean;
};

// Tabs opened before Jobs switched to server-projected rows send no version.
export const jobsDataHeader = "x-siluet-jobs";
export const jobsDataVersion = "2";

export const historyLimit = 20;
export type HistoryFilter = "all" | "active" | "attention" | "saved";
export type HistoryCursor = { started: number; id: string };
export type OverviewQuery = {
	filter?: HistoryFilter;
	after?: HistoryCursor | null;
	at?: HistoryCursor;
};
export type BatchCursor = { membersAfter?: number; copiesAfter?: { file: number; copy: number } };
export type HistoryPhase =
	| "queued"
	| "uploading"
	| "submitting"
	| "tracking"
	| "resting"
	| "manual"
	| "saving"
	| "saved"
	| "partly saved"
	| "completed"
	| "failed"
	| "rejected"
	| "unsent"
	| "uncertain"
	| "paused";

export type GroupTotals = {
	total: number;
	counts: Record<HistoryPhase, number>;
	/** A saved original can still be waiting for its local preview. */
	verifying?: boolean;
	checksResumeAt: number | null;
	pausedSaveExpiresAt?: number;
	/** Includes a pair with timed checks, whose counts can change while its row stays the same. */
	timedPairs?: true;
	cost: {
		credits: string | null;
		reported: string | null;
		estimate: string | null;
		maximum: boolean;
		basis: "none" | "reported" | "estimate" | "part-estimate";
		unknown: number;
		unknownUploads: number;
		subtotal: boolean;
	};
};
