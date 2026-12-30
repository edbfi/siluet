import { sql } from "drizzle-orm";
import type { SendRequest } from "../../core/contract";
import { Refused } from "../refused";
import type { Transaction } from "../storage/storage";
import { changeJob, type Job, readJob } from "./table";

// A task that asks for input is continued by a new job. Once that job has claimed it, only that job follows it.

/** Give the task of a job that needs input to the job that answers it. */
export async function claim(
	tx: Transaction,
	{ continues, model, input }: SendRequest,
	job: string,
) {
	const parent = continues ? await readJob(tx, continues) : undefined;
	if (!parent?.next) throw new Refused(409, "That job no longer waits for input.");
	const { operation, input: asked } = parent.next;
	const same =
		parent.provider === model.provider &&
		operation === model.operation &&
		Object.entries(asked).every(
			([name, value]) => JSON.stringify(input[name]) === JSON.stringify(value),
		);
	if (!same) throw new Refused(409, "This request does not continue that job's task.");
	const claimed = { claimedBy: job, actAt: null };
	if (!(await changeJob(tx, parent.id, ["needs-input"], claimed)))
		throw new Refused(409, "That job no longer waits for input.");
}

/** Let go of the task that an unsent or refused job wanted to continue. */
export async function releaseClaim(tx: Transaction, job: Job, now: number) {
	if (job.continues)
		await tx.run(sql`UPDATE job SET claimed_by=NULL, act_at=${now}
			WHERE id=${job.continues} AND claimed_by=${job.id} AND state='needs-input'`);
}
/** The job that asked for input is over: only the one that answered follows the task from now on. */
export const closeParent = (tx: Transaction, job: Job, now: number) =>
	job.continues
		? changeJob(
				tx,
				job.continues,
				["needs-input"],
				{ state: "continued", message: null, charge: null, actAt: null, endedAt: now },
				job.id,
			)
		: false;
