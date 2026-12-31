import { expect, test } from "bun:test";
import { cp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { finished, first } from "../../../../tests/fixtures/jobs";
import { leaksIn } from "../../../../tests/fixtures/leaks";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import {
	attachmentId,
	publish,
	scriptedProvider,
	testStudio,
} from "../../../../tests/fixtures/studio";
import { oneAtATime } from "../one-at-a-time";

const noise = crypto.getRandomValues(new Uint8Array(60 * 40 * 3));
const photo = await sharp(noise, { raw: { width: 60, height: 40, channels: 3 } })
	.withExifMerge({ IFD0: { Artist: "Ada Lovelace" }, IFD3: { GPSLatitude: "51/1 30/1 2674/100" } })
	.jpeg()
	.toBuffer();
const original = { photo, artist: "Ada Lovelace" };
const folders = ["gallery", "previews", "attachments"] as const;

/** The files in each folder, whole and partial. */
async function filesIn(directory: string) {
	const names = await Promise.all(folders.map((folder) => readdir(join(directory, folder))));
	return Object.fromEntries(folders.map((folder, n) => [folder, names[n] ?? []]));
}
const isWhole = (name: string) => !name.endsWith(".partial");

/** Kill the fixture at each step in turn, on a copy of `directory`, and look at what it leaves. */
async function atEachStep(
	directory: string,
	env: Record<string, string>,
	look: (copy: string) => Promise<void>,
) {
	const fixture = join(import.meta.dir, "crash.fixture.ts");
	const inTurn = oneAtATime();
	const parent = await createOwnerDirectory("siluet-steps-");
	const source = join(parent, "photo.jpg");
	await writeFile(source, photo);
	async function run(step: number) {
		const copy = join(parent, String(step));
		await cp(directory, copy, { recursive: true });
		const child = Bun.spawn([process.execPath, "test", fixture], {
			env: { ...process.env, ...env, CRASH_AT: `${step}`, CRASH_DIR: copy, CRASH_FILE: source },
			stdout: "ignore",
			stderr: "pipe",
		});
		const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
		const killed = child.signalCode === "SIGKILL";
		if (!killed) expect(code, output).toBe(0);
		expect(await leaksIn(copy, original)).toEqual([]);
		await inTurn(() => look(copy));
		return killed;
	}
	try {
		let steps = 0;
		for (let isOver = false; !isOver; steps += 4)
			isOver = (await Promise.all([1, 2, 3, 4].map((n) => run(steps + n)))).includes(false);
		return steps;
	} finally {
		await rm(parent, { recursive: true, force: true });
	}
}

test("a save that is killed at any step is finished once, or starts anew", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	provider.tasks.set("task-1", finished(["https://files.example.com/result"]));
	let fetched = 0;
	using _ = publish("/result", () => {
		fetched++;
		return new Response(photo);
	});
	const outcomes = new Set<string>();
	const steps = await atEachStep(
		test.directory,
		{ CRASH_CLOCK: String(test.clock.now) },
		async (copy) => {
			const wasInPlace = (await filesIn(copy)).gallery?.some(isWhole);
			const before = fetched;
			const next = await testStudio(provider, { directory: copy, at: test.clock.now + 2000 });
			await next.after(60_000);
			expect(await next.job(id)).toMatchObject({ state: "done", files: [{ type: "image/jpeg" }] });
			if (wasInPlace) expect(fetched).toBe(before);
			const { items } = await next.studio.gallery.list();
			expect(items).toHaveLength(1);
			const saved = await next.studio.gallery.open(items[0]?.id ?? "");
			expect(saved?.size).toBe(photo.length);
			await saved?.handle.close();
			const name = [items[0]?.id];
			// The preview is made in the background after a start.
			while ((await filesIn(copy)).previews?.join() !== name.join()) await Bun.sleep(5);
			expect(await filesIn(copy)).toEqual({ gallery: name, previews: name, attachments: [] });
			await next.close();
			outcomes.add(wasInPlace ? "finished" : "anew");
		},
	);
	expect(steps).toBeGreaterThan(8);
	expect([...outcomes].sort()).toEqual(["anew", "finished"]);
}, 60_000);

test("a photo with GPS is never readable on the disk, wherever its arrival is killed", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	const outcomes = new Set<string>();
	await atEachStep(
		test.directory,
		{ CRASH_CLOCK: String(test.clock.now), CRASH_ATTACHMENT: id },
		async (copy) => {
			const wasInPlace = (await filesIn(copy)).attachments?.some(isWhole);
			const next = await testStudio(provider, { directory: copy, at: test.clock.now });
			const file = [id.slice("attachment:".length)];
			expect((await filesIn(copy)).attachments).toEqual(wasInPlace ? file : []);
			// A finished file is kept, so what the page sends again is not even looked at.
			const again = next.attach(id, wasInPlace ? "anything" : photo);
			expect(await again).toEqual({ treatment: "cleaned" });
			expect((await filesIn(copy)).attachments).toEqual(file);
			await next.send({ prompt: "Edit", image_urls: [id] });
			await next.studio.settled();
			const { width, exif } = await sharp(provider.uploads.at(-1)?.bytes).metadata();
			expect([width, exif]).toEqual([60, undefined]);
			await next.close();
			outcomes.add(wasInPlace ? "finished" : "anew");
		},
	);
	expect([...outcomes].sort()).toEqual(["anew", "finished"]);
	// The search finds what is there.
	await writeFile(join(test.directory, "attachments", "plain"), photo);
	expect(await leaksIn(test.directory, original)).toHaveLength(2);
}, 60_000);
