import { sql } from "drizzle-orm";
import { isUnsent } from "../../core/job";
import type { Storage } from "../storage/storage";
import type { KeyRefusals } from "./key-refusals";
import type { Job } from "./table";
import { lastSubmitMs } from "./timing";

type Open = Pick<Job, "id" | "state" | "paused" | "requestKept" | "keyRevision" | "actAt"> & {
	awaitsFile: number;
	/** The revision of the provider's key, if there is one. */
	key: number | null;
};

/** What Siluet can finish on its own before locking, and what the owner stands to lose. */
export async function jobsAtLeaving(
	storage: Pick<Storage, "use">,
	refusals: Pick<KeyRefusals, "needsKey">,
	now: () => number,
	ms: number,
) {
	const jobs = await storage.use((db) =>
		db.all<Open>(
			sql`SELECT id, state, paused, request_kept AS requestKept, key_revision AS keyRevision,
				act_at AS actAt, state='uploading' AND id IN (SELECT job FROM job_attachment
					JOIN attachment ON attachment.id=attachment WHERE attachment.state='awaited') AS awaitsFile,
				(SELECT revision FROM provider_key
					WHERE provider_key.provider=job.provider AND sealed IS NOT NULL) AS key
				FROM job
				WHERE state IN ('uploading','waiting','submitting','running','saving','not-saved')
					-- Siluet still looks for its task, for an hour at most.
					OR (state='uncertain' AND act_at IS NOT NULL)`,
		),
	);
	const time = now();
	function hasKey({ id, state, key, keyRevision }: Open) {
		if (state === "saving" || state === "not-saved") return true;
		if (key === null) return false;
		return isUnsent(state) ? key === keyRevision : !refusals.needsKey(id, key);
	}

	const counts = {
		/** Can continue before lock, including submissions already on the way. */
		running: 0,
		/** Can still start before lock. */
		waiting: 0,
		/** Of those running, submissions without an answer yet. */
		sending: 0,
		/** Would lose their prompt or file if locked now. */
		lost: 0,
		/** Of those lost, jobs that cannot start before lock. */
		stuck: 0,
		/** Can resume after sign-in, excluding paused jobs. */
		later: 0,
	};
	for (const job of jobs) {
		// A submission is already on its way. Only its reply can tell what becomes of it.
		if (job.state === "submitting") {
			counts.sending++;
			counts.running++;
			continue;
		}
		const unsent = isUnsent(job.state);
		const left = unsent ? ms - lastSubmitMs : ms;
		const inTime = left > 0 && (job.actAt ?? 0) <= time + left;
		const goesOn = !job.paused && !job.awaitsFile && inTime && hasKey(job);
		if (goesOn) {
			if (unsent) counts.waiting++;
			else counts.running++;
		}
		// A lock loses the job if the prompt is only in memory or a file is still in the tab.
		if (job.awaitsFile || (unsent && !job.requestKept)) {
			counts.lost++;
			if (!goesOn) counts.stuck++;
		} else if (!goesOn && !job.paused) counts.later++;
	}
	return counts;
}
