import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { lockFile, markerFile } from "./directory";
import { keyFile, readKey } from "./key-file";
import { databaseFile, openStorage } from "./storage";

let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});
async function setUp(owner = true) {
	const storage = await openStorage(directory);
	if (owner)
		await storage.use((db) =>
			db.run(sql`INSERT INTO owner (singleton, username, password_hash, created_at)
				VALUES (1, 'ada', 'hash', 0)`),
		);
	await storage.close();
	return storage.id;
}

test("an empty directory becomes a studio and opens again with the same ID", async () => {
	const id = await setUp(false);
	const again = await openStorage(directory);
	expect(again.id).toBe(id);
	expect(await again.use((db) => db.all(sql`SELECT id FROM installation`))).toEqual([{ id }]);
	await again.close();
});

test("a first start that was interrupted finishes on the next one", async () => {
	const id = await setUp(false);
	for (const file of await readdir(directory))
		if (file !== markerFile) await unlink(join(directory, file));
	const again = await openStorage(directory);
	expect(again.id).toBe(id);
	await again.close();
});

test("an unfinished key file counts as no key, and an empty one as damaged", async () => {
	const path = join(directory, keyFile);
	const id = await setUp(false);
	await unlink(path);
	// Left by a stop between writing a key and moving it into place.
	await writeFile(`${path}.${crypto.randomUUID()}`, "part");
	expect(await setUp()).toBe(id);
	expect(await readKey(path)).toHaveLength(32);

	await writeFile(path, "");
	for (const mode of ["studio", "recovery"] as const)
		await expect(openStorage(directory, mode)).rejects.toThrow("damaged");
});

test("a lost database or key is reported instead of replaced", async () => {
	await setUp();
	const key = await Bun.file(join(directory, keyFile)).bytes();
	await unlink(join(directory, keyFile));
	await expect(openStorage(directory)).rejects.toThrow("studio.key is missing");
	await writeFile(join(directory, keyFile), key.slice(1), { mode: 0o600 });
	await expect(openStorage(directory)).rejects.toThrow("damaged");
	await writeFile(join(directory, keyFile), key);
	await chmod(join(directory, keyFile), 0o644);
	await expect(openStorage(directory)).rejects.toThrow("must be private");
	await chmod(join(directory, keyFile), 0o600);
	for (const file of await readdir(directory))
		if (file.startsWith(databaseFile)) await unlink(join(directory, file));
	await expect(openStorage(directory)).rejects.toThrow("studio.db is missing");
	expect(await Bun.file(join(directory, databaseFile)).exists()).toBe(false);
});

test("a database from another studio is refused", async () => {
	await setUp();
	const other = await createOwnerDirectory();
	try {
		await (await openStorage(other)).close();
		await writeFile(join(directory, markerFile), await Bun.file(join(other, markerFile)).text());
		await expect(openStorage(directory)).rejects.toThrow("does not recognize");
	} finally {
		await rm(other, { recursive: true, force: true });
	}
});

test("recovery needs an owner", async () => {
	await setUp(false);
	await expect(openStorage(directory, "recovery")).rejects.toThrow("no owner yet");
	await setUp();
	await (await openStorage(directory, "recovery")).close();
});

test("work waits for an open transaction, and a failed one leaves nothing behind", async () => {
	const storage = await openStorage(directory);
	const count = () =>
		storage.use((db) => db.get<{ n: number }>(sql`SELECT count(*) AS n FROM recovery_code`));
	const failed = storage.transaction(async (tx) => {
		await tx.run(sql`INSERT INTO recovery_code VALUES ('a')`);
		await Bun.sleep(5);
		throw new Error("undo");
	});
	const seen = count();
	await expect(failed).rejects.toThrow("undo");
	expect(await seen).toEqual({ n: 0 });
	await storage.close();
	expect((await readdir(directory)).filter((name) => name.startsWith(lockFile))).toEqual([
		lockFile,
	]);
});
