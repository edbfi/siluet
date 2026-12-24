import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { box } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { jpeg } from "../media-cleanup/original.fixture";
import { fileIdentity } from "./file-integrity";
import { createGallery, seedanceDelivery } from "./gallery";
import { pairMedia, savedMedia } from "./media-route";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip, frame, offlineGallery } from "./pair-verification.fixture";

const origin = new URL("http://studio.test");
const request = (options?: RequestInit) => new Request(origin, options);
test("both mismatched verified members play offline after restart while positioned Gallery reads remain closed", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await finish(2);
	const [still] = await originalStorage(f.db).list(h.id);
	const signal = new AbortController().signal;
	const savedAt = h.controls.time;
	const early = offlineGallery(f, h);
	const verifiedFrame = {
		position: 2,
		status: "verified",
		revision: still.revision,
		size: frame.length,
	} as const;
	const image = { ...verifiedFrame, mime: "image/jpeg", width: 16, height: 8, savedAt } as const;
	const busy = { position: 1, status: "active" } as const;
	expect(await early.pairDetail?.(h.id, signal)).toEqual({
		jobs: [busy, verifiedFrame],
		gallery: { members: [busy, image], comparison: "video-unavailable" },
	});
	const head = await pairMedia(
		{ origin, gallery: early },
		h.id,
		2,
		still.revision,
		request({ method: "HEAD" }),
	);
	expect(head.status).toBe(200);
	await save(1);
	await finish(1);
	await providerStore(f.db).remove("toapis");
	await f.db.use((db) => db.run(sql`DELETE FROM provider_inventory`));
	h.controls.time = h.controls.expiry;
	await h.reopen();
	const seedance = seedanceDelivery(f.db, {
		reading: () => false,
		enabled: () => true,
		now: () => h.controls.time,
	});
	const gallery = offlineGallery(f, h);
	const detail = await gallery.pairDetail?.(h.id, signal);
	if (!detail?.gallery) throw Error("Missing offline detail");
	expect(detail.gallery.comparison).toBe("mismatch");
	expect(detail.gallery.members[1]).toEqual(image);
	for (const member of detail.gallery.members) {
		if (!("revision" in member)) throw Error("Missing verified reference");
		const { position, revision } = member;
		const job = detail.jobs[position - 1];
		if (job.status !== "verified") throw Error("Missing original reference");
		const original = await gallery.downloadCapture(h.id, job, signal);
		const bytes = position === 1 ? clip : frame;
		if (!original) throw Error("Missing capture");
		expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
		const mime = position === 1 ? "video/mp4" : "image/jpeg";
		expect(await seedance.exportPairMedia(h.id, signal, member)).toBeNull();
		const saved = await gallery.exportPairMedia?.(h.id, signal, member);
		if (!saved) throw Error("Missing verified export");
		expect(saved.path).toMatch(
			position === 1 ? /siluet-video-.*\.mp4$/ : /siluet-image-.*-2-[a-f0-9-]+\.jpg$/,
		);
		expect(await fs.readFile(saved.path)).toEqual(bytes);
		for (const method of ["GET", "HEAD"]) {
			const req = request({ method, headers: { "x-siluet-revision": revision } });
			await expect(
				savedMedia({ gallery, origin }, h.id, origin, req, position),
			).rejects.toMatchObject({ status: 404 });
			const res = await pairMedia({ gallery, origin }, h.id, position, revision, req);
			expect(res.headers.get("content-type")).toBe(mime);
			expect(res.headers.get("cache-control")).toContain("no-store");
			expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
			if (method === "GET") expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);
			else expect(res.headers.get("content-length")).toBe(String(bytes.length));
		}
		const attachment = await pairMedia(
			{ gallery, origin },
			h.id,
			position,
			revision,
			new Request(new URL("?download=1", origin)),
		);
		expect(attachment.headers.get("content-disposition")).toEndWith(
			position === 1 ? '-1.mp4"' : '-2.jpg"',
		);
		expect(attachment.headers.get("x-siluet-length")).toBe(String(bytes.length));
		expect(Buffer.from(await attachment.arrayBuffer())).toEqual(bytes);
	}
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("losing the pinned publication before link refuses Gallery export but leaves the Jobs capture available", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	const [ref] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const signal = new AbortController().signal;
	const publish = () => gallery.exportPairMedia?.(h.id, signal, ref);
	expect(await publish()).toBeNull();
	await finish(2);
	const open = fs.open;
	let changed = false;
	using _late = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await open(path, ...args);
		if (!changed && args[0] !== "wx" && String(path).includes("/exports/.siluet-")) {
			const close = file.close.bind(file);
			file.close = async () => {
				await close();
				await f.db.use((db) =>
					db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=2`),
				);
				changed = true;
			};
		}
		return file;
	});
	expect(await publish()).toBeNull();
	expect(changed).toBe(true);
	expect(await fs.readdir(`${f.db.directory}/exports`)).toBeEmpty();
	const original = await gallery.exportOriginal(h.id, signal, ref);
	expect(original?.path).toEndWith(".bin");
	await h.jobs.close();
});

test("the fixture validates the request and separates playback from intact but unverified originals", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(
		f,
		clip.subarray(0, -1),
		await jpeg({ orientation: 6 }),
	);
	await save(1);
	await save(2);
	const gallery = offlineGallery(f, h);
	const [video] = await originalStorage(f.db).list(h.id);
	const read = (req: Request) => pairMedia({ origin, gallery }, h.id, 1, video.revision, req);
	await expect(read(request({ method: "POST" }))).rejects.toMatchObject({ status: 405 });
	await expect(read(new Request("http://elsewhere.test/"))).rejects.toMatchObject({ status: 403 });
	await expect(
		read(request({ headers: { origin: "http://elsewhere.test" } })),
	).rejects.toMatchObject({ status: 403 });
	await expect(read(request())).rejects.toMatchObject({ status: 404 });
	await finish(1);
	await finish(2);
	const [damaged, refused] = await originalStorage(f.db).list(h.id);
	expect(await gallery.pairDetail?.(h.id, new AbortController().signal)).toEqual({
		jobs: [
			{
				position: 1,
				status: "damaged",
				reason: "container",
				revision: damaged.revision,
				size: damaged.size,
			},
			{
				position: 2,
				status: "unsupported",
				reason: "profile",
				revision: refused.revision,
				size: refused.size,
			},
		],
		gallery: null,
	});
	for (const row of [damaged, refused]) {
		await expect(
			pairMedia({ origin, gallery }, h.id, row.position, row.revision, request()),
		).rejects.toMatchObject({ status: 404 });
		const original = await gallery.downloadCapture(h.id, row, new AbortController().signal);
		expect((await original?.arrayBuffer())?.byteLength).toBe(row.size);
	}
	await h.jobs.close();
});

test("HEAD uses no image permit or payload and never repairs a restored frame. A stale GET fails before a fresh one succeeds", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const read = (options?: RequestInit) =>
		pairMedia({ origin, gallery }, h.id, 2, row.revision, request(options));
	const pause = new AbortController();
	const bodies = await Promise.all([
		read({ signal: pause.signal }),
		read({ signal: pause.signal }),
	]);
	const head = () => read({ method: "HEAD" });
	{
		const open = fs.open;
		let reads = 0;
		let swap = false;
		using _probe = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			const file = await open(path, ...args);
			if (path === row.path && swap) {
				swap = false;
				await fs.rm(row.path);
				await fs.writeFile(row.path, frame);
			}
			if (path === row.path)
				spyOn(file, "read").mockImplementation(async () => {
					reads++;
					throw Error("unexpected payload read");
				});
			return file;
		});
		expect((await head()).status).toBe(200);
		swap = true;
		await expect(head()).rejects.toMatchObject({ status: 404 });
		expect((await originalStorage(f.db).list(h.id))[0].file_identity).toBe(row.file_identity);
		expect(reads).toBe(0);
	}
	pause.abort();
	for (const body of bodies) await expect(body.arrayBuffer()).rejects.toThrow();
	await expect(read()).rejects.toMatchObject({ status: 404 });
	expect(Buffer.from(await (await read()).arrayBuffer())).toEqual(frame);
	await h.jobs.close();
});

const padded = Buffer.concat([clip, box("free", Buffer.alloc(131072))]);
test("a paused range allows the frame to publish without invalidating the video", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f, padded);
	await save(1);
	await finish(1);
	const [video] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const res = await pairMedia(
		{ origin, gallery },
		h.id,
		1,
		video.revision,
		request({ headers: { range: "bytes=1-65537" } }),
	);
	expect(res.headers.get("content-range")).toBe(`bytes 1-65537/${padded.length}`);
	expect(res.headers.get("x-siluet-length")).toBe("65537");
	const reader = res.body?.getReader();
	if (!reader) throw Error("No video");
	expect((await reader.read()).value).toEqual(new Uint8Array(padded.subarray(1, 65537)));
	await save(2);
	await finish(2);
	expect((await reader.read()).value).toEqual(new Uint8Array(padded.subarray(65537, 65538)));
	expect((await reader.read()).done).toBe(true);
	await h.jobs.close();
});

test.each([1, 2] as const)(
	"a digest failure at position %i forces reinspection even with matching metadata and loss is final",
	async (position) => {
		await using f = await openDelivery();
		const { h, save, finish } = await captured(f, padded);
		await save(position);
		await finish(position);
		const [row] = await originalStorage(f.db).list(h.id);
		const gallery = offlineGallery(f, h);
		const read = () =>
			pairMedia(
				{ origin, gallery },
				h.id,
				position,
				row.revision,
				new Request(new URL("?download=1", origin)),
			);
		const bytes = position === 1 ? padded : frame;
		const damaged = Buffer.from(bytes);
		damaged[damaged.length - 1] ^= 1;
		await fs.writeFile(row.path, damaged);
		const signature = fileIdentity(await fs.lstat(row.path, { bigint: true }));
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_original SET file_identity=${signature} WHERE revision=${row.revision}`,
			),
		);
		if (position === 1) {
			const reader = (await read()).body?.getReader();
			if (!reader) throw Error("No video");
			expect((await reader.read()).value?.length).toBe(65536);
			expect((await reader.read()).value?.length).toBe(65536);
			await expect(reader.read()).rejects.toThrow();
		} else await expect(read()).rejects.toMatchObject({ status: 404 });
		expect((await originalStorage(f.db).list(h.id))[0].available).toBe(0);
		await fs.writeFile(row.path, bytes);
		await expect(read()).rejects.toMatchObject({ status: 404 });
		expect((await originalStorage(f.db).list(h.id))[0].available).toBe(0);
		await h.jobs.close();
	},
);

test("a live sibling recovery defers recording missing and restored verified files", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(h.id);
	await h.reopen();
	const gallery = offlineGallery(f, h);
	const read = () => pairMedia({ origin, gallery }, h.id, 2, row.revision, request());
	h.controls.beforeReply = async () => {
		h.controls.time += 30_000;
		await fs.rm(row.path);
		await expect(read()).rejects.toMatchObject({ status: 404 });
		await fs.writeFile(row.path, frame);
		await expect(read()).rejects.toMatchObject({ status: 404 });
		expect((await originalStorage(f.db).list(h.id))[0].file_identity).toBe(row.file_identity);
	};
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(2);
	await expect(read()).rejects.toMatchObject({ status: 404 });
	expect(Buffer.from(await (await read()).arrayBuffer())).toEqual(frame);
	await h.jobs.close();
});

test.each(["file", "publication", "disabled", "contract", "removed", "sibling"] as const)(
	"a paused video range authenticates the next chunk after a change to %s",
	async (kind) => {
		await using f = await openDelivery();
		const { h, save, finish } = await captured(f, padded);
		await save(1);
		await finish(1);
		const [video] = await originalStorage(f.db).list(h.id);
		const gallery = offlineGallery(f, h);
		const res = await pairMedia(
			{ origin, gallery },
			h.id,
			1,
			video.revision,
			request({ headers: { range: kind === "sibling" ? "bytes=1-65537" : "bytes=1-131073" } }),
		);
		expect(res.status).toBe(206);
		const reader = res.body?.getReader();
		if (!reader) throw Error("No video");
		expect((await reader.read()).value?.length).toBe(65536);
		if (kind === "file") await fs.rm(video.path);
		else if (kind === "publication")
			await f.db.use((db) =>
				db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=1`),
			);
		else if (kind === "contract")
			await f.db.use((db) => db.run(sql`UPDATE image_job SET contract=NULL`));
		else if (kind === "removed")
			await f.db.use((db) => db.run(sql`UPDATE gallery_original SET available=0 WHERE position=1`));
		else if (kind === "sibling")
			await f.db.use((db) => db.run(sql`DELETE FROM gallery_pair_member WHERE position=2`));
		else h.controls.enabled = false;
		await expect(reader.read()).rejects.toThrow();
		expect((await originalStorage(f.db).list(h.id))[0].available).toBe(
			kind === "file" || kind === "removed" ? 0 : 1,
		);
		await h.jobs.close();
	},
);

test("withdrawal during close prevents HEAD and 416 from reporting the saved size", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	const [video, still] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const open = fs.open;
	using _track = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await open(path, ...args);
		if (path === video.path || path === still.path) {
			const close = file.close.bind(file);
			spyOn(file, "close").mockImplementation(async () => {
				await close();
				h.controls.enabled = false;
			});
		}
		return file;
	});
	for (const [row, options] of [
		[still, { method: "HEAD" }],
		[video, { method: "HEAD" }],
		[video, { headers: { range: "bytes=999999-" } }],
	] as const) {
		h.controls.enabled = true;
		await expect(
			pairMedia({ origin, gallery }, h.id, row.position, row.revision, request(options)),
		).rejects.toMatchObject({ status: 404 });
		expect(h.controls.enabled).toBe(false);
	}
	await h.jobs.close();
});

test("paused requests never prefetch video and release their descriptors on request abort and runtime close", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await finish(1);
	await save(2);
	await finish(2);
	const [video, still] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const seek = (options?: RequestInit) =>
		pairMedia({ origin, gallery }, h.id, 1, video.revision, request(options));
	let reads = 0,
		closes = 0;
	const open = fs.open;
	using _track = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await open(path, ...args);
		if (path === video.path) {
			const close = file.close.bind(file);
			spyOn(file, "close").mockImplementation(() => {
				closes++;
				return close();
			});
			spyOn(file, "read").mockImplementation(async () => {
				reads++;
				throw Error("Unexpected read");
			});
		}
		return file;
	});
	expect((await seek({ headers: { range: "bytes=999999-" } })).status).toBe(416);
	const stop = new AbortController();
	const paused = await seek({ signal: stop.signal });
	const second = await seek();
	const image = await pairMedia({ origin, gallery }, h.id, 2, still.revision, request());
	stop.abort();
	await expect(paused.arrayBuffer()).rejects.toThrow();
	expect(closes).toBe(2);
	runtimeEntry(f.db).closing.abort();
	await expect(second.arrayBuffer()).rejects.toThrow();
	await expect(image.arrayBuffer()).rejects.toThrow();
	expect([reads, closes]).toEqual([0, 3]);
	await h.jobs.close();
});

test("bad references, oversized publications and withdrawn access never open a file. A transient stat fails without a repair", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await finish(1);
	await save(2);
	await finish(2);
	const [video, still] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const seek = (options?: RequestInit) =>
		pairMedia({ origin, gallery }, h.id, 1, video.revision, request(options));
	const open = fs.open;
	let opens = 0;
	using _track = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (path === video.path || path === still.path) opens++;
		return open(path, ...args);
	});
	const signal = new AbortController().signal;
	await expect(
		pairMedia({ origin, gallery: createGallery(f.db) }, h.id, 1, video.revision, request()),
	).rejects.toMatchObject({ status: 404 });
	{
		using _db = spyOn(f.db, "use");
		await expect(seek({ headers: { "x-siluet-revision": "a".repeat(32) } })).rejects.toMatchObject({
			status: 404,
		});
		await expect(seek({ signal: AbortSignal.abort() })).rejects.toMatchObject({ status: 503 });
		for (const [id, p, r] of [
			[[h.id], 1, video.revision],
			[h.id, "1", video.revision],
			[h.id, 1, [video.revision]],
			[h.id, 1, null],
		]) {
			expect(
				await gallery.openPairMedia?.(id as string, p as number, r as string, false, signal),
			).toBeNull();
		}
		h.controls.enabled = false;
		await expect(seek()).rejects.toMatchObject({ status: 404 });
		const entry = runtimeEntry(f.db);
		entry.exporting = { settled: Promise.resolve() };
		try {
			expect(
				await gallery.exportPairMedia?.(h.id, signal, { position: 1, revision: video.revision }),
			).toBeNull();
		} finally {
			entry.exporting = undefined;
		}
		h.controls.enabled = true;
		expect(_db).not.toHaveBeenCalled();
	}
	expect(await gallery.openPairMedia?.(h.id, 2, video.revision, true, signal)).toBeNull();
	const stat = fs.lstat;
	let attempts = 0;
	{
		using _busy = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
			if (path === video.path) {
				attempts++;
				throw Object.assign(Error("busy"), { code: "EBUSY" });
			}
			return stat(path, options);
		}) as typeof fs.lstat);
		await expect(seek({ method: "HEAD" })).rejects.toMatchObject({ status: 503 });
		await expect(seek()).rejects.toMatchObject({ status: 503 });
		expect(attempts).toBe(2);
	}
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_original SET size=67108865 WHERE revision=${video.revision}`),
	);
	await expect(seek()).rejects.toMatchObject({ status: 404 });
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_original SET size=83886081 WHERE revision=${still.revision}`),
	);
	await expect(
		pairMedia({ origin, gallery }, h.id, 2, still.revision, request()),
	).rejects.toMatchObject({ status: 404 });
	expect(opens).toBe(0);
	await h.jobs.close();
});

test("a new ownership conflict withholds a buffered paired frame", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const res = await pairMedia({ origin, gallery }, h.id, 2, row.revision, request());
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(job_id, media_position) VALUES (${h.id},0)`),
	);
	await expect(res.arrayBuffer()).rejects.toThrow("Saved file unavailable.");
	await h.jobs.close();
});
