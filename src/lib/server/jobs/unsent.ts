import type { Storage } from "../storage/storage";
import { releaseClaim } from "./claims";
import type { Requests } from "./requests";
import { changeJob, type Job } from "./table";

/** Give back the task and forget the request only if the job is still unsent. */
export async function stopUnsent(
	{
		storage,
		requests,
		now,
	}: {
		storage: Pick<Storage, "transaction">;
		requests: Pick<Requests, "forget">;
		now: () => number;
	},
	job: Job,
	message: string,
) {
	const stopped = await storage.transaction(async (tx) => {
		const ended = { state: "not-sent", message, paused: 0, actAt: null, endedAt: now() } as const;
		if (!(await changeJob(tx, job.id, ["uploading", "waiting"], ended))) return false;
		await releaseClaim(tx, job, now());
		return true;
	});
	if (stopped) requests.forget(job.id);
	return stopped;
}
