import type { Diagnostics } from "../diagnostics";
import type { Storage } from "../storage/storage";
import { type Changes, changeJob, type Job } from "./table";

/** What the steps of a job write down: its next state, and an entry in Diagnostics. */
export function createJournal({
	storage,
	diagnostics,
}: {
	storage: Storage;
	diagnostics: Diagnostics;
}) {
	const change = (job: Job, changes: Changes) =>
		storage.use((db) => changeJob(db, job.id, [job.state], changes));
	const note = (
		job: Job,
		type: string,
		message: string,
		level: "info" | "warning" = "info",
		detail: { ms?: number; code?: string; task?: string; text?: string } = {},
	) => diagnostics.record({ level, type, message, provider: job.provider, job: job.id, detail });

	return { change, note };
}
export type Journal = ReturnType<typeof createJournal>;
