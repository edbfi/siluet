export const retentionKinds = ["events", "prompts", "inputs", "images", "videos"] as const;
export type RetentionKind = (typeof retentionKinds)[number];

export type StorageSummary = Record<
	RetentionKind,
	{
		/** null leaves cleanup to the owner. */
		days: number | null;
		count: number;
		bytes: number;
		lastRun: number | null;
		failed: boolean;
		remaining: number;
	}
>;

export type CleanupPreview = {
	/** Only a one-time cleanup may explicitly discard draft inputs. */
	includeDrafts?: boolean;
	held?: number;
	revision: string;
	count: number;
	bytes: number;
	/** Jobs that would lose the request or files needed to repeat them. */
	repeats: number;
};

export const maxRetentionDays = 36500;
