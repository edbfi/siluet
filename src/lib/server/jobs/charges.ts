import { sql } from "drizzle-orm";
import type { Charge, Driver } from "../../core/driver";
import type { Storage } from "../storage/storage";
import { checkPrice } from "./price-check";
import type { StatusRequests } from "./status-requests";
import type { Job } from "./table";
import { clamp, hour, minute, second } from "./timing";

/** How long a charge may take to appear. After that it is asked for once more. */
const chargeMs = 24 * hour;
const chargeGap = (age: number) => clamp(age / 5, 30 * second, 30 * minute);

/**
 * A settled charge stays known when a later reply leaves it out, or gives it in another currency than
 * the estimate's.
 */
export function latestCharge(
	{ charge: known, estimate }: Job,
	charge: Charge = { state: "pending" },
) {
	if (known?.state !== "settled") return charge;
	if (charge.state !== "settled") return known;
	const comparable = ({ currency }: typeof known) =>
		estimate.known && currency === estimate.currency;
	return comparable(known) && !comparable(charge) ? known : charge;
}

/** A charge that is not final yet is asked for again later, apart from the job itself. */
export function chargeChanges(job: Job, reported: Charge | undefined, now: number) {
	const charge = latestCharge(job, reported);
	const isPending = (reported ?? charge).state === "pending";
	return { charge, chargeAt: isPending ? now + chargeGap(0) : null };
}

/** Asks what a job really cost, which a provider may say long after the job has ended. */
export function createFollowCharge({
	storage,
	status,
	now,
	signal,
}: {
	storage: Storage;
	status: StatusRequests;
	now: () => number;
	signal: AbortSignal;
}) {
	return async function followCharge(job: Job, driver: Driver) {
		const age = now() - (job.endedAt ?? 0);
		const end = (last: Charge) =>
			storage.transaction(async (tx) => {
				const charge = latestCharge(job, last);
				const row = await tx.get(sql`UPDATE job SET charge=${JSON.stringify(charge)}, charge_at=NULL
					WHERE id=${job.id} AND charge_at IS NOT NULL RETURNING id`);
				if (row) await checkPrice(tx, job, charge);
			});
		const again = () =>
			age >= chargeMs
				? end({ state: "unavailable" })
				: storage.use((db) =>
						db.run(sql`UPDATE job SET charge_at=${now() + chargeGap(age)}
							WHERE id=${job.id} AND charge_at IS NOT NULL`),
					);
		const task = job.task;
		if (!task) return end({ state: "unavailable" });
		const reply = await status(job, driver, "chargeAt", (context) =>
			driver.status(context, job.operation, task),
		);
		if (!reply) return;
		if (reply.outcome !== "answered") return void (await again());
		try {
			const { charge } = reply.answer;
			if (charge && charge.state !== "pending") await end(charge);
			else await again();
		} catch {
			// A reply that could not be recorded still follows the charge's retry schedule.
			if (!signal.aborted) await again();
		}
	};
}
