import type { ActivityFile } from "../../../shared/activity/activity";
import type { UploadProgress as TransferProgress } from "./transfer";

/**
 * This installation's Leg B progress, one entry per job for its current file. It is never
 * persisted: the job's terminal phase clears an entry and a restart loses them all. Entries hold
 * only numbers and phases, never a key, URL or name.
 */
export function createUploadProgress() {
	const entries = new Map<string, ActivityFile>();
	return {
		/** Start a file's attempt and return the transfer's progress sink for it. */
		start(job: string, file: { position: number; total: number; attempt?: number }) {
			const entry: ActivityFile = {
				position: file.position,
				sent: 0,
				total: file.total,
				attempt: file.attempt ?? 1,
				wait: null,
				waitUntil: null,
				confirming: false,
			};
			entries.set(job, entry);
			// Each sink writes to its own entry, so a replaced or cleared one no longer shows.
			return {
				onSent(bytes: number) {
					entry.sent = Math.min(bytes, entry.total);
				},
				onProduced() {
					entry.confirming = true;
				},
			} satisfies TransferProgress;
		},
		/** The file waits before its next attempt: no figure, the wait kind and its end. */
		wait(
			job: string,
			file: {
				position: number;
				total: number;
				attempt: number;
				wait: NonNullable<ActivityFile["wait"]>;
				until: number;
			},
		) {
			entries.set(job, {
				position: file.position,
				sent: 0,
				total: file.total,
				attempt: file.attempt,
				wait: file.wait,
				waitUntil: file.until,
				confirming: false,
			});
		},
		clear(job: string) {
			entries.delete(job);
		},
		read(job: string): ActivityFile | undefined {
			const entry = entries.get(job);
			return entry && { ...entry };
		},
	};
}
export type UploadProgressMap = ReturnType<typeof createUploadProgress>;
