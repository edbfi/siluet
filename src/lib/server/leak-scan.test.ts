import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import sharp from "sharp";
import { imageEnv } from "../../../scripts/start";
import { leaksIn } from "../../../tests/fixtures/leaks";
import { createOwnerDirectory } from "../../../tests/fixtures/owner-directory";
import { cleanImage } from "./jobs/clean-image";
import { createThumbnail } from "./media/thumbnail";

/** The folders of a picture, its preview and an attached copy. */
const pictureFolders = ["gallery", "previews", "attachments"];
/** What must be unreadable in a copied data directory. The rest is public. */
const covered = ["database", "claim", "requests", "keyring", ...pictureFolders];
/** Stands for every private word: the username, a prompt, the key, a link, what the provider says. */
const marker = "Heliotrope";
/** What a job is called. Shorter words would be found in random bytes by chance. */
const names = [
	"Sketch 1",
	"acme",
	"studio/sketch:1",
	"studio-sketch-1",
	"https://",
	"CREATE TABLE",
];
const noise = crypto.getRandomValues(new Uint8Array(400 * 300 * 3));
const photo = await sharp(noise, { raw: { width: 400, height: 300, channels: 3 } })
	.withExifMerge({ IFD0: { Artist: marker } })
	.jpeg()
	.toBuffer();
const read = async () => photo;
/** The bytes of each file that a studio makes of the photo. */
const pictures = {
	photo,
	preview: await createThumbnail(read),
	cleaned: await cleanImage(read, "image/jpeg"),
};

let root: string;
let data: string;
let temporary: string;
beforeEach(async () => {
	root = await createOwnerDirectory("siluet-leak-");
	[data, temporary] = [join(root, "data"), join(root, "tmp")];
	for (const path of [data, temporary]) await mkdir(path, { mode: 0o700 });
	await writeFile(join(root, "photo.jpg"), photo);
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
/** Files that Turso or sharp made for itself. The test's own folders come from the fixtures. */
const spilled = async () =>
	(await readdir(temporary)).filter((name) => !name.startsWith("siluet-"));

/** Nothing private can be read, although there is a file of every kind. */
async function expectNothing() {
	expect(await scan(data, [marker, ...names], covered)).toEqual([]);
	expect(await scan(temporary, [marker])).toEqual([]);
	for (const folder of [data, temporary]) expect(await leaksIn(folder, pictures)).toEqual([]);
	for (const folder of pictureFolders) {
		const files = await readdir(join(data, folder));
		expect(files.length).toBeGreaterThan(0);
		for (const name of files) expect(name).toMatch(/^[0-9a-f-]{36}(\.partial)?$/);
	}
}

function start(mode: "control" | "work" | "lock") {
	const child = Bun.spawn(
		[process.execPath, join(import.meta.dir, "leak-scan.fixture.ts"), mode, data, marker],
		{ env: { ...process.env, ...imageEnv, TMPDIR: temporary }, stdout: "pipe", stderr: "pipe" },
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
	const deadline = Date.now() + 30_000;
	let found: string[] = [];
	while (!found.length && Date.now() < deadline) found = await scan(temporary, [marker]);
	child.kill("SIGKILL");
	await child.exited;
	expect(found).not.toEqual([]);
	expect((await scan(data, [marker])).length).toBeGreaterThan(0);
	expect(await leaksIn(data, pictures)).toEqual([`photo in ${join(data, "plain.jpg")}`]);
}, 60_000);

test("a studio that was killed at any time leaves nothing to read", async () => {
	const { child, ready } = start("work");
	await ready;
	const deadline = Date.now() + 700;
	// The words have to be there to be found: in a long log of changes, which Turso empties now and then.
	const log = Bun.file(join(data, "database", "studio.db-wal"));
	while (Date.now() < deadline || (await log.stat()).size < 100_000) {
		expect(await spilled()).toEqual([]);
		await Bun.sleep(2);
	}
	child.kill("SIGKILL");
	await child.exited;
	// And in a saved prompt.
	expect((await readdir(join(data, "requests"))).length).toBeGreaterThan(0);
	await expectNothing();
}, 60_000);

test("a locked studio leaves nothing to read, also not its key", async () => {
	const { child, ready } = start("lock");
	await ready;
	expect(await child.exited).toBe(0);
	await expectNothing();
	expect((await readdir(data)).filter((name) => /key|\.db/.test(name))).toEqual(["keyring"]);
}, 60_000);
