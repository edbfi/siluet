import { sql } from "drizzle-orm";
import type { openStorage } from "../storage/storage";

/** Set a new password, turn off the authenticator and end every session. */
export async function recoverOwner(
	storage: Awaited<ReturnType<typeof openStorage>>,
	passwordHash: string,
) {
	await storage.transaction(async (tx) => {
		await tx.run(sql`UPDATE owner SET password_hash=${passwordHash}, revision=revision+1,
			factor=NULL, factor_step=-1, factor_failures=0`);
		for (const table of ["recovery_code", "session", "auth_attempt"])
			await tx.run(sql`DELETE FROM ${sql.identifier(table)}`);
		// Without the key file, the provider keys it protected cannot be read again.
		if (!storage.secrets) {
			await tx.run(sql`UPDATE provider_key SET revision=revision+1, sealed=NULL, checked_at=NULL`);
			await tx.run(sql`UPDATE enhancer SET revision=revision+1, sealed=NULL`);
		}
	});
	if (!storage.secrets) await storage.replaceKey();
}
