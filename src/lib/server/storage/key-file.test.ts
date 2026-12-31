import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { createKey, keyFile } from "./key-file";

let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

test("a key that cannot be written whole never appears", async () => {
	const path = join(directory, keyFile);
	const script = `import { createKey } from ${JSON.stringify(join(import.meta.dir, "key-file.ts"))};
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
