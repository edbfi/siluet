import { sql } from "drizzle-orm";
import type { Charge } from "../../core/driver";
import { modelKey } from "../../core/model";
import type { Estimate } from "../../core/price";
import type { Connection, Transaction } from "../storage/storage";
import type { Job } from "./table";

/** Providers round what they charge. */
const rounding = 0.01;
/** One odd charge says little about a price. */
const enough = 2;

/** Whether a charge contradicts its estimate. Amounts in different currencies say nothing. */
export function contradicts(estimate: Estimate, charge: Charge) {
	if (!estimate.known || charge.state !== "settled" || estimate.currency !== charge.currency)
		return false;
	const over = charge.amount - estimate.amount;
	const difference = estimate.basis === "maximum" ? over : Math.abs(over);
	return difference > estimate.amount * rounding;
}

/** Compare the final charge of a job with its estimate, and note when they do not match. */
export async function checkPrice(tx: Transaction, job: Job, charge: Charge) {
	// A failed job costs less, and the charge of a continued task covers its earlier steps too.
	if (job.state === "failed" || job.continues || !contradicts(job.estimate, charge)) return;
	const { provider, operation, model: id, catalogBuiltAt } = job;
	await tx.run(sql`DELETE FROM price_miss WHERE catalog_built_at<${catalogBuiltAt}`);
	await tx.run(sql`INSERT INTO price_miss
		VALUES (${job.id}, ${modelKey({ provider, operation, id })}, ${catalogBuiltAt})
		ON CONFLICT (job) DO NOTHING`);
}

/** Changes with the catalog and with each of its prices that becomes unreliable. */
export const catalogVersion = (builtAt: string, unreliable: Set<string>) =>
	`${builtAt} ${unreliable.size}`;

/** The models, by key, whose prices in this catalog did not match what was charged. */
export async function unreliablePrices(db: Pick<Connection, "all">, catalogBuiltAt: string) {
	const rows = await db.all<{ model: string }>(sql`SELECT model FROM price_miss
		WHERE catalog_built_at=${catalogBuiltAt} GROUP BY model HAVING count(*)>=${enough}`);
	return new Set(rows.map(({ model }) => model));
}
