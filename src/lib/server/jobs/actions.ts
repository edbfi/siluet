import { sql } from "drizzle-orm";
import type { JobAction } from "../../core/contract";
import type { Gallery } from "../gallery";
import type { ProviderKeys } from "../provider-keys";
import { Refused } from "../refused";
import type { Storage } from "../storage/storage";
import { releaseClaim } from "./claims";
import type { Requests } from "./requests";
import { changeJob, type Job, readJob } from "./table";
import { hour, minute } from "./timing";
import type { Worker } from "./worker";

export const cancelled = "Cancelled.";
/** A task can be given up once nothing was heard of it for ten minutes, or once it runs for an hour. */
const silentMs = 10 * minute;
const longMs = hour;

export function actionsFor(job: Job, now: number): JobAction[] {
	if (job.claimedBy) return job.state === "continued" ? ["remove"] : [];
	switch (job.state) {
		case "uploading":
		case "waiting":
			return job.paused ? ["resume", "cancel"] : ["cancel"];
		case "submitting":
		case "saving":
			return [];
		case "running":
			return now - (job.answeredAt ?? job.sentAt ?? now) >= silentMs ||
				now - (job.sentAt ?? now) >= longMs
				? ["check", "remove"]
				: ["check"];
		case "needs-input":
			return ["check", "remove"];
		case "not-saved":
			return ["save", "remove"];
		case "uncertain":
			return job.referenceField ? ["check", "remove"] : ["remove"];
		default:
			return ["remove"];
	}
}

/** What the owner can do with a job after sending it. */
export function createAct({
	storage,
	nameOf,
	keys,
	requests,
	gallery,
	worker,
	now,
}: {
	storage: Storage;
	nameOf: (provider: string) => string;
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	gallery: Pick<Gallery, "detach">;
	worker: Worker;
	now: () => number;
}) {
	const actions: Record<JobAction, (job: Job) => Promise<boolean>> = {
		cancel: async (job) => {
			const stopped = await storage.transaction(async (tx) => {
				const ended = { state: "not-sent", message: cancelled, paused: 0 } as const;
				const changes = { ...ended, actAt: null, endedAt: now() };
				if (!(await changeJob(tx, job.id, ["uploading", "waiting"], changes))) return false;
				await releaseClaim(tx, job, now());
				return true;
			});
			if (stopped) requests.forget(job.id);
			return stopped;
		},
		resume: async (job) => {
			const credential = await keys.credential(job.provider);
			if (!credential)
				throw new Refused(409, `Add your ${nameOf(job.provider)} key in Settings first.`);
			const { revision: keyRevision } = credential;
			const changes = { paused: 0, attempts: 0, message: null, keyRevision, actAt: now() };
			return storage.use((db) => changeJob(db, job.id, ["uploading", "waiting"], changes));
		},
		check: (job) => storage.use((db) => changeJob(db, job.id, [job.state], { actAt: now() })),
		save: (job) =>
			storage.transaction(async (tx) => {
				// What it paused for is dealt with. A reason to keep trying still holds.
				const message = job.paused ? null : job.message;
				const changes = { paused: 0, attempts: 0, message, actAt: now() };
				if (!(await changeJob(tx, job.id, ["not-saved"], changes))) return false;
				await tx.run(sql`UPDATE result SET state='pending' WHERE job=${job.id} AND state='gone'`);
				return true;
			}),
		remove: async (job) => {
			const removed = await storage.transaction(async (tx) => {
				// Never while a request is on its way, or its outcome would have nowhere to go.
				const row = await tx.get(sql`DELETE FROM job WHERE id=${job.id} AND state=${job.state}
					AND claimed_by IS ${job.claimedBy} RETURNING id`);
				if (!row) return false;
				await tx.run(sql`DELETE FROM result WHERE job=${job.id}`);
				await tx.run(sql`DELETE FROM job_attachment WHERE job=${job.id}`);
				await gallery.detach(tx, job.id);
				return true;
			});
			if (!removed) return false;
			worker.drop(job.id);
			await requests.remove(job);
			return true;
		},
	};

	return async function act(id: string, name: string): Promise<void> {
		const action = Object.hasOwn(actions, name) ? (name as JobAction) : null;
		const job = await storage.use((db) => readJob(db, id));
		if (!job || !action) throw new Refused(404, "This job is no longer here.");
		if (!actionsFor(job, now()).includes(action) || !(await actions[action](job)))
			throw new Refused(409, "The job has moved on, so this is no longer possible.");
		worker.wake();
	};
}
