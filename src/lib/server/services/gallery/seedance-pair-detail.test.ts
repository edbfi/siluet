import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { png } from "../media-cleanup/original.fixture";
import { models } from "../queue/seedance-pair.fixture";
import { createGallery, seedanceDelivery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, frame } from "./pair-verification.fixture";
import { access, clip, pendingReplacement, setup } from "./seedance-pair-verification.fixture";

const signal = new AbortController().signal;

test.each(models)(
	"%s detail keeps both mismatched previews after disconnect and restart",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f, model);
		const id = h.row.id;
		const first = model === models[0] ? 1 : 2;
		const second = first === 1 ? 2 : 1;
		const gallery = seedanceDelivery(f.db, access(h));
		await save(first);
		expect((await gallery.pairDetail(id, signal))?.gallery).toBeNull();
		await finish(first);
		const partial = (await gallery.pairDetail(id, signal))?.gallery;
		expect(partial?.members[first - 1].status).toBe("verified");
		expect(partial?.members[second - 1]).toEqual({ position: second, status: "active" });
		expect(partial?.comparison).toBe(first === 2 ? "video-unavailable" : undefined);
		await save(second);
		await finish(second);
		h.tracker.clear();
		await providerStore(f.db).remove("toapis");
		await f.reopenInstallation();
		const [video, still] = await originalStorage(f.db).list(id);
		const jobs = [
			{ position: 1, status: "verified", revision: video.revision, size: clip.length },
			{ position: 2, status: "verified", revision: still.revision, size: frame.length },
		] as const;
		const detail = seedanceDelivery(f.db, access(h)).pairDetail;
		expect(
			await createGallery(f.db, { offlinePair: access(h) }).pairDetail?.(id, signal),
		).toBeNull();
		expect(await detail(id, signal)).toEqual({
			jobs,
			gallery: {
				members: [
					{
						...jobs[0],
						mime: "video/mp4",
						width: 96,
						height: 64,
						durationMs: 16000,
						savedAt: h.controls.time,
					},
					{ ...jobs[1], mime: "image/jpeg", width: 16, height: 8, savedAt: h.controls.time },
				],
				comparison: "mismatch",
			},
		});
		await fs.unlink(video.path);
		const changed = await detail(id, signal);
		expect(changed?.jobs[0]).toEqual({ position: 1, status: "changed" });
		expect(changed?.gallery?.comparison).toBe("video-unavailable");
		expect(changed?.gallery?.members[1]).toMatchObject(jobs[1]);
		expect(await originalStorage(f.db).list(id)).toEqual([video, still]);
		h.controls.enabled = false;
		expect(await detail(id, signal)).toBeNull();
	},
);

test("Seedance detail keeps a non-JPEG private and refuses an invalid video before checking files", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	const id = h.row.id;
	await save(1);
	await save(2, png());
	await finish(1);
	await finish(2);
	const [, still] = await originalStorage(f.db).list(id);
	const { pairDetail } = seedanceDelivery(f.db, access(h));
	const ready = await pairDetail(id, signal);
	expect(ready?.jobs[1]).toMatchObject({
		position: 2,
		status: "unsupported",
		reason: "profile",
		revision: still.revision,
	});
	expect(ready?.gallery?.members[1]).toEqual({ position: 2, status: "unsupported" });
	expect(ready?.gallery?.comparison).toBeUndefined();
	using stat = spyOn(fs, "lstat");
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_pair_member SET duration_ms=16001 WHERE position=1`),
	);
	expect(await pairDetail(id, signal)).toBeNull();
	expect(stat).not.toHaveBeenCalled();
});

test("Seedance detail never accepts a HappyWan pair", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	try {
		await save(2);
		await finish(2);
		const gallery = seedanceDelivery(f.db, {
			enabled: () => true,
			reading: () => false,
			now: () => h.controls.time,
		});
		expect(await gallery.pairDetail(h.id, signal)).toBeNull();
	} finally {
		await h.jobs.close();
	}
});

test.each(models)(
	"%s detail preserves a scheduled replacement through rollback until expiry",
	async (model) => {
		await using f = await openDelivery();
		const { h, slot, verify, row, read, prior } = await pendingReplacement(f, undefined, model);
		const { pairDetail } = seedanceDelivery(f.db, access(h));
		const status = async () => (await pairDetail(h.row.id, signal))?.jobs[slot.position - 1];
		expect(await status()).toMatchObject({ revision: prior.revision, replacement: "active" });
		await verify.finish(row, signal);
		const member = await read();
		if (!member.retirement?.classifiedAt || !member.cutoff || !h.row.expires_at)
			throw Error("No timed retirement");
		const cutoff = Math.min(member.cutoff, h.row.expires_at);
		h.controls.time = member.retirement.classifiedAt - 1;
		expect(await status()).toMatchObject({
			revision: prior.revision,
			status: "damaged",
			replacement: "queued",
		});
		h.controls.time = cutoff - 1;
		expect(await status()).toMatchObject({ replacement: "queued" });
		h.controls.time = cutoff;
		const expired = await status();
		expect(expired).toMatchObject({ revision: prior.revision, status: "damaged" });
		expect(expired).not.toHaveProperty("replacement");
		expect(await read()).toEqual(member);
	},
);
