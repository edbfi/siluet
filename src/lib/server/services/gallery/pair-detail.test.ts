import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { runtimeEntry } from "../../db/runtime-installation";
import { setup } from "../jobs/pair-handoff.fixture";
import { createGallery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip } from "./pair-verification.fixture";

function offlineGallery(
	f: Awaited<ReturnType<typeof openDelivery>>,
	h: Awaited<ReturnType<typeof setup>>,
) {
	return createGallery(f.db, {
		offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
	});
}

test("pair detail orders both positions while only video has a preview", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	const gallery = offlineGallery(f, h);
	const detail = () => gallery.pairDetail?.(h.id, new AbortController().signal);
	await save(1);
	const [video] = await originalStorage(f.db).list(h.id);
	const ref = { position: 1, revision: video.revision, size: clip.length } as const;
	const busy = { position: 2, status: "active" } as const;
	expect(await detail()).toEqual({
		jobs: [{ ...ref, status: "verifying" }, busy],
		gallery: null,
	});
	await finish(1);
	const ready = { ...ref, status: "verified" } as const;
	expect(await detail()).toEqual({
		jobs: [ready, busy],
		gallery: {
			members: [
				{
					...ready,
					mime: "video/mp4",
					width: 2206,
					height: 946,
					durationMs: 46000,
					savedAt: h.controls.time,
				},
				busy,
			],
		},
	});
	await h.jobs.close();
});

test("held results report only known reasons, without a Gallery entry", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	h.controls.item.format = "mov";
	delete h.controls.item.last_frame_url;
	await h.refresh();
	const gallery = offlineGallery(f, h);
	const detail = () => gallery.pairDetail?.(h.id, new AbortController().signal);
	expect(await detail()).toEqual({
		jobs: [
			{ position: 1, status: "result-unsupported", reason: "container" },
			{ position: 2, status: "missing" },
		],
		gallery: null,
	});
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_pair_member SET outcome='failed',hold='failed',
		details=CASE position WHEN 1 THEN '{"reason":"invalid-link"}' ELSE '{"reason":"private-error"}' END`),
	);
	expect((await detail())?.jobs).toEqual([
		{ position: 1, status: "failed", reason: "invalid-link" },
		{ position: 2, status: "failed" },
	]);
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_pair_member SET cause='retry',generation=2 WHERE position=2`),
	);
	expect(await detail()).toBeNull();
	await h.jobs.close();
});

test("a local change or transient stat error suppresses just that preview and never repairs a file", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	const [video, still] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const detail = () => gallery.pairDetail?.(h.id, new AbortController().signal);
	const snapshot = await detail();
	if (!snapshot?.gallery) throw Error("Missing verified pair");
	for (const [width, comparison] of [
		[2206, "equal"],
		[2205, "mismatch"],
	] as const) {
		await f.db.use((db) =>
			db.run(sql`UPDATE gallery_pair_member SET width=${width},height=946 WHERE position=2`),
		);
		expect((await detail())?.gallery?.comparison).toBe(comparison);
	}
	const wakes = [...h.controls.wakes];
	const stat = fs.lstat;
	{
		using _busy = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
			if (path === still.path) throw Object.assign(Error("busy"), { code: "EBUSY" });
			return stat(path, options);
		}) as typeof fs.lstat);
		const observed = await detail();
		const unknown = { position: 2, status: "unchecked" } as const;
		expect(observed).toEqual({
			jobs: [snapshot.jobs[0], unknown],
			gallery: { members: [snapshot.gallery.members[0], unknown] },
		});
	}
	await fs.writeFile(`${video.path}.copy`, clip);
	await fs.rename(`${video.path}.copy`, video.path);
	{
		using _open = spyOn(fs, "open");
		const observed = await detail();
		expect(_open).not.toHaveBeenCalled();
		const changed = { position: 1, status: "changed" } as const;
		expect(observed?.jobs).toEqual([changed, snapshot.jobs[1]]);
		expect(observed?.gallery?.members[0]).toEqual(changed);
		expect(observed?.gallery?.comparison).toBe("video-unavailable");
	}
	expect(await originalStorage(f.db).list(h.id)).toEqual([video, still]);
	expect(h.controls.wakes).toEqual(wakes);
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("detail rejects withdrawn or aborted reads and contradictory publications before further I/O", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	const signal = new AbortController().signal;
	expect(createGallery(f.db).pairDetail).toBeUndefined();
	const gallery = offlineGallery(f, h);
	if (!gallery.pairDetail) throw Error("missing detail");
	const detail = gallery.pairDetail;
	{
		using _db = spyOn(f.db, "use");
		expect(await detail([h.id] as unknown as string, signal)).toBeNull();
		expect(await detail(crypto.randomUUID(), signal)).toBeNull();
		expect(await detail(h.id, {} as AbortSignal)).toBeNull();
		h.controls.enabled = false;
		expect(await detail(h.id, signal)).toBeNull();
		await expect(detail("bad", AbortSignal.abort())).rejects.toThrow();
		expect(_db).not.toHaveBeenCalled();
		h.controls.enabled = true;
	}
	{
		await f.db.use((db) => db.run(sql`UPDATE gallery_original SET size=68157440 WHERE position=1`));
		using _stat = spyOn(fs, "lstat");
		expect(await detail(h.id, signal)).toBeNull();
		expect(_stat).not.toHaveBeenCalled();
		await f.db.use((db) =>
			db.run(sql`UPDATE gallery_original SET size=${clip.length} WHERE position=1`),
		);
	}
	const stat = fs.lstat;
	for (const action of ["withdraw", "abort", "close"]) {
		const stop = new AbortController();
		using probe = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
			if (action === "withdraw") h.controls.enabled = false;
			if (action === "abort") stop.abort();
			if (action === "close") runtimeEntry(f.db).closing.abort();
			if (action !== "withdraw") throw Error("interrupted");
			return stat(path, options);
		}) as typeof fs.lstat);
		const read = detail(h.id, stop.signal);
		if (action === "withdraw") expect(await read).toBeNull();
		else await expect(read).rejects.toThrow();
		expect(probe).toHaveBeenCalledTimes(1);
		h.controls.enabled = true;
	}
	await h.jobs.close();
});
