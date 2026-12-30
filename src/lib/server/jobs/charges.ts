import { sql } from "drizzle-orm";
import type { Charge, Driver } from "../../core/driver";
import type { ProviderKeys } from "../provider-keys";
import type { Storage } from "../storage/storage";
import { checkPrice } from "./price-check";
import type { StatusRequests } from "./status-requests";
import type { Job } from "./table";
import { clamp, hour, minute, second } from "./timing";

/** How long a charge may take to appear. */
const chargeMs = 24 * hour;
const chargeGap = (age: number) => clamp(age / 5, 30 * second, 30 * minute);

/**
 * A settled charge stays known when a later reply leaves it out, or gives it in another currency than
 * the estimate's.
 */
export function latest({ charge: known, estimate }: Job, charge: Charge = { state: "pending" }) {
	if (known?.state !== "settled") return charge;
	if (charge.state !== "settled") return known;
	const comparable = ({ currency }: typeof known) =>
		estimate.known && currency === estimate.currency;
	return comparable(known) && !comparable(charge) ? known : charge;
}

/** What a job really cost, which a provider may say long after the job has ended. */
export function createCharges({
	storage,
	keys,
	status,
	now,
	signal,
}: {
	storage: Storage;
	keys: Pick<ProviderKeys, "credential">;
	status: StatusRequests;
	now: () => number;
	signal: AbortSignal;
}) {
	/** A charge that is not final yet is asked for again later, apart from the job itself. */
	function following(job: Job, reported: Charge | undefined) {
		const charge = latest(job, reported);
		const isPending = (reported ?? charge).state === "pending";
		return { charge, chargeAt: isPending ? now() + chargeGap(0) : null };
	}

	async function followCharge(job: Job, driver: Driver) {
		const age = now() - (job.endedAt ?? 0);
		const again = () =>
			storage.use((db) =>
				db.run(sql`UPDATE job SET charge_at=${now() + chargeGap(age)}
					WHERE id=${job.id} AND charge_at IS NOT NULL`),
			);
		const end = (last: Charge) =>
			storage.transaction(async (tx) => {
				const charge = latest(job, last);
				const row = await tx.get(sql`UPDATE job SET charge=${JSON.stringify(charge)}, charge_at=NULL
					WHERE id=${job.id} AND charge_at IS NOT NULL RETURNING id`);
				if (row) await checkPrice(tx, job, charge);
			});
		if (age >= chargeMs || !job.task) return end({ state: "unavailable" });
		const credential = await keys.credential(driver.id);
		if (!credential) return void (await again());
		if (!(await status.mayCheck(driver, job, "chargeAt"))) return;
		try {
			const context = status.contextFor(driver, credential.key, job);
			const { charge } = await driver.status(context, job.operation, job.task);
			if (charge && charge.state !== "pending") await end(charge);
			else await again();
		} catch (error) {
			if (signal.aborted) return;
			await status.slowDown(driver, error);
			await again();
		}
	}

	return { following, followCharge };
}
export type Charges = ReturnType<typeof createCharges>;
