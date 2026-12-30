import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { schemaId } from "./schema";
import { createKey, readKey } from "./secrets";
import { databaseFile, keyFile, lockFile, markerFile, openStorage } from "./storage";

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

test("a 0.1.0 studio keeps its owner and keys through conversion, even if interrupted", async () => {
	const id = await setUp();
	const storage = await openStorage(directory);
	const sealed = storage.secrets.seal("provider-key", ["one", 1], "the key");
	await storage.transaction(async (tx) => {
		await tx.run(sql`INSERT INTO provider_key VALUES ('one', 1, ${sealed}, NULL)`);
		await tx.run(sql`DROP TABLE enhancement`);
		await tx.run(sql`DROP TABLE enhancer`);
	});
	await storage.close();
	const marker = join(directory, markerFile);
	const previous = `siluet d41cfdef2499ddfd ${id}\n`;
	await writeFile(marker, previous);

	const upgraded = await openStorage(directory);
	expect(await Bun.file(marker).text()).toBe(`siluet ${schemaId} ${id}\n`);
	await upgraded.use(async (db) => {
		expect(await db.get(sql`SELECT username FROM owner`)).toEqual({ username: "ada" });
		const row = await db.get<{ sealed: string }>(sql`SELECT sealed FROM provider_key`);
		expect(upgraded.secrets.open("provider-key", ["one", 1], row?.sealed ?? "")).toBe("the key");
		expect(await db.all(sql`SELECT * FROM enhancer`)).toEqual([]);
		expect(await db.all(sql`SELECT * FROM enhancement`)).toEqual([]);
	});
	await upgraded.close();

	// The transaction committed but the marker rename never happened.
	await writeFile(marker, previous);
	const resumed = await openStorage(directory, "recovery");
	expect(resumed.id).toBe(id);
	expect(await Bun.file(marker).text()).toBe(`siluet ${schemaId} ${id}\n`);
	await resumed.close();
});

test("a directory with anything unknown in it is refused and left untouched", async () => {
	const markers = [
		null,
		"",
		crypto.randomUUID(),
		`siluet 0123456789abcdef ${crypto.randomUUID()}\n`,
		"x".repeat(5000),
	];
	for (const marker of markers) {
		await rm(directory, { recursive: true, force: true });
		directory = await createOwnerDirectory();
		await writeFile(join(directory, databaseFile), "not ours");
		if (marker !== null) await writeFile(join(directory, markerFile), marker);
		const before = await readdir(directory);
		for (const mode of ["studio", "recovery"] as const)
			await expect(openStorage(directory, mode)).rejects.toThrow("does not recognize");
		expect(await readdir(directory)).toEqual(before);
		expect(await Bun.file(join(directory, databaseFile)).text()).toBe("not ours");
	}
});

test("a linked marker is refused", async () => {
	await setUp();
	const marker = join(directory, markerFile);
	const outside = await createOwnerDirectory();
	try {
		await writeFile(join(outside, "marker"), await Bun.file(marker).text());
		await unlink(marker);
		await symlink(join(outside, "marker"), marker);
		await expect(openStorage(directory)).rejects.toThrow("does not recognize");
	} finally {
		await rm(outside, { recursive: true, force: true });
	}
});

test("a first start that was interrupted finishes on the next one", async () => {
	const id = await setUp(false);
	for (const file of await readdir(directory))
		if (file !== markerFile) await unlink(join(directory, file));
	const again = await openStorage(directory);
	expect(again.id).toBe(id);
	await again.close();
});

test("a key that cannot be written whole never appears", async () => {
	const path = join(directory, keyFile);
	const script = `import { createKey } from ${JSON.stringify(join(import.meta.dir, "secrets.ts"))};
		await createKey(${JSON.stringify(directory)}, ${JSON.stringify(path)});`;
	// No file may grow, so the first byte of the key already fails.
	const child = Bun.spawnSync([
		"sh",
		"-c",
		'ulimit -f 0; exec "$0" -e "$1"',
		process.execPath,
		script,
	]);
	expect(child.stderr.toString()).toContain("EFBIG");
	expect(await readdir(directory)).toEqual([]);
});

test("a directory that never got its marker becomes a studio", async () => {
	const partial = `${markerFile}.${crypto.randomUUID()}`;
	for (const names of [[markerFile], [partial], [lockFile, `${lockFile}-journal`, partial]]) {
		await rm(directory, { recursive: true, force: true });
		directory = await createOwnerDirectory();
		for (const name of names) await writeFile(join(directory, name), "");
		await expect(openStorage(directory, "recovery")).rejects.toThrow("no Siluet studio");
		expect((await readdir(directory)).sort()).toEqual(names.sort());
		expect(await setUp(false)).toBe(await setUp(false));
	}
});

test("an empty or unfinished key file counts as no key", async () => {
	const path = join(directory, keyFile);
	const id = await setUp(false);
	await writeFile(path, "");
	// Left by a stop between writing a key and moving it into place.
	await writeFile(`${path}.${crypto.randomUUID()}`, "part");
	expect(await setUp()).toBe(id);
	expect(await readKey(path)).toHaveLength(32);

	await writeFile(path, "");
	await expect(openStorage(directory)).rejects.toThrow("studio.key is missing or empty");
	const recovering = await openStorage(directory, "recovery");
	expect(recovering.secrets).toBeFalsy();
	await recovering.replaceKey();
	await recovering.close();
	await (await openStorage(directory)).close();

	// The database existed before the key file, so it was lost.
	await writeFile(path, "");
	for (const file of await readdir(directory))
		if (file.startsWith(databaseFile)) await unlink(join(directory, file));
	await expect(openStorage(directory)).rejects.toThrow("studio.db is missing");
});

test("a new key never replaces a file that may hold one", async () => {
	const path = join(directory, keyFile);
	const key = Buffer.alloc(32, 7);
	await writeFile(path, key, { mode: 0o600 });
	expect(await createKey(directory, path)).toEqual(key);
	await writeFile(path, key.subarray(1));
	await expect(createKey(directory, path)).rejects.toThrow("damaged");
	expect(await Bun.file(path).bytes()).toHaveLength(31);
	expect(await readdir(directory)).toEqual([keyFile]);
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

test("one process or handle uses the directory at a time", async () => {
	const storage = await openStorage(directory);
	await expect(openStorage(directory)).rejects.toThrow("already running");
	const script = `import { openStorage } from ${JSON.stringify(join(import.meta.dir, "storage.ts"))};
		await openStorage(${JSON.stringify(directory)}).catch((e) => console.log(e.message));`;
	const other = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
	expect(await new Response(other.stdout).text()).toContain("already running");
	await storage.close();
	await (await openStorage(directory)).close();
});

test("recovery needs a studio with an owner", async () => {
	await expect(openStorage(directory, "recovery")).rejects.toThrow("no Siluet studio");
	expect(await readdir(directory)).toEqual([]);
	await expect(openStorage(join(directory, "absent"), "recovery")).rejects.toThrow(
		"no data directory",
	);
	await setUp(false);
	await expect(openStorage(directory, "recovery")).rejects.toThrow("no owner yet");
	await setUp();
	await (await openStorage(directory, "recovery")).close();
});

test("a directory inside the checkout is refused", async () => {
	const inside = await mkdtemp(join(process.cwd(), "storage-test-"));
	try {
		await expect(openStorage(inside)).rejects.toThrow("outside the studio files");
		expect(await readdir(inside)).toEqual([]);
	} finally {
		await rm(inside, { recursive: true, force: true });
	}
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
