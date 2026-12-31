import { sql } from "drizzle-orm";
import { type ArgonProfile, SlotError } from "../crypto/slot";
import { findKeyring } from "../storage/claim";
import { holdDirectory } from "../storage/directory";
import { type OwnerSecret, openKeyring } from "../storage/keyring";
import { DirectoryError } from "../storage/private-directory";
import { openStorage } from "../storage/storage";
import { AccessError, setupUnfinished, wrongRecoveryKey } from "./errors";

/**
 * Turn off two-step sign-in in a terminal while Siluet is stopped, for an owner who has lost the
 * authenticator and the backup codes. It needs the password or the recovery key, since nothing opens
 * without one of them.
 */
export async function openRecovery(directory: string, profile?: ArgonProfile) {
	const held = await holdDirectory(directory, { create: false });
	try {
		const keyring = await findKeyring(held);
		if (!keyring)
			throw new DirectoryError(
				"This studio has no owner yet. Start Siluet and open its setup URL.",
			);
		const requireRecoveryKey = () => {
			if (!keyring.slots.recovery) throw new DirectoryError(setupUnfinished(held.path));
		};
		return {
			/** Refuse before the owner types words that cannot help. */
			requireRecoveryKey,
			/** Open the studio with the owner's password or recovery key. */
			async open(secret: OwnerSecret) {
				if ("words" in secret) requireRecoveryKey();
				const master = await openKeyring(keyring, secret, profile).catch((error: unknown) => {
					if (!(error instanceof SlotError)) throw error;
					throw "words" in secret
						? wrongRecoveryKey(error.reason)
						: new AccessError("Check your username and password.", 403);
				});
				const storage = await openStorage(held, master);
				return {
					/** Turn off two-step sign-in and end every session. */
					turnOffFactor: () =>
						storage.transaction(async (tx) => {
							await tx.run(sql`UPDATE owner SET revision=revision+1, factor=NULL, factor_step=-1,
								factor_failures=0`);
							for (const table of ["backup_code", "session"])
								await tx.run(sql`DELETE FROM ${sql.identifier(table)}`);
						}),
					close: storage.close,
				};
			},
			release: held.release,
		};
	} catch (error) {
		held.release();
		throw error;
	}
}
