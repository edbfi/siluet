import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openRequestFiles } from "./request-files";
import { openStorage } from "./storage";

const text = '{"prompt":"amber lighthouse"}';
let directory: string;
let folder: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	folder = join(directory, "requests");
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

/** Everything in the folder, by name. */
const contents = async () =>
	Object.fromEntries(
		await Promise.all(
			(await readdir(folder)).map(async (name) => [
				name,
				await readFile(join(folder, name), "utf8"),
			]),
		),
	);

test("a request opens only for its own job, and never when it was changed", async () => {
	const storage = await openStorage(directory);
	const files = await openRequestFiles(directory, storage.secrets);
	await files.write("request", "one", text);
	expect(await files.read("request", "one")).toBe(text);
	const { "one.sealed": sealed = "" } = await contents();
	expect(sealed).not.toContain("amber");
	expect(Buffer.from(sealed, "base64").toString("latin1")).not.toContain("amber");
	expect((await stat(join(folder, "one.sealed"))).mode & 0o077).toBe(0);

	// Nor as another kind of file.
	await writeFile(join(folder, "one.message"), sealed);
	expect(await files.read("message", "one")).toBeNull();
	await writeFile(join(folder, "two.sealed"), sealed);
	expect(await files.read("request", "two")).toBeNull();
	for (const damaged of [
		"",
		"?",
		sealed.slice(0, 40),
		`${sealed.startsWith("A") ? "B" : "A"}${sealed.slice(1)}`,
		text,
	]) {
		await writeFile(join(folder, "one.sealed"), damaged);
		expect(await files.read("request", "one")).toBeNull();
	}
	expect(await files.read("request", "three")).toBeNull();
	await storage.close();
});
