import { lstat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
	createDatabase,
	databaseFolder,
	openStorage,
	type Storage,
} from "../../src/lib/server/storage/storage";
import { createOwnerDirectory } from "./owner-directory";

/** Tests that need no sign-in open their studios with this master key. */
export const testKey = Buffer.alloc(32, 7);
const id = "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f";

/** Open the database in a directory, which first gets an owner. */
export async function openTestStorage(directory: string) {
	const folder = join(directory, databaseFolder);
	if (!(await lstat(folder).catch(() => null))) {
		await mkdir(folder, { mode: 0o700 });
		await createDatabase(folder, id, testKey, (tx) =>
			tx.run(sql`INSERT INTO owner (singleton, username, created_at, keyring_revision)
				VALUES (1, 'ada', 0, 1)`),
		);
	}
	return openStorage({ id, path: directory }, Buffer.from(testKey));
}

/** Open storage in its own temporary directory, removed when the test's scope ends. */
export async function temporaryStorage() {
	const directory = await createOwnerDirectory();
	const storage = await openTestStorage(directory);
	return {
		directory,
		storage,
		async [Symbol.asyncDispose]() {
			await storage.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}

/** Everything that the database holds, as text. */
export const databaseText = (storage: Storage) =>
	storage.use(async (db) => {
		const tables = await db.all<{ name: string }>(
			sql`SELECT name FROM sqlite_schema WHERE type='table'`,
		);
		const rows = [];
		for (const { name } of tables)
			rows.push([name, await db.all(sql`SELECT * FROM ${sql.identifier(name)}`)]);
		return JSON.stringify(rows);
	});
