import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import {
	GET,
	HEAD,
} from "../../../../routes/gallery/[jobId]/thumbnail/[position]/[revision]/+server";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, frame, offlineGallery } from "./pair-verification.fixture";
import { productionSave } from "./seedream-save.fixture";

const signal = new AbortController().signal;
const encoder = Object.getPrototypeOf(sharp());

test("only a verified JPEG yields a bounded WebP, including after a keyless restart with both members saved", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	const [row] = await originalStorage(f.db).list(h.id);
	const gallery = () => offlineGallery(f, h);
	const read = (revision: string, retained?: string) =>
		gallery().pairThumbnail?.(h.id, revision, false, signal, retained);
	expect(createGallery(f.db).pairThumbnail).toBeUndefined();
	expect(await read(row.revision)).toBeNull();
	await finish(2);
	await save(1);
	await finish(1);
	await providerStore(f.db).remove("toapis");
	await h.reopen();
	const [video] = await originalStorage(f.db).list(h.id);
	{
		using opens = spyOn(fs, "open");
		expect(await read(video.revision)).toBeNull();
		expect(await read(row.revision, video.revision)).toBeNull();
		h.controls.enabled = false;
		expect(await read(row.revision)).toBeNull();
		h.controls.enabled = true;
		expect(opens).not.toHaveBeenCalled();
	}
	using timeout = spyOn(encoder, "timeout");
	const tile = await read(row.revision);
	if (!tile?.bytes) throw Error("missing thumbnail");
	expect(tile.revision).toBe(row.revision);
	expect(tile.bytes.length).toBeLessThanOrEqual(256 * 1024);
	expect(await sharp(tile.bytes).metadata()).toMatchObject({
		format: "webp",
		width: 10,
		height: 8,
	});
	expect(timeout.mock.calls).toEqual([[{ seconds: 5 }]]);
	expect(await fs.readFile(row.path)).toEqual(frame);
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

async function ready(f: DeliveryFixture) {
	const { h, save, finish, slots } = await captured(f);
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(h.id);
	const gallery = createGallery(f.db, {
		offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
		verification: slots,
	});
	const thumbnail = gallery.pairThumbnail;
	if (!thumbnail) throw Error("missing pair thumbnail reader");
	const read = (request = signal, retained?: string) =>
		thumbnail(h.id, row.revision, false, request, retained);
	const origin = new URL("http://studio.test");
	const route = async (options?: RequestInit, position = "2") =>
		(options?.method === "HEAD" ? HEAD : GET)({
			locals: { studio: { gallery, origin } },
			params: { jobId: h.id, position, revision: row.revision },
			request: new Request(origin, options),
		} as never);
	return { h, row, slots, gallery, read, route, entry: runtimeEntry(f.db) };
}

test("a retained thumbnail needs no reader or payload and cannot reidentify a restored file", async () => {
	await using f = await openDelivery();
	const { h, row, gallery, read, route, entry } = await ready(f);
	const hold = () => gallery.openPairMedia?.(h.id, 2, row.revision, false, signal);
	const held = await Promise.all([hold(), hold()]);
	try {
		const open = fs.open;
		using probe = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			const file = await open(path, ...args);
			if (path === row.path) spyOn(file, "read").mockRejectedValue(Error("unexpected read"));
			return file;
		});
		expect(await read(signal, row.revision)).toEqual({ revision: row.revision });
		expect(probe).toHaveBeenCalledTimes(1);
		const head = await route({ method: "HEAD" });
		expect(head.headers.get("content-type")).toBe("image/webp");
		expect(head.status).toBe(200);
		expect(head.headers.get("x-siluet-revision")).toBe(row.revision);
		expect(head.headers.get("content-length")).toBeNull();
		expect(head.body).toBeNull();
		await fs.rm(row.path);
		await fs.writeFile(row.path, frame);
		expect(await read(signal, row.revision)).toBeNull();
		expect((await originalStorage(f.db).list(h.id))[0].file_identity).toBe(row.file_identity);
	} finally {
		for (const opened of held) if (opened?.kind === "image") opened.image.release();
	}
	expect(await read()).toBeNull();
	expect((await read())?.bytes).toBeDefined();
	expect(entry.pairReaders.size).toBe(0);
	await h.jobs.close();
});

test("transient read and render failures return 503 without repairing or withdrawing a JPEG", async () => {
	await using f = await openDelivery();
	const { h, row, route, slots, entry } = await ready(f);
	const unavailable = { status: 503, body: { message: "Preview unavailable." } };
	{
		using stats = spyOn(fs, "lstat");
		using _busy = spyOn(fs, "open").mockRejectedValueOnce(Error("busy"));
		await expect(route()).rejects.toMatchObject(unavailable);
		using _render = spyOn(encoder, "toBuffer")
			.mockRejectedValueOnce(Error("decode timeout"))
			.mockResolvedValueOnce(Buffer.alloc(256 * 1024 + 1));
		await expect(route()).rejects.toMatchObject(unavailable);
		await expect(route()).rejects.toMatchObject(unavailable);
		expect(stats.mock.calls.filter(([path]) => path === row.path)).toBeEmpty();
	}
	expect((await route()).status).toBe(200);
	expect(slots.held()).toBe(0);
	expect(entry.pairReaders.size).toBe(0);
	await h.jobs.close();
});

test("a thumbnail route refuses crossed, stale and disputed identities before opening a file", async () => {
	await using f = await openDelivery();
	const { h, route } = await ready(f);
	using opens = spyOn(fs, "open");
	for (const position of ["1", "02"])
		await expect(route({}, position)).rejects.toMatchObject({ status: 404 });
	await expect(route({ headers: { "x-siluet-revision": "0".repeat(32) } })).rejects.toMatchObject({
		status: 404,
	});
	await expect(route({ headers: { origin: "http://other.test" } })).rejects.toMatchObject({
		status: 403,
	});
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(job_id, media_position) VALUES (${h.id},0)`),
	);
	await expect(route()).rejects.toMatchObject({ status: 404 });
	expect(opens).not.toHaveBeenCalled();
	await h.jobs.close();
});

test.each(["file", "publication", "access", "shutdown"])(
	"thumbnail handoff rejects a change to %s during rendering",
	async (change) => {
		await using f = await openDelivery();
		const { h, row, read, slots, entry } = await ready(f);
		using render = spyOn(encoder, "toBuffer").mockImplementationOnce(async () => {
			if (change === "file") await fs.rm(row.path);
			if (change === "publication")
				await f.db.use((db) =>
					db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=2`),
				);
			if (change === "access") h.controls.enabled = false;
			if (change === "shutdown") entry.closing.abort();
			return Buffer.from("stale");
		});
		if (change === "shutdown") await expect(read()).rejects.toThrow();
		else expect(await read()).toBeNull();
		expect(render).toHaveBeenCalledTimes(1);
		expect(slots.held()).toBe(0);
		expect(entry.pairReaders.size).toBe(0);
		expect((await originalStorage(f.db).list(h.id))[0].available).toBe(change === "file" ? 0 : 1);
		await h.jobs.close();
	},
);

test("pair and ordinary thumbnails share admission, readers and Save's decoder through joint removal", async () => {
	await using s = await productionSave();
	await s.start().idle();
	const { h, row, gallery, read, route, entry, slots } = await ready(s.f);
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<Buffer>();
	using _render = spyOn(encoder, "toBuffer").mockImplementationOnce(() => {
		started.resolve();
		return resume.promise;
	});
	const active = read();
	await started.promise;
	const ordinary = gallery.thumbnail(s.id, signal);
	try {
		expect(slots.held()).toBe(1);
		const original = await gallery.openImage(s.id, signal);
		expect(original?.bytes).toBeDefined();
		const headers = { "x-siluet-revision": row.revision };
		expect((await route({ headers })).status).toBe(204);
		expect((await route({ method: "HEAD", headers })).status).toBe(200);
		expect(_render).toHaveBeenCalledTimes(1);
		original?.release();
		const stop = new AbortController();
		const aborted = read(stop.signal);
		stop.abort();
		await expect(aborted).rejects.toBe(stop.signal.reason);
		const queued = read();
		expect(entry.pairReaders.get(h.id)?.size).toBe(2);
		const removing = offlineGallery(s.f, h, async (id) => h.jobs.pairWorker?.discard(id));
		await removing.removePair?.(h.id, 2, row.revision, "remove-both", signal);
		expect(await queued).toBeNull();
		expect(entry.pairReaders.get(h.id)?.size).toBe(1);
		expect(slots.held()).toBe(1);
	} finally {
		resume.resolve(Buffer.from("stale"));
	}
	expect(await active).toBeNull();
	expect((await ordinary)?.bytes).toBeDefined();
	expect(entry.pairReaders.size).toBe(0);
	expect(slots.held()).toBe(0);
	await h.jobs.close();
});
