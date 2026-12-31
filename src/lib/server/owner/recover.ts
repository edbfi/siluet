import { sql } from "drizzle-orm";
import { type ArgonProfile, type Login, SlotError } from "../crypto/slot";
import { findKeyring } from "../storage/claim";
import { holdDirectory } from "../storage/directory";
import { changePassword, type OwnerSecret, openKeyring } from "../storage/keyring";
import { DirectoryError } from "../storage/private-directory";
import { openStorage } from "../storage/storage";
import { normalUsername, requireGoodPassword } from "./credentials";
import { AccessError } from "./errors";
import { adoptKeyring } from "./sessions";

/**
 * What the owner can do in a terminal while Siluet is stopped. Everything needs the password or the
 * recovery key, since nothing opens without one of them.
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
			if (!keyring.slots.recovery)
				throw new DirectoryError(
					`Setup was not finished, so this studio has no recovery key and holds no work yet. Start Siluet and sign in with your password to go on. If you forgot it, start over: delete everything in ${held.path}, or set SILUET_DATA_DIR to an empty directory.`,
				);
		};
		return {
			/** Refuse before the owner types words that cannot help. */
			requireRecoveryKey,
			/** Open the studio with the owner's password or recovery key. */
			async open(secret: OwnerSecret) {
				if ("words" in secret) requireRecoveryKey();
				const master = await openKeyring(keyring, secret, profile).catch((error: unknown) => {
					if (!(error instanceof SlotError)) throw error;
					if (error.reason === "mistyped")
						throw new AccessError(
							"These are not the 24 words of a recovery key. Check each word.",
							403,
						);
					throw new AccessError(
						"words" in secret
							? "This recovery key does not open this studio. Check each word."
							: "Check your username and password.",
						403,
					);
				});
				const storage = await openStorage(held, Buffer.from(master));
				const { username, hasFactor } = (await storage.use((db) =>
					db.get<{ username: string; hasFactor: number }>(
						sql`SELECT username, factor IS NOT NULL AS hasFactor FROM owner`,
					),
				)) ?? { username: "", hasFactor: 0 };
				return {
					username,
					hasFactor: !!hasFactor,
					/** Refuse a password that would not be accepted, before it is typed again. */
					check: (password: string) => requireGoodPassword(password, username),
					/** Set a new password and end every session. The recovery key stays as it is. */
					async setPassword(password: string) {
						requireGoodPassword(password, username);
						const login: Login = { username: normalUsername(username), password };
						const changed = await changePassword(held.path, keyring, master, login, profile).catch(
							(error: unknown) => {
								if (error instanceof DirectoryError) throw error;
								throw new DirectoryError(
									"Siluet could not finish. Try the new password first, and then the old one.",
								);
							},
						);
						await storage
							.transaction((tx) => adoptKeyring(tx, changed.revision))
							.catch(() => {
								throw new DirectoryError(
									"Your new password already applies, but Siluet could not write its database. Check the free space on the disk. The earlier sessions end when you sign in.",
								);
							});
					},
					/** Turn off two-step sign-in and end every session. */
					turnOffFactor: () =>
						storage.transaction(async (tx) => {
							await tx.run(sql`UPDATE owner SET revision=revision+1, factor=NULL, factor_step=-1,
								factor_failures=0`);
							for (const table of ["backup_code", "session"])
								await tx.run(sql`DELETE FROM ${sql.identifier(table)}`);
						}),
					async close() {
						master.fill(0);
						await storage.close();
					},
				};
			},
			release: held.release,
		};
	} catch (error) {
		held.release();
		throw error;
	}
}
