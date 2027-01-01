import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { finished, gallery, image, serve, task } from "../../../tests/fixtures/jobs";
import { leaksIn } from "../../../tests/fixtures/leaks";
import { scriptedProvider, type TestStudio, testStudio } from "../../../tests/fixtures/studio";
import { imageTurn } from "./media/image-turn";
import { codeMs, createMedia, type MediaSource } from "./media/media";
import { maxRangeBytes } from "./media/reply";
import { refuse } from "./refused";

const mb = 1024 * 1024;
const going = new AbortController().signal;
/** Where the second and third segment of an encrypted file begin, in the file's own bytes. */
const [second, third] = [mb - 56, 2 * mb - 72];
function clipOf(size: number) {
	const clip = Buffer.alloc(size, Buffer.from(Array.from({ length: 251 }, (_, n) => n)));
	clip.write("\x1a\x45\xdf\xa3 webm", "latin1");
	return clip;
}
/** Larger than a reply that is read whole. */
const clip = clipOf(9 * mb);

const provider = scriptedProvider();
let studio: TestStudio;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
	studio = await testStudio(provider);
	const live = { ended: () => new AbortController().signal, isLive: async () => true };
	const media = createMedia(studio.studio.gallery, live, { shutdown: live.ended() });
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const [, id = "", download] = new URL(request.url).pathname.split("/");
			const reply = download
				? media
						.createCode(id.split(","), "session", going)
						.then((code) => media.download(request, code))
				: media.reply(request, id, "session");
			return (await reply.catch(refuse)) ?? new Response(null, { status: 404 });
		},
	});
});
afterAll(async () => {
	await server.stop(true);
	await studio[Symbol.asyncDispose]();
});
const get = (path: string, range?: string, method = "GET") =>
	fetch(new URL(path, server.url), { method, headers: range ? { range } : {} });

/** Save these files as one job, and give what Gallery then lists for them. */
async function save(...files: (Uint8Array | string)[]) {
	const links = files.map((bytes) => studio.host("file", serve(bytes)));
	const job = await studio.job(await task(studio, provider, finished(links)));
	expect(job.state).toBe("done");
	return job.files;
}
const pathOf = (id: string) => join(studio.directory, "gallery", id);
async function flip(path: string, at: number) {
	const bytes = await readFile(path);
	bytes[at] = (bytes[at] ?? 0) ^ 1;
	await writeFile(path, bytes);
}
/** Close a studio so that it stopped after its files were in place, and before their rows said so. */
async function stopUnfinished({ storage, close }: TestStudio) {
	await storage.use((db) => db.run(sql`UPDATE asset SET missing=1, saved_at=NULL`));
	await storage.use((db) => db.run(sql`UPDATE result SET state='pending'`));
	await storage.use((db) => db.run(sql`UPDATE job SET state='saving', act_at=0`));
	await close();
}

test("files and previews are ciphertext under random names, and a download is the file itself", async () => {
	const [picture, video] = await save(image, clip);
	const id = picture?.id ?? "";
	expect(picture?.name).toMatch(/^2026-01-02 studio-sketch-1 [0-9a-f]{12} 1\.png$/);
	const names = await gallery(studio);
	expect(names).toContain(id);
	for (const name of names) expect(name).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);

	const preview = await (await get(`/${id}.preview`)).bytes();
	expect((await sharp(preview).metadata()).format).toBe("webp");
	expect(await leaksIn(studio.directory, { image, clip, preview })).toEqual([]);

	const download = await get(`/${id}/download`);
	expect(download.headers.get("content-disposition")).toContain(`filename="${picture?.name}"`);
	expect(Buffer.from(await download.bytes())).toEqual(image);
	expect(Buffer.from(await (await get(`/${video?.id}/download`)).bytes()).equals(clip)).toBe(true);
	expect(Buffer.from(await (await get(`/${video?.id}`)).bytes()).equals(clip)).toBe(true);
	const head = await get(`/${video?.id}`, undefined, "HEAD");
	expect(head.headers.get("content-length")).toBe(String(clip.length));
});

test("a range is exact wherever it meets the edge of a segment", async () => {
	const [video] = await save(clip);
	for (const edge of [second, third])
		for (const [start, end] of [
			[edge - 1, edge - 1],
			[edge, edge],
			[edge - 1, edge],
			[edge - 70_000, edge + 70_000],
		] as const) {
			const reply = await get(`/${video?.id}`, `bytes=${start}-${end}`);
			expect(reply.status).toBe(206);
			expect(reply.headers.get("content-range")).toBe(`bytes ${start}-${end}/${clip.length}`);
			expect(Buffer.from(await reply.bytes())).toEqual(clip.subarray(start, end + 1));
		}
	const open = await get(`/${video?.id}`, `bytes=${second - 5}-`);
	expect(
		Buffer.from(await open.bytes()).equals(clip.subarray(second - 5).subarray(0, maxRangeBytes)),
	).toBe(true);
	const tail = await get(`/${video?.id}`, "bytes=-3");
	expect(Buffer.from(await tail.bytes())).toEqual(clip.subarray(-3));
});

test("a file that was swapped, cut or changed is refused in words, and Diagnostics notes it", async () => {
	const small = clipOf(3 * mb);
	const refused = async (id: string, range?: string) => {
		const reply = await get(`/${id}`, range);
		expect(reply.status).toBe(422);
		expect(await reply.json()).toEqual({
			message: "This file is damaged on the disk. Restore it from a backup.",
		});
	};
	const [a, b, cut, changed, large] = (await save(small, small, small, small, clip)).map(
		({ id }) => id,
	);
	if (!a || !b || !cut || !changed || !large) throw new Error("Not saved.");
	const [first, other] = await Promise.all([readFile(pathOf(a)), readFile(pathOf(b))]);
	await writeFile(pathOf(a), other);
	await writeFile(pathOf(b), first);
	for (const id of [a, b]) await refused(id);
	await writeFile(pathOf(cut), (await readFile(pathOf(cut))).subarray(0, 2 * mb));
	await refused(cut, "bytes=0-9");

	await flip(pathOf(changed), third + 500);
	// What comes before the damage is still right, and nothing after it is given out.
	expect((await get(`/${changed}`, "bytes=0-9")).status).toBe(206);
	await refused(changed, `bytes=${third - 5}-${third + 5}`);
	await refused(changed);
	await flip(pathOf(large), 8 * mb);
	// This one has started by the time it is noticed, so it breaks off.
	await expect(get(`/${large}/download`).then((reply) => reply.bytes())).rejects.toThrow();

	const { events } = await studio.studio.diagnostics.list({});
	const [event] = events.filter(({ type }) => type === "gallery.damaged");
	expect(event).toMatchObject({
		level: "warning",
		message: "A file in Gallery is damaged and does not open.",
		detail: {},
	});
});

/** What an archive holds, by its central directory, and with every checksum compared. */
function unzip(zip: Buffer) {
	const end = zip.length - 22;
	expect(zip.readUInt32LE(end)).toBe(0x06054b50);
	const files: { name: string; bytes: Buffer; time: number }[] = [];
	for (let at = zip.readUInt32LE(end + 16); at < end; ) {
		const [size, nameLength] = [zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28)];
		const local = zip.readUInt32LE(at + 42);
		const start = local + 30 + zip.readUInt16LE(local + 26);
		const bytes = zip.subarray(start, start + size);
		expect(zip.readUInt32LE(at + 16)).toBe(Bun.hash.crc32(bytes));
		const [clock, day] = [zip.readUInt16LE(at + 12), zip.readUInt16LE(at + 14)];
		files.push({
			name: zip.toString("utf8", at + 46, at + 46 + nameLength),
			bytes,
			time: new Date(
				1980 + (day >> 9),
				((day >> 5) & 15) - 1,
				day & 31,
				clock >> 11,
				(clock >> 5) & 63,
				(clock & 31) * 2,
			).getTime(),
		});
		at += 46 + nameLength;
	}
	expect(files).toHaveLength(zip.readUInt16LE(end + 10));
	return files;
}
const setName = (id: string | undefined, name: string) =>
	studio.storage.use((db) => db.run(sql`UPDATE asset SET name=${name} WHERE id=${id}`));

test("several files come as one archive, with names of their own and the time they were saved", async () => {
	const small = clipOf(3 * mb);
	const files = await save(image, clip, small);
	const ids = files.map(({ id }) => id);
	await setName(ids[0], "Größe 海.png");
	await setName(ids[1], "größe 海.png");
	const reply = await get(`/${[...ids, ids[0]].join()}/download`);
	expect(reply.headers.get("content-disposition")).toMatch(
		/^attachment; filename="Siluet \d{4}-\d\d-\d\d\.zip"/,
	);
	const zip = Buffer.from(await reply.bytes());
	const held = unzip(zip);
	expect(held.map(({ name }) => name)).toEqual([
		"Größe 海.png",
		"größe 海 (2).png",
		files[2]?.name ?? "",
	]);
	for (const [n, bytes] of [image, clip, small].entries())
		expect(held[n]?.bytes.equals(bytes)).toBe(true);
	const { items } = await studio.studio.gallery.list();
	const savedAt = items.find(({ id }) => id === ids[0])?.savedAt ?? 0;
	expect(held[0]?.time).toBe(Math.floor(savedAt / 2000) * 2000);
});

test("an archive with a file that is damaged or gone is refused by name, or breaks off", async () => {
	const files = await save(image, image, image, clip, image);
	const [good = "", damaged = "", gone = "", late = "", unreadable = ""] = files.map(
		({ id }) => id,
	);
	await flip(pathOf(damaged), 60);
	await rm(pathOf(gone));
	await rm(pathOf(unreadable));
	await symlink(pathOf(good), pathOf(unreadable));
	const refused = await get(
		`/${[good, damaged, gone, unreadable, "never", "neither"].join()}/download`,
	);
	expect(refused.status).toBe(422);
	expect(await refused.json()).toEqual({
		message: `Nothing was downloaded. These files cannot be read: ${files[1]?.name}, ${files[2]?.name}, ${files[4]?.name}, 2 removed files.`,
		unavailable: [damaged, gone, unreadable, "never", "neither"],
	});
	const one = await get(`/${unreadable}/download`);
	expect(await one.json()).toEqual({
		message: `Nothing was downloaded. This file cannot be read: ${files[4]?.name}.`,
		unavailable: [unreadable],
	});
	const { events: found } = await studio.studio.diagnostics.list({ level: "warning" });
	expect(found.slice(0, 3).map(({ type }) => type)).toEqual([
		"gallery.unreadable",
		"gallery.missing",
		"gallery.damaged",
	]);

	await studio.studio.diagnostics.clear();
	await flip(pathOf(late), 8 * mb);
	await expect(get(`/${good},${late}/download`).then((reply) => reply.bytes())).rejects.toThrow();
	const { events } = await studio.studio.diagnostics.list({});
	expect(events).toMatchObject([{ type: "gallery.damaged", level: "warning" }]);

	// Removed after the archive was checked.
	await studio.studio.diagnostics.clear();
	const live = { ended: () => new AbortController().signal, isLive: async () => true };
	const media = createMedia(studio.studio.gallery, live, { shutdown: live.ended() });
	const [removed = ""] = (await save(image)).map(({ id }) => id);
	const code = await media.createCode([good, removed], "session", going);
	await studio.studio.gallery.remove(removed);
	await expect(media.download(new Request("http://127.0.0.1/"), code)).rejects.toThrow(
		"cannot be read",
	);
	const { events: noted } = await studio.studio.diagnostics.list({ level: "warning" });
	expect(noted).toMatchObject([
		{ type: "gallery.removed", message: "A file was removed during a download." },
	]);
});

test("a code for several files works once and only while its session lives, and a lock ends the archive", async () => {
	const ids = (await save(clip, clip)).map(({ id }) => id);
	const shutdown = new AbortController();
	const over = new Set<string>();
	let time = 0;
	let [open, most] = [0, 0];
	const { find, open: openFile } = studio.studio.gallery;
	const source: MediaSource = {
		find,
		async open(id) {
			const file = await openFile(id);
			if (!file) return null;
			most = Math.max(most, ++open);
			const { read, close } = file.handle;
			const count = () => {
				open--;
				return close();
			};
			return { ...file, handle: { read, close: count } };
		},
	};
	const media = createMedia(
		source,
		{ ended: () => new AbortController().signal, isLive: async (session) => !over.has(session) },
		{ shutdown: shutdown.signal, now: () => time },
	);
	const download = (code: string) => media.download(new Request("http://127.0.0.1/"), code);

	const whole = await download(await media.createCode(ids, "one", going));
	expect((await whole?.bytes())?.length).toBeGreaterThan(2 * clip.length);
	expect({ open, most }).toEqual({ open: 0, most: 1 });

	const code = await media.createCode(ids, "one", going);
	const reader = (await download(code))?.body?.getReader();
	expect((await reader?.read())?.done).toBe(false);
	expect(await download(code)).toBeNull();
	const signedOut = await media.createCode(ids, "two", going);
	over.add("two");
	expect(await download(signedOut)).toBeNull();
	const old = await media.createCode(ids, "one", going);
	time += codeMs;
	expect(await download(old)).toBeNull();

	const cancelled = media.createCode(ids, "one", AbortSignal.abort());
	await expect(cancelled).rejects.toThrow("cancelled");

	shutdown.abort();
	const drain = async () => {
		while (!(await reader?.read())?.done);
	};
	await expect(drain()).rejects.toThrow("closed");
	await expect(media.createCode(ids, "one", going)).rejects.toThrow("locking");
	expect(open).toBe(0);
});

test("an image that is too large for a preview is saved without one", async () => {
	const large = await sharp({
		create: { width: 10_100, height: 10_000, channels: 3, background: "teal" },
	})
		.toColourspace("b-w")
		.png({ compressionLevel: 1 })
		.toBuffer();
	const [saved] = await save(large);
	expect(saved).toMatchObject({ type: "image/png" });
	expect(saved?.preview).toBeUndefined();
	expect(await readdir(join(studio.directory, "previews"))).not.toContain(saved?.id);
	expect(Buffer.from(await (await get(`/${saved?.id}/download`)).bytes()).equals(large)).toBe(true);
});

test("a stopped save whose file is damaged far into it is deleted, noted and made again", async () => {
	await using test = await testStudio(provider);
	const small = clipOf(3 * mb);
	const id = await task(test, provider, finished([test.host("a", serve(small))]));
	const [old = ""] = await gallery(test);
	await stopUnfinished(test);
	await flip(join(test.directory, "gallery", old), third + 500);
	const next = await testStudio(provider, { directory: test.directory, at: test.clock.now });
	await next.studio.settled();
	const { files } = await next.job(id);
	expect(files).toHaveLength(1);
	expect(files[0]?.id).not.toBe(old);
	expect(await gallery(next)).toEqual([files[0]?.id ?? ""]);
	const { events } = await next.studio.diagnostics.list({});
	expect(events.filter(({ type }) => type === "gallery.damaged")).toMatchObject([{ job: id }]);
	await next.close();
});

test("a preview belongs to its size on record, and none outlives its file", async () => {
	const [first, second] = await save(clip, clip);
	const [kept, removed] = [first?.id ?? "", second?.id ?? ""];
	const { setPoster, remove } = studio.studio.gallery;
	const other = await sharp(image).resize(700, 500).negate().toBuffer();
	await Promise.all([setPoster(kept, image), setPoster(kept, other)]);
	expect((await get(`/${kept}.preview`)).status).toBe(200);
	await Promise.all([setPoster(removed, image), remove(removed)]);
	expect(await readdir(join(studio.directory, "previews"))).not.toContain(removed);

	// A damaged one is given up, and can then be made again.
	await flip(join(studio.directory, "previews", kept), 60);
	expect((await get(`/${kept}.preview`)).status).toBe(422);
	expect((await get(`/${kept}.preview`)).status).toBe(404);
	await setPoster(kept, image);
	expect((await get(`/${kept}.preview`)).status).toBe(200);
});

test("a stopped save that cannot be read is downloaded again, and its file stays", async () => {
	await using test = await testStudio(provider);
	await task(test, provider, finished([test.host("a", serve(image))]));
	const [old = ""] = await gallery(test);
	await stopUnfinished(test);
	const [path, away] = [join(test.directory, "gallery", old), join(test.directory, "away")];
	await rename(path, away);
	await symlink(away, path);
	for (const isReadable of [false, true]) {
		if (isReadable) await rename(away, path);
		const next = await testStudio(provider, { directory: test.directory });
		await next.studio.settled();
		const { items } = await next.studio.gallery.list();
		expect(items).toHaveLength(1);
		expect(items[0]?.id).not.toBe(old);
		expect(await gallery(next)).toEqual([old, items[0]?.id ?? ""].sort());
		// Nothing else names it any more.
		const { events } = await next.studio.diagnostics.list({});
		const noted = events.filter(({ type }) => type === "gallery.unreadable");
		expect(noted.map(({ message }) => message.includes(old))).toEqual([true]);
		await next.close();
	}
});

test("a file that could not be read is not lost while its replacement fails, and ends its job", async () => {
	await using test = await testStudio(provider);
	let isGone = false;
	const answer = () => new Response(isGone ? "" : image, { status: isGone ? 404 : 200 });
	const id = await task(test, provider, finished([test.host("a", answer)]));
	const [old = ""] = await gallery(test);
	await stopUnfinished(test);
	const [path, away] = [join(test.directory, "gallery", old), join(test.directory, "away")];
	await rename(path, away);
	await symlink(away, path);
	const next = await testStudio(provider, { directory: test.directory, at: test.clock.now });
	{
		using _ = spyOn(fs, "rename").mockRejectedValue(new Error("The disk failed."));
		await next.studio.settled();
	}
	expect((await next.job(id)).message).toBe("A file could not be written.");
	isGone = true;
	await next.after(48 * 3_600_000);
	expect(await next.job(id)).toMatchObject({ state: "not-saved", paused: true, files: [] });
	await next.close();

	await rename(away, path);
	const last = await testStudio(provider, { directory: test.directory, at: next.clock.now });
	await last.studio.settled();
	expect(await last.job(id)).toMatchObject({ state: "done", files: [{ id: old }] });
	expect((await last.job(id)).message).toBeFalsy();
	// The replacement that failed left no file to name.
	const { events } = await last.studio.diagnostics.list({});
	expect(events.filter(({ type }) => type === "gallery.unreadable")).toEqual([]);
	await last.close();
});

test("a file that is finished in the background and then deleted is not downloaded again", async () => {
	await using test = await testStudio(provider);
	const gate = Promise.withResolvers<void>();
	const fetched = { a: 0, b: 0 };
	const a = test.host("a", async () => {
		if (fetched.a++) await gate.promise;
		return new Response(image as BodyInit);
	});
	const b = test.host("b", () => {
		fetched.b++;
		return new Response(image as BodyInit);
	});
	const { files } = await test.job(await task(test, provider, finished([a, b])));
	const [first = "", second = ""] = files.map(({ id }) => id);
	await test.studio.gallery.remove(first);
	await stopUnfinished(test);
	const next = await testStudio(provider, { directory: test.directory });
	// The job has read what it still has to save, and waits for the first file.
	const settled = next.studio.settled();
	while (fetched.a < 2 || !(await next.studio.gallery.list()).items.length) await Bun.sleep(2);
	await next.studio.gallery.remove(second);
	gate.resolve();
	await settled;
	expect(fetched).toEqual({ a: 2, b: 1 });
	expect(await gallery(next)).toHaveLength(1);
	await next.close();
});

test("preview recovery reaches older files even when a whole batch cannot open", async () => {
	await using test = await testStudio(provider);
	const job = await task(test, provider, finished([test.host("photo", serve(image))]));
	const id = (await test.job(job)).files[0]?.id ?? "";
	await rm(join(test.directory, "previews", id));
	await test.storage.transaction(async (tx) => {
		await tx.run(sql`UPDATE asset SET preview=NULL WHERE id=${id}`);
		const unavailable = Array.from(
			{ length: 60 },
			() =>
				sql`(${crypto.randomUUID()}, 0, 'a', 'm', 'Model', 'a.png', 'image/png', 'image', 1, 0, 1)`,
		);
		await tx.run(sql`INSERT INTO asset
			(id, position, provider, model, title, name, type, kind, size, missing, saved_at)
			VALUES ${sql.join(unavailable, sql`,`)}`);
	});
	await test.studio.gallery.finish();
	expect((await test.job(job)).files[0]?.preview).toBeDefined();
});

test("a studio that closes ends its saves and previews, touches nothing afterwards, and goes on next time", async () => {
	await using test = await testStudio(provider);
	// Another image is being worked on, so this preview has to wait.
	const other = Promise.withResolvers<void>();
	void imageTurn(() => other.promise);
	const [quick, slow] = [test.host("quick", serve(image)), test.host("slow", () => stalled())];
	const stalled = () => new Response(new ReadableStream({ start: (c) => c.enqueue(image) }));
	const saving = [quick, slow].map((url) => task(test, provider, finished([url])));
	while ((await test.studio.gallery.list()).items.length < 1 || (await gallery(test)).length < 2)
		await Bun.sleep(2);
	const closing = test.close();
	other.resolve();
	await closing;
	const state = async () => [
		await gallery(test),
		await readdir(join(test.directory, "previews")),
		(await stat(join(test.directory, "database", "studio.db"))).mtimeMs,
	];
	const after = await state();
	expect(after.slice(0, 2)).toEqual([[expect.not.stringContaining(".partial")], []]);
	const use = spyOn(test.storage, "use");
	await Bun.sleep(100);
	expect(await state()).toEqual(after);
	expect(use).not.toHaveBeenCalled();
	await Promise.allSettled(saving);

	// The next opening makes up for the preview, and closing waits for that too.
	const another = Promise.withResolvers<void>();
	void imageTurn(() => another.promise);
	const between = await testStudio(provider, { directory: test.directory });
	await Bun.sleep(50);
	const closed = between.close().then(() => "closed");
	expect(await Promise.race([closed, Bun.sleep(100).then(() => "waiting")])).toBe("waiting");
	another.resolve();
	await closed;

	const next = await testStudio(provider, { directory: test.directory });
	await next.studio.settled();
	expect((await next.studio.gallery.list()).items).toMatchObject([{ preview: expect.any(String) }]);
	await next.close();
});
