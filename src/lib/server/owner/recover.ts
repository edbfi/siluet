import { sql } from "drizzle-orm";
import type { Storage } from "../storage/storage";

/** Set a new password, turn off the authenticator and end every session. */
export const recoverOwner = (storage: Storage, passwordHash: string) =>
	storage.transaction(async (tx) => {
		await tx.run(sql`UPDATE owner SET password_hash=${passwordHash}, revision=revision+1,
			factor=NULL, factor_step=-1, factor_failures=0`);
		for (const table of ["recovery_code", "session", "auth_attempt"])
			await tx.run(sql`DELETE FROM ${sql.identifier(table)}`);
	});
