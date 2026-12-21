import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { createGallery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip, offlineGallery } from "./pair-verification.fixture";

const signal = new AbortController().signal;
const tile = (jobId: string, savedAt: number, ...positions: (1 | 2)[]) => ({
	kind: "video-and-last-frame" as const,
	jobId,
	savedAt,
	positions,
});

test("pair tiles follow the newest surviving publication, even after offline reopen", async () => {
	await using f = await openDelivery();
	const first = await captured(f);
	const { h } = first;
	const gallery = () => offlineGallery(f, h);
	const list = () => gallery().pairTiles?.(signal);
	const start = h.controls.time;
	await first.save(1);
	await first.save(2);
	await first.finish(2);
	const [, frame] = await originalStorage(f.db).list(h.id);
	const frameTile = { ...tile(h.id, start, 2), frameRevision: frame.revision };
	expect(await list()).toEqual([frameTile]);
	h.controls.time += 2;
	await first.finish(1);
	await f.db.use((db) => db.run(sql`DELETE FROM provider_inventory WHERE provider='toapis'`));
	const second = await captured(f);
	const id = second.h.id;
	await second.save(1);
	await second.save(2);
	second.h.controls.time += 1;
	await second.finish(1);
	expect(await list()).toEqual([tile(h.id, start + 2, 1, 2), tile(id, start + 1, 1)]);
	second.h.controls.time += 1;
	await second.finish(2);
	await second.h.jobs.close();
	await providerStore(f.db).remove("toapis");
	h.controls.time = h.controls.expiry;
	await h.reopen();
	const tied = [h.id, id].sort();
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE image_job SET pause_reason='credential-changed' WHERE id=${h.id}`);
		// Put the two tied publications at opposite ends of two batches.
		for (let i = 0; i < 15; i++) {
			const key = `${tied[0]}-${i}`;
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id)
				SELECT ${key},binding,provider,revision,quote,state,model,created_at,task_id FROM image_job WHERE id=${id}`);
			await db.run(sql`INSERT INTO gallery_pair_member(job_id,position,generation,outcome,width,height,saved_at,revision)
				VALUES(${key},2,1,'saved',1,1,${start},${"b".repeat(32)})`);
		}
	});
	expect(await list()).toEqual(tied.map((key) => tile(key, start + 2, 1, 2)));
	expect(await gallery().list()).toEqual([]);
	expect(await gallery().get(h.id)).toBeNull();
	{
		const stat = fs.lstat;
		let calls = 0;
		using _probe = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
			if (++calls === 3) h.controls.enabled = false;
			return stat(path, options);
		}) as typeof fs.lstat);
		expect(await list()).toBeNull();
		expect(calls).toBe(3);
		h.controls.enabled = true;
	}
	const [video] = await originalStorage(f.db).list(h.id);
	await fs.writeFile(`${video.path}.copy`, clip);
	await fs.rename(`${video.path}.copy`, video.path);
	expect(await list()).toEqual([tile(id, start + 2, 1, 2), frameTile]);
	await fs.rm(video.path);
	const db = await f.db.use(async (db) => db);
	{
		using reads = spyOn(db, "all");
		using gets = spyOn(db, "get");
		using stats = spyOn(fs, "lstat");
		using opens = spyOn(fs, "open");
		expect(await list()).toEqual([tile(id, start + 2, 1, 2), frameTile]);
		// One snapshot, then two reads per batch of at most 16 jobs.
		expect(reads.mock.calls.length + gets.mock.calls.length).toBeLessThanOrEqual(1 + 4 * 10);
		// Four original files and one poster hint for the surviving video.
		expect(stats).toHaveBeenCalledTimes(5);
		expect(opens).not.toHaveBeenCalled();
	}
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("pair tiles recheck each publication and both members after unlocked file checks", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	const list = offlineGallery(f, h).pairTiles;
	if (!list) throw Error("missing pair tiles");
	const video = tile(h.id, h.controls.time, 1);
	const stat = fs.lstat;
	const duringStat = async (change: () => Promise<unknown>) => {
		using probe = spyOn(fs, "lstat").mockImplementationOnce((async (path, options) => {
			await change();
			return stat(path, options);
		}) as typeof fs.lstat);
		const result = await list(signal);
		expect(probe).toHaveBeenCalled();
		return result;
	};
	expect(await duringStat(() => finish(2))).toEqual([video]);
	const [, frame] = await originalStorage(f.db).list(h.id);
	{
		using probe = spyOn(fs, "lstat").mockRejectedValueOnce(
			Object.assign(Error("busy"), { code: "EBUSY" }),
		);
		expect(await list(signal)).toEqual([
			{ ...tile(h.id, h.controls.time, 2), frameRevision: frame.revision },
		]);
		expect(probe).toHaveBeenCalledTimes(2);
	}
	expect(await list(signal)).toEqual([tile(h.id, h.controls.time, 1, 2)]);
	expect(
		await duringStat(() =>
			f.db.use((db) =>
				db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=2`),
			),
		),
	).toEqual([video]);
	for (const change of [
		sql`UPDATE gallery_original SET size=68157440 WHERE position=1`,
		sql`UPDATE image_job SET save_tries=1 WHERE id=${h.id}`,
		...["deleting", "unavailable"].map(
			(state) =>
				sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES(${h.id},${state},'image/jpeg',1,1,1,'x',1)`,
		),
	]) {
		expect(await duringStat(() => f.db.use((db) => db.run(change)))).toEqual([]);
		using probe = spyOn(fs, "lstat");
		expect(await list(signal)).toEqual([]);
		expect(probe).not.toHaveBeenCalled();
		await f.db.use(async (db) => {
			await db.run(sql`UPDATE gallery_original SET size=${clip.length} WHERE position=1`);
			await db.run(sql`UPDATE image_job SET save_tries=0 WHERE id=${h.id}`);
			await db.run(sql`DELETE FROM gallery_image WHERE job_id=${h.id}`);
		});
	}
	await h.jobs.close();
});

test("pair discovery stops on withdrawal, cancellation and close without partial results", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	expect(createGallery(f.db).pairTiles).toBeUndefined();
	const list = offlineGallery(f, h).pairTiles;
	if (!list) throw Error("missing pair tiles");
	{
		using reads = spyOn(f.db, "use");
		expect(await list({} as AbortSignal)).toBeNull();
		h.controls.enabled = false;
		expect(await list(signal)).toBeNull();
		await expect(list(AbortSignal.abort())).rejects.toThrow();
		expect(reads).not.toHaveBeenCalled();
		h.controls.enabled = true;
	}
	for (const action of ["withdraw", "abort", "close"]) {
		const request = new AbortController();
		using probe = spyOn(fs, "lstat").mockImplementation(async () => {
			if (action === "withdraw") h.controls.enabled = false;
			if (action === "abort") request.abort();
			if (action === "close") runtimeEntry(f.db).closing.abort();
			throw Error("interrupted");
		});
		const read = list(request.signal);
		if (action === "withdraw") expect(await read).toBeNull();
		else await expect(read).rejects.toThrow();
		expect(probe).toHaveBeenCalledTimes(1);
		h.controls.enabled = true;
	}
	await h.jobs.close();
});
