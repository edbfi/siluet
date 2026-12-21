import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { basename, dirname } from "node:path";
import { sql } from "drizzle-orm";
import { box } from "../../../../../tests/fixtures/video/mp4-boxes";
import { resultLinkStore } from "../../db/job-result-links";
import { completedRemoval, pendingRemoval } from "../../db/pair-removal-receipt";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { pairMedia } from "./media-route";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip, offlineGallery } from "./pair-verification.fixture";

const signal = new AbortController().signal;
const origin = new URL("http://studio.test");

test("joint removal revokes reads and unpublished exports across Gallery instances", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(
		f,
		Buffer.concat([clip, box("free", Buffer.alloc(131072))]),
	);
	await save(1);
	await save(2);
	await finish(2);
	await finish(1);
	const id = h.id;
	const offlinePair = h.jobs.pairWorker;
	const gallery = offlineGallery(f, h);
	expect(gallery.removePair).toBeUndefined();
	const discarded: string[] = [];
	const { removePair } = offlineGallery(f, h, async (id) => {
		offlinePair?.discard(id);
		discarded.push(id);
	});
	if (!removePair) throw Error("missing action");
	const [video, frame] = await originalStorage(f.db).list(id);
	const exported = await gallery.exportOriginal(id, signal, frame);
	if (!exported) throw Error("missing export");
	const open = (row: typeof frame, options?: RequestInit) =>
		pairMedia({ gallery, origin }, id, row.position, row.revision, new Request(origin, options));
	const readers = runtimeEntry(f.db).pairReaders;
	for (const options of [{ method: "HEAD" }, { headers: { range: "bytes=999999999-" } }, {}]) {
		const result = await open(video, options);
		await result.body?.cancel();
		expect(readers.size).toBe(0);
	}
	const rollback = await open(frame);
	const action = () => removePair(id, 2, frame.revision, "remove-both", signal);
	expect(await removePair(id, 1, frame.revision, "remove-both", signal)).toBe("refused");
	expect(await removePair(id, 2, frame.revision, "remove-both", AbortSignal.abort())).toBe(
		"refused",
	);
	const stop = [...(readers.get(id) ?? [])][0];
	if (!stop) throw Error("reader not registered");
	const abort = stop.abort.bind(stop);
	{
		using _abort = spyOn(stop, "abort").mockImplementation(() => {
			abort();
			throw Error("rollback");
		});
		expect(await action()).toBe("refused");
	}
	await expect(rollback.arrayBuffer()).rejects.toThrow();
	expect(discarded).toBeEmpty();
	expect(await originalStorage(f.db).list(id)).toHaveLength(2);
	const playback = await open(video);
	const reader = playback.body?.getReader();
	expect((await reader?.read())?.value?.byteLength).toBe(65536);
	const image = await open(frame);
	const attachment = await gallery.downloadCapture(id, video, signal);
	if (!attachment || !reader) throw Error("missing readers");
	const opened = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const openFile = fs.open;
	using _open = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await openFile(path, ...args);
		if (String(path).includes("/exports/.siluet-")) {
			opened.resolve();
			await resume.promise;
		}
		return file;
	});
	const pending = gallery.exportOriginal(id, signal, video);
	try {
		await opened.promise;
		expect(await action()).toBe("complete");
	} finally {
		resume.resolve();
	}
	await expect(pending).rejects.toThrow();
	await expect(reader.read()).rejects.toThrow();
	await expect(image.arrayBuffer()).rejects.toThrow();
	await expect(attachment.arrayBuffer()).rejects.toThrow();
	expect(discarded).toEqual([id]);
	expect(readers.size).toBe(0);
	expect(await fs.readdir(dirname(exported.path))).toEqual([basename(exported.path)]);
	expect(await action()).toBe("refused");
	expect(await removePair(id, 2, frame.revision, "retry", signal)).toBe("refused");
	expect(await gallery.pairTiles?.(signal)).toBeEmpty();
	const outcome = () => f.db.use((db) => completedRemoval(db, id));
	const proof = await outcome();
	expect(proof).toMatch(/^\{"pairRemoved":1,"seal":"[a-f0-9]{64}"\}$/);
	h.controls.expiry -= 30000;
	await h.refresh();
	expect(h.controls.reads).toBe(2);
	expect(await outcome()).toBe(proof);
	expect(await h.saves.stagedPairs(h.controls.time, () => h.controls.time)).toBeEmpty();
	await h.jobs.close();
});

test("a prior status Refresh cannot shorten a removed capture's deadline and all links survive key loss and reopen", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	await save(2);
	const { id, controls } = h;
	const [video, frame] = await originalStorage(f.db).list(id);
	const offlinePair = h.jobs.pairWorker;
	const gallery = offlineGallery(f, h, async (id) => {
		offlinePair?.discard(id);
	});
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	controls.beforeReply = async () => {
		started.resolve();
		await resume.promise;
	};
	const expiry = controls.expiry;
	controls.expiry -= 30000;
	const refresh = h.refresh();
	try {
		await started.promise;
		using _busy = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
		expect(await gallery.removePair?.(id, 1, video.revision, "remove-both", signal)).toBe(
			"pending",
		);
	} finally {
		resume.resolve();
	}
	await refresh;
	expect(
		await f.db.use((db) =>
			db.get(sql`SELECT save_hold,expires_at,read_token FROM image_job WHERE id=${id}`),
		),
	).toEqual({ save_hold: "removed", expires_at: expiry, read_token: null });
	expect(await f.db.use((db) => pendingRemoval(db, id))).toBeTruthy();
	await providerStore(f.db).remove("toapis");
	expect(await gallery.pendingPairRemoval?.(signal)).toBeTrue();
	controls.enabled = false;
	expect(await gallery.pendingPairRemoval?.(signal)).toBeFalse();
	controls.enabled = true;
	await f.db.use((db) => db.run(sql`INSERT INTO gallery_staging(job_id) VALUES (${id})`));
	expect(await gallery.pendingPairRemoval?.(signal)).toBeFalse();
	await f.db.use((db) =>
		db.run(sql`DELETE FROM gallery_staging WHERE job_id=${id} AND media_position=0`),
	);
	expect(await gallery.removeGalleryPair?.(id, 2, frame.revision, "retry", signal)).toBe("refused");
	expect(await gallery.removePair?.(id, 2, frame.revision, "retry", signal)).toBe("complete");
	expect(await gallery.pendingPairRemoval?.(signal)).toBeFalse();
	const proof = await f.db.use((db) => completedRemoval(db, id));
	expect(proof).toBeTruthy();
	expect(await h.reopen()).toBe(0);
	expect(await f.db.use((db) => completedRemoval(db, id))).toBe(proof);
	await h.jobs.recoverPair?.(id);
	expect(controls.reads).toBe(2);
	const links = resultLinkStore(
		f.db,
		() => controls.time,
		() => true,
	);
	for (const position of [1, 2])
		for (const role of ["primary", "alternate"] as const) {
			const link = await f.db.use((db) =>
				db.transaction((tx) => links.disclose(tx, id, { position, role })),
			);
			expect(link?.state).toBe("available");
		}
	expect(await h.saves.stagedPairs(controls.time, () => controls.time)).toBeEmpty();
	await h.jobs.close();
});

test("aborting joint cleanup after one unlink leaves its receipt for a matching retry", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	await save(2);
	const { id } = h;
	const gallery = offlineGallery(f, h, async (id) => h.jobs.pairWorker?.discard(id));
	const [video, frame] = await originalStorage(f.db).list(id);
	const abort = new AbortController();
	const remove = fs.rm;
	const files: string[] = [];
	{
		using _abort = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			await remove(path, options);
			files.push(String(path));
			abort.abort();
		});
		expect(await gallery.removePair?.(id, 1, video.revision, "remove-both", abort.signal)).toBe(
			"pending",
		);
	}
	expect(files).toHaveLength(1);
	expect(await f.db.use((db) => pendingRemoval(db, id))).toBeTruthy();
	expect(await gallery.removePair?.(id, 2, frame.revision, "retry", signal)).toBe("complete");
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("Gallery removal requires the selected publication, even when its sibling qualifies", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	const [video, frame] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h, async (id) => h.jobs.pairWorker?.discard(id));
	const remove = (file: typeof video) =>
		gallery.removeGalleryPair?.(h.id, file.position, file.revision, "remove-both", signal);
	expect(await remove(frame)).toBe("refused");
	await finish(2);
	await fs.rm(video.path);
	expect(await remove(video)).toBe("refused");
	expect(await Bun.file(frame.path).exists()).toBeTrue();
	expect(await remove(frame)).toBe("complete");
	expect(await Bun.file(frame.path).exists()).toBeFalse();
	await h.jobs.close();
});
