import { sql } from "drizzle-orm";
import type { Connection, Storage, Transaction } from "./storage/storage";

/** The owner's choices, with the value each has until it is changed. */
const defaults = {
	/** Keep each job's prompt and options. */
	savePrompts: true,
	/** Remove metadata from images before they are uploaded. */
	cleanImages: true,
};
export type Preferences = typeof defaults;
export type PreferenceName = keyof Preferences;
export const isPreference = (name: unknown): name is PreferenceName =>
	typeof name === "string" && Object.hasOwn(defaults, name);

/** One choice, with a revision that rises on every change so work begun before can notice it. */
export async function readPreference(db: Pick<Connection, "get">, name: PreferenceName) {
	const row = await db.get<{ value: string; revision: number }>(
		sql`SELECT value, revision FROM setting WHERE name=${name}`,
	);
	return row
		? { value: row.value === "true", revision: row.revision }
		: { value: defaults[name], revision: 0 };
}

export async function writePreference(tx: Transaction, name: PreferenceName, value: boolean) {
	if ((await readPreference(tx, name)).value === value) return;
	await tx.run(sql`INSERT INTO setting VALUES (${name}, ${String(value)}, 1)
		ON CONFLICT (name) DO UPDATE SET value=excluded.value, revision=revision+1`);
}

export function createPreferences(storage: Storage) {
	return {
		read: (): Promise<Preferences> =>
			storage.use(async (db) => ({
				savePrompts: (await readPreference(db, "savePrompts")).value,
				cleanImages: (await readPreference(db, "cleanImages")).value,
			})),
		/** "Save prompts" has files to look after, so `studio.preferences` sends it through them. */
		set: (name: PreferenceName, value: boolean) =>
			storage.transaction((tx) => writePreference(tx, name, value)),
	};
}
