import { sql } from "drizzle-orm";
import type { Installation } from "../../db/installation";

/** Fail the gate write until Jobs records the first throttled submission. */
export function failSubmitHoldUntilReceipt(db: Installation) {
	return db.use((tx) =>
		tx.run(sql`CREATE TRIGGER refused_hold BEFORE UPDATE OF submit_after ON provider_gate
			WHEN NOT EXISTS (SELECT 1 FROM image_job WHERE throttle=1)
			BEGIN SELECT RAISE(ABORT,'gate unavailable'); END`),
	);
}
