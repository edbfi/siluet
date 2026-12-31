import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { createOwnerDirectory } from "../../../tests/fixtures/owner-directory";

/**
 * What must be unreadable in a copied data directory. Pictures, videos, previews and attachments are
 * plain files, so their folders are not in it.
 */
const covered = ["database", "claim", "requests", "keyring"];
/** Stands for every private word: the username, a prompt, the key, a link, what the provider says. */
const marker = "Heliotrope";
/** What a job is called. Shorter words would be found in random bytes by chance. */
const names = ["Sketch 1", "acme", "studio/sketch:1", "https://", "CREATE TABLE"];

let root: string;
let data: string;
let temporary: string;
beforeEach(async () => {
	root = await createOwnerDirectory("siluet-leak-");
	[data, temporary] = [join(root, "data"), join(root, "tmp")];
	for (const path of [data, temporary]) await mkdir(path, { mode: 0o700 });
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Every form in which the words could stand in a file. */
const forms = (word: string) => [
	Buffer.from(word),
	Buffer.from(word, "utf16le"),
	Buffer.from(Buffer.from(word).toString("hex")),
	...[0, 1, 2].map((shift) =>
		// Base64 of the word at each place in a group of three, without its uncertain ends.
		Buffer.from(
			Buffer.concat([Buffer.alloc(shift), Buffer.from(word)])
				.toString("base64")
				.slice(shift ? 4 : 0, -4),
		),
	),
];
async function scan(folder: string, words: string[], only?: string[]) {
	const found: string[] = [];
	for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		const name = relative(folder, path);
		if (only && !only.includes(name.split("/")[0] ?? "")) continue;
		const bytes = await readFile(path).catch(() => Buffer.alloc(0));
		for (const word of words)
			if (forms(word).some((form) => form.length > 3 && bytes.includes(form)))
				found.push(`${name}: ${word}`);
	}
	return found;
}
/** Files that Turso made for itself. The test's own folders come from the fixtures. */
const spilled = async () =>
	(await readdir(temporary)).filter((name) => !name.startsWith("siluet-"));

function start(mode: "control" | "work" | "lock") {
	const child = Bun.spawn(
		[process.execPath, join(import.meta.dir, "leak-scan.fixture.ts"), mode, data, marker],
		{ env: { ...process.env, TMPDIR: temporary }, stdout: "pipe", stderr: "pipe" },
	);
	const ready = (async () => {
		for await (const part of child.stdout)
			if (Buffer.from(part).toString().includes("ready")) return;
		throw new Error(await new Response(child.stderr).text());
	})();
	return { child, ready };
}

test("the scan finds the words in a plain database, and in what it sorts", async () => {
	const { child, ready } = start("control");
	await ready;
	// Turso deletes such a file after each sort, so this looks while it is there.
	const deadline = Date.now() + 8000;
	let found: string[] = [];
	while (!found.length && Date.now() < deadline) found = await scan(temporary, [marker]);
	child.kill("SIGKILL");
	await child.exited;
	expect(found).not.toEqual([]);
	expect((await scan(data, [marker])).length).toBeGreaterThan(0);
}, 15_000);

test("a studio that was killed at any time leaves nothing to read", async () => {
	const { child, ready } = start("work");
	await ready;
	const deadline = Date.now() + 700;
	while (Date.now() < deadline) {
		expect(await spilled()).toEqual([]);
		await Bun.sleep(2);
	}
	child.kill("SIGKILL");
	await child.exited;
	// The words were there to be found: a long log of changes, and a saved prompt.
	expect((await readFile(join(data, "database", "studio.db-wal"))).length).toBeGreaterThan(100_000);
	expect((await readdir(join(data, "requests"))).length).toBeGreaterThan(0);
	expect(await scan(data, [marker, ...names], covered)).toEqual([]);
	expect(await scan(temporary, [marker])).toEqual([]);
}, 15_000);

test("a locked studio leaves nothing to read, also not its key", async () => {
	const { child, ready } = start("lock");
	await ready;
	expect(await child.exited).toBe(0);
	expect(await scan(data, [marker, ...names], covered)).toEqual([]);
	expect(await scan(temporary, [marker])).toEqual([]);
	expect((await readdir(data)).filter((name) => /key|\.db/.test(name))).toEqual(["keyring"]);
}, 15_000);
