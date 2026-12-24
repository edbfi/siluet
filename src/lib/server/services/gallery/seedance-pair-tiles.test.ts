import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { models } from "../queue/seedance-pair.fixture";
import { createGallery, seedanceDelivery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, offlineGallery } from "./pair-verification.fixture";
import { access, pendingReplacement, setup } from "./seedance-pair-verification.fixture";

const signal = new AbortController().signal;

test.each(models)(
	"%s tiles list only surviving verified publications after disconnect",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f, model);
		const jobId = h.row.id;
		await save(1);
		await save(2);
		await finish(2);
		const [video, frame] = await originalStorage(f.db).list(jobId);
		const base = { jobId, kind: "video-and-last-frame" as const };
		const still = {
			...base,
			positions: [2 as const],
			savedAt: h.controls.time,
			frameRevision: frame.revision,
		};
		const gallery = seedanceDelivery(f.db, access(h));
		expect(await gallery.pairTiles(signal)).toEqual([still]);
		h.controls.time += 10;
		await finish(1);
		h.tracker.clear();
		await providerStore(f.db).remove("toapis");
		await f.reopenInstallation();
		const list = () => seedanceDelivery(f.db, access(h)).pairTiles(signal);
		expect(await createGallery(f.db, { offlinePair: access(h) }).pairTiles?.(signal)).toEqual([]);
		{
			using stats = spyOn(fs, "lstat");
			using opens = spyOn(fs, "open");
			expect(await list()).toEqual([{ ...base, positions: [1, 2], savedAt: h.controls.time }]);
			expect(stats).toHaveBeenCalledTimes(2);
			expect(opens).not.toHaveBeenCalled();
		}
		await fs.unlink(video.path);
		expect(await list()).toEqual([still]);
		await f.db.use((db) =>
			db.run(sql`UPDATE gallery_pair_member SET duration_ms=16001 WHERE position=1`),
		);
		using stats = spyOn(fs, "lstat");
		expect(await list()).toEqual([]);
		expect(stats).not.toHaveBeenCalled();
	},
);

test("Seedance tiles recheck the sibling and replacement record after file inspection", async () => {
	await using f = await openDelivery();
	const { h, slot, prior } = await pendingReplacement(f);
	const { id: jobId } = h.row;
	const list = () => seedanceDelivery(f.db, access(h)).pairTiles(signal);
	const base = {
		kind: "video-and-last-frame" as const,
		jobId,
		positions: [1 as const],
		savedAt: h.controls.time,
	};
	expect(await list()).toEqual([base]);
	const stat = fs.lstat;
	const duringStat = async (change: () => Promise<unknown>) => {
		using probe = spyOn(fs, "lstat").mockImplementationOnce((async (path, options) => {
			await change();
			return stat(path, options);
		}) as typeof fs.lstat);
		const result = await list();
		expect(probe).toHaveBeenCalledTimes(1);
		return result;
	};
	expect(
		await duringStat(async () => {
			h.controls.enabled = false;
		}),
	).toBeNull();
	h.controls.enabled = true;
	expect(
		await duringStat(() =>
			f.db.use((db) =>
				db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=1`),
			),
		),
	).toEqual([]);
	expect(await list()).toEqual([{ ...base, savedAt: base.savedAt + 1 }]);
	expect(
		await duringStat(() =>
			f.db.use((db) =>
				db.run(
					sql`UPDATE gallery_pair_member SET details=json_set(details,'$.extra',1) WHERE position=${slot.position}`,
				),
			),
		),
	).toEqual([]);
	expect(await list()).toEqual([]);
	expect(await Bun.file(prior.path).exists()).toBeTrue();
});

test("Seedance tiles exclude a verified HappyWan pair", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	try {
		await save(1);
		await finish(1);
		expect(await offlineGallery(f, h).pairTiles?.(signal)).toMatchObject([
			{ jobId: h.id, positions: [1] },
		]);
		const gallery = seedanceDelivery(f.db, {
			enabled: () => true,
			now: () => h.controls.time,
			reading: () => false,
		});
		using stat = spyOn(fs, "lstat");
		expect(await gallery.pairTiles(signal)).toEqual([]);
		expect(stat).not.toHaveBeenCalled();
	} finally {
		await h.jobs.close();
	}
});
