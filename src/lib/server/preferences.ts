import { sql } from "drizzle-orm";
import type { Connection, Storage, Transaction } from "./storage/storage";

/** The owner's choices, with the value each has until the owner makes one. */
const defaults = {
	/** Keep each job's prompt and options, sealed. */
	savePrompts: false,
	/** Remove metadata from images before they are uploaded. */
	cleanImages: true,
	/** Offer suggestions when reviewing a formatted prompt. */
	creativeSuggestions: false,
};
type Preferences = typeof defaults;
export type PreferenceName = keyof Preferences;
export const isPreference = (name: unknown): name is PreferenceName =>
	typeof name === "string" && Object.hasOwn(defaults, name);

export async function readPreference(db: Pick<Connection, "get">, name: PreferenceName) {
	const row = await db.get<{ value: string }>(sql`SELECT value FROM setting WHERE name=${name}`);
	return row ? row.value === "true" : defaults[name];
}

export async function writePreference(tx: Transaction, name: PreferenceName, value: boolean) {
	await tx.run(sql`INSERT INTO setting VALUES (${name}, ${String(value)})
		ON CONFLICT (name) DO UPDATE SET value=excluded.value`);
}

export function createPreferences(storage: Storage) {
	return {
		read: (): Promise<Preferences> =>
			storage.use(async (db) => ({
				savePrompts: await readPreference(db, "savePrompts"),
				cleanImages: await readPreference(db, "cleanImages"),
				creativeSuggestions: await readPreference(db, "creativeSuggestions"),
			})),
		/** "Save prompts" has files to look after, so `studio.preferences` sends it through them. */
		set: (name: PreferenceName, value: boolean) =>
			storage.transaction((tx) => writePreference(tx, name, value)),
	};
}
