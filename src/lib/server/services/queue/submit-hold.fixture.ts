import { spyOn } from "bun:test";
import { type SQL, sql } from "drizzle-orm";
import type { ProviderId } from "../../../shared/providers/connections";
import type { Installation } from "../../db/installation";

/** Fail the gate write until Jobs records the first throttled submission. */
export function failSubmitHoldUntilReceipt(db: Installation) {
	return db.use((tx) =>
		tx.run(sql`CREATE TRIGGER refused_hold BEFORE UPDATE OF submit_after ON provider_gate
			WHEN NOT EXISTS (SELECT 1 FROM image_job WHERE throttle=1)
			BEGIN SELECT RAISE(ABORT,'gate unavailable'); END`),
	);
}

/** An earlier edit receives a throttle after this marker commits. The cooldown
 * write queues behind the connection still leased to the next send. */
export async function throttleAfterCommit(
	db: Installation,
	provider: ProviderId,
	marker: SQL,
	until: number,
) {
	const connection = await db.use(async (db) => db);
	const transaction = connection.transaction.bind(connection);
	const hook = spyOn(connection, "transaction").mockImplementation(async (work, options) => {
		const result = await transaction(work, options);
		if (await connection.get(marker)) {
			hook.mockRestore();
			void db.recordSubmitCooldown(provider, until);
		}
		return result;
	});
	return hook;
}
