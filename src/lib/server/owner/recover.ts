import { sql } from "drizzle-orm";
import { list } from "../jobs/table";
import { plainRequests } from "../storage/request-files";
import type { Opened } from "../storage/storage";

/**
 * Set a new password, turn off the authenticator and end every session. Returns whether the key
 * was lost, and with it the secrets it protected.
 */
export async function recoverOwner(storage: Opened, passwordHash: string) {
	const plain = await plainRequests(storage.directory);
	const lost = await storage.transaction(async (tx) => {
		await tx.run(sql`UPDATE owner SET password_hash=${passwordHash}, revision=revision+1,
			factor=NULL, factor_step=-1, factor_failures=0`);
		for (const table of ["recovery_code", "session", "auth_attempt"])
			await tx.run(sql`DELETE FROM ${sql.identifier(table)}`);
		const lost = !storage.secrets && !(await storage.hasKey());
		// Without the key, what it protected cannot be read again. Links to files need nothing here:
		// uploads belong to a revision of the provider's key, and a job asks for new links to its results.
		if (lost) {
			await tx.run(sql`UPDATE provider_key SET revision=revision+1, sealed=NULL, checked_at=NULL`);
			await tx.run(sql`UPDATE enhancer SET revision=revision+1, sealed=NULL`);
			// The next start deletes the files. Those that 0.1.0 left as plain text get the new key.
			await tx.run(sql`UPDATE job SET request_kept=0 WHERE id NOT IN (${list(plain)})`);
		}
		return lost;
	});
	if (lost) await storage.replaceKey();
	return lost;
}
