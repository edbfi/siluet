import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { marker010 } from "../../../../tests/fixtures/release-010";
import { openRequestFiles } from "./request-files";
import { schemaId } from "./schema";
import { databaseFile, markerFile, openStorage } from "./storage";

const texts = { one: '{"prompt":"amber lighthouse"}', two: '{"prompt":"velvet orchard"}' };
let directory: string;
let folder: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	folder = join(directory, "requests");
	await (await openStorage(directory)).close();
	await mkdir(folder, { mode: 0o700 });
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
	await files.write("request", "one", texts.one);
	expect(await files.read("request", "one")).toBe(texts.one);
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
		texts.one,
	]) {
		await writeFile(join(folder, "one.sealed"), damaged);
		expect(await files.read("request", "one")).toBeNull();
	}
	expect(await files.read("request", "three")).toBeNull();
	await storage.close();
});

test("the requests of a 0.1.0 studio are sealed, wherever the conversion stopped before", async () => {
	const { id, secrets, close } = await openStorage(directory);
	await close();
	const sealed = {
		one: secrets.seal("request", ["one"], texts.one),
		two: secrets.seal("request", ["two"], texts.two),
	};
	const stops: Record<string, string>[] = [
		{ "one.json": texts.one, "two.json": texts.two, "three.json.partial": '{"prompt":"amber' },
		{ "one.json": texts.one, "two.json": texts.two, "one.sealed.partial": sealed.one.slice(9) },
		{ "one.json": texts.one, "two.json": texts.two, "one.sealed": sealed.one },
		{ "two.json": texts.two, "one.sealed": sealed.one, "two.sealed": sealed.two },
		{ "one.sealed": sealed.one, "two.sealed": sealed.two },
	];
	for (const stop of stops) {
		await rm(folder, { recursive: true });
		await mkdir(folder, { mode: 0o700 });
		for (const [name, text] of Object.entries(stop)) await writeFile(join(folder, name), text);
		await writeFile(join(directory, markerFile), marker010(id));

		const storage = await openStorage(directory);
		const files = await openRequestFiles(directory, storage.secrets);
		expect([await files.read("request", "one"), await files.read("request", "two")]).toEqual([
			texts.one,
			texts.two,
		]);
		expect((await readdir(folder)).filter((name) => name.includes(".json"))).toEqual([]);
		await files.keepOnly(
			async () => new Set(["one", "two"]),
			async () => true,
		);
		await storage.close();
		const left = await contents();
		expect(Object.keys(left).sort()).toEqual(["one.sealed", "two.sealed"]);
		expect(JSON.stringify(left)).not.toMatch(/prompt|amber|velvet/);
		expect(await readFile(join(directory, markerFile), "utf8")).toBe(`siluet ${schemaId} ${id}\n`);
	}
});

test("a request that cannot be read stops the conversion before anything is deleted", async () => {
	const { id, close } = await openStorage(directory);
	await close();
	await writeFile(join(folder, "one.json"), texts.one);
	await mkdir(join(folder, "two.json"));
	await writeFile(join(directory, markerFile), marker010(id));
	await expect(openStorage(directory)).rejects.toThrow("two.json to encrypt it");
	expect(await readFile(join(folder, "one.json"), "utf8")).toBe(texts.one);
	expect(await readFile(join(directory, markerFile), "utf8")).toBe(marker010(id));

	await rm(join(folder, "two.json"), { recursive: true });
	await (await openStorage(directory)).close();
	expect(await readdir(folder)).toEqual(["one.sealed"]);
	expect(await readdir(directory)).toContain(databaseFile);
});
