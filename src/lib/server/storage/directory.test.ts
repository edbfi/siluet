import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { holdDirectory, lockFile, markerFile } from "./directory";

let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});
async function setUp() {
	const { id, release } = await holdDirectory(directory, { create: true });
	release();
	return id;
}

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
		await writeFile(join(directory, "studio.db"), "not ours");
		if (marker !== null) await writeFile(join(directory, markerFile), marker);
		const before = await readdir(directory);
		for (const create of [true, false])
			await expect(holdDirectory(directory, { create })).rejects.toThrow("does not recognize");
		expect(await readdir(directory)).toEqual(before);
		expect(await Bun.file(join(directory, "studio.db")).text()).toBe("not ours");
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
		await expect(holdDirectory(directory, { create: true })).rejects.toThrow("does not recognize");
	} finally {
		await rm(outside, { recursive: true, force: true });
	}
});

test("a directory that never got its marker becomes a studio", async () => {
	const partial = `${markerFile}.${crypto.randomUUID()}`;
	for (const names of [[partial], [lockFile, `${lockFile}-journal`, partial]]) {
		await rm(directory, { recursive: true, force: true });
		directory = await createOwnerDirectory();
		for (const name of names) await writeFile(join(directory, name), "");
		await expect(holdDirectory(directory, { create: false })).rejects.toThrow("no Siluet studio");
		expect((await readdir(directory)).sort()).toEqual(names.sort());
		expect(await setUp()).toBe(await setUp());
	}
});

test("only a first start makes a studio", async () => {
	await expect(holdDirectory(directory, { create: false })).rejects.toThrow("no Siluet studio");
	expect(await readdir(directory)).toEqual([]);
	await expect(holdDirectory(join(directory, "absent"), { create: false })).rejects.toThrow(
		"no data directory",
	);
	const id = await setUp();
	const held = await holdDirectory(directory, { create: false });
	expect(held.id).toBe(id);
	held.release();
});

test("one process or handle uses the directory at a time", async () => {
	const held = await holdDirectory(directory, { create: true });
	await expect(holdDirectory(directory, { create: true })).rejects.toThrow("already running");
	const script = `import { holdDirectory } from ${JSON.stringify(join(import.meta.dir, "directory.ts"))};
		await holdDirectory(${JSON.stringify(directory)}, { create: true }).catch((e) => console.log(e.message));`;
	const other = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
	expect(await new Response(other.stdout).text()).toContain("already running");
	held.release();
	await setUp();
});

test("a directory inside the checkout is refused", async () => {
	const inside = await mkdtemp(join(process.cwd(), "directory-test-"));
	try {
		await expect(holdDirectory(inside, { create: true })).rejects.toThrow(
			"outside the studio files",
		);
		expect(await readdir(inside)).toEqual([]);
	} finally {
		await rm(inside, { recursive: true, force: true });
	}
});
