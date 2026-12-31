import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { cp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openTestStorage, testKey } from "../../../../tests/fixtures/storage";
import { databaseFolder, openStorage } from "./storage";

let directory: string;
let file: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	file = join(directory, databaseFolder, "studio.db");
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});
const marker = "a harbour that nobody may read";
/** A studio with a setting to look for, and its ID. */
async function setUp() {
	const storage = await openTestStorage(directory);
	await storage.use((db) => db.run(sql`INSERT INTO setting VALUES ('note', ${marker})`));
	await storage.close();
	return storage.id;
}

test("the database opens with its own studio's key only, and never without one", async () => {
	const id = await setUp();
	await expect(
		connect(file).then((client) => client.prepare("SELECT 1 FROM owner")),
	).rejects.toThrow();
	expect((await readFile(file)).includes(marker)).toBe(false);
	for (const [other, key] of [
		[id, randomBytes(32)],
		[crypto.randomUUID(), testKey],
	] as const)
		await expect(openStorage({ id: other, path: directory }, Buffer.from(key))).rejects.toThrow(
			"may be damaged",
		);
	const again = await openTestStorage(directory);
	expect(await again.use((db) => db.all(sql`SELECT value FROM setting`))).toEqual([
		{ value: marker },
	]);
	await again.close();
});

test("closing leaves an empty log and overwrites the key", async () => {
	const id = await setUp();
	expect((await stat(`${file}-wal`)).size).toBe(0);
	const key = Buffer.from(testKey);
	await (await openStorage({ id, path: directory }, key)).close();
	expect(key.equals(Buffer.alloc(32))).toBe(true);
});

test("what is sorted stays out of the temporary folder", async () => {
	const storage = await openTestStorage(directory);
	expect(await storage.use((db) => db.get(sql`PRAGMA temp_store`))).toEqual({ temp_store: 2 });
	await storage.close();
});

test("pages that changed places are noticed after an unclean stop", async () => {
	const storage = await openTestStorage(directory);
	for (let i = 0; i < 300; i++)
		await storage.use((db) => db.run(sql`INSERT INTO setting VALUES (${`name-${i}`}, ${marker})`));
	await storage.use((db) => db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`));
	await storage.use((db) => db.run(sql`INSERT INTO enhancement VALUES ('last')`));
	// The log of a process that was killed is not empty.
	const copy = await createOwnerDirectory();
	await cp(directory, copy, { recursive: true });
	await storage.close();
	try {
		const open = () => openStorage({ id: storage.id, path: copy }, Buffer.from(testKey));
		await (await open()).close();
		await cp(directory, copy, { recursive: true });
		await writeFile(join(copy, databaseFolder, "studio.db-wal"), "not empty");
		const path = join(copy, databaseFolder, "studio.db");
		const bytes = await readFile(path);
		const size = 4096;
		const page = (at: number) => bytes.subarray((at - 1) * size, at * size);
		const count = bytes.length / size;
		const held = Buffer.from(page(count));
		page(count - 1).copy(page(count));
		held.copy(page(count - 1));
		await writeFile(path, bytes);
		await expect(open()).rejects.toThrow("may be damaged");
	} finally {
		await rm(copy, { recursive: true, force: true });
	}
});

test("a missing database is reported instead of made anew", async () => {
	const id = await setUp();
	for (const name of await readdir(join(directory, databaseFolder)))
		await rm(join(directory, databaseFolder, name));
	await expect(openStorage({ id, path: directory }, Buffer.from(testKey))).rejects.toThrow(
		"Restore the whole directory",
	);
	expect(await readdir(join(directory, databaseFolder))).toEqual([]);
});

test("work waits for an open transaction, and a failed one leaves nothing behind", async () => {
	const storage = await openTestStorage(directory);
	const count = () =>
		storage.use((db) => db.get<{ n: number }>(sql`SELECT count(*) AS n FROM backup_code`));
	const failed = storage.transaction(async (tx) => {
		await tx.run(sql`INSERT INTO backup_code VALUES ('a')`);
		await Bun.sleep(5);
		throw new Error("undo");
	});
	const seen = count();
	await expect(failed).rejects.toThrow("undo");
	expect(await seen).toEqual({ n: 0 });
	await storage.close();
});
