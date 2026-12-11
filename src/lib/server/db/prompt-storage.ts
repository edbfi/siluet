import { sql } from "drizzle-orm";
import type { InstallationTransaction } from "./installation";

/** Whether jobs save their prompts, and the period's revision (SPEC-stored-prompts "Store"). */
export type PromptStorage = { enabled: boolean; revision: number };

type Row = { enabled: number; revision: number };
type Reader = Pick<InstallationTransaction, "get">;

const setting = (row: Row | undefined): PromptStorage => {
	if (!row || (row.enabled !== 0 && row.enabled !== 1) || !Number.isSafeInteger(row.revision))
		throw new Error("Prompt setting unavailable.");
	return { enabled: row.enabled === 1, revision: row.revision };
};

/** Read the setting in an open transaction, as a claim does beside its binding. */
export async function readPromptStorageIn(tx: Reader) {
	return setting(
		await tx.get<Row>(sql`SELECT enabled, revision FROM prompt_storage WHERE singleton=1`),
	);
}

/** Store `enabled`, raising the revision by one only when the value changes. */
export async function writePromptStorageIn(tx: Reader, enabled: boolean) {
	const stored = await readPromptStorageIn(tx);
	if (stored.enabled === enabled) return stored;
	return setting(
		await tx.get<Row>(sql`UPDATE prompt_storage SET enabled=${Number(enabled)},
			revision=revision+1 WHERE singleton=1 RETURNING enabled, revision`),
	);
}
