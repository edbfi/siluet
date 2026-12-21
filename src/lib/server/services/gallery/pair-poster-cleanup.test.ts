import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { deliveryRevision } from "../../db/delivery-revision";
import { originalName } from "../../db/gallery-original";
import { imageJobStore } from "../../db/image-job-store";
import { settledPairBatch } from "../../db/pair-batch";
import { pairRemoval } from "../../db/pair-removal";
import { pendingRemoval } from "../../db/pair-removal-receipt";
import { capture } from "../queue/contracts/original-delivery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip } from "./pair-verification.fixture";

async function poster(f: DeliveryFixture, revision: string) {
	const path = join(f.db.directory, `pair-poster-${revision}`);
	const part = `${path}.part`;
	await fs.writeFile(path, "poster");
	await fs.writeFile(part, "unfinished");
	return { path, part, exists: () => Promise.all([path, part].map((p) => Bun.file(p).exists())) };
}

async function saved(f: DeliveryFixture) {
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	await finish(2);
	await h.jobs.close();
	const [video, frame] = await originalStorage(f.db).list(h.id);
	return { h, video, frame };
}

test("enabled recovery prunes only orphan posters and uncontested video scratch", async () => {
	await using f = await openDelivery();
	const { h, video } = await saved(f);
	const current = await poster(f, video.revision);
	const orphan = await poster(f, "a".repeat(32));
	const unrelated = await poster(f, "a".repeat(33));
	await f.restart();
	expect(await current.exists()).toEqual([true, true]);
	expect(await orphan.exists()).toEqual([true, true]);
	const store = originalStorage(f.db);
	await f.db.use((db) =>
		db.run(
			sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES(${h.id},'deleting','image/jpeg',1,1,1,'x',1)`,
		),
	);
	await store.recover(() => true);
	expect(await current.exists()).toEqual([true, true]);
	expect(await orphan.exists()).toEqual([false, false]);
	expect(await unrelated.exists()).toEqual([true, true]);
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_image WHERE job_id=${h.id}`));
	await store.recover(() => true);
	expect(await current.exists()).toEqual([true, false]);
	const surviving = await poster(f, video.revision);
	await f.db.use((db) => db.run(sql`DELETE FROM image_job WHERE id=${h.id}`));
	await store.recover(() => true);
	expect(await surviving.exists()).toEqual([true, true]);
	expect(await Bun.file(video.path).exists()).toBeTrue();
	await f.db.use((db) =>
		db.run(sql`DELETE FROM gallery_original WHERE revision=${video.revision}`),
	);
	await store.recover(() => true);
	expect(await surviving.exists()).toEqual([true, true]);
});

test("losing fixture access between orphan unlinks stops the sweep and syncs the deletion", async () => {
	await using f = await openDelivery();
	const orphan = await poster(f, "b".repeat(32));
	let enabled = true;
	const rm = fs.rm;
	using _disable = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		await rm(path, options);
		if (path === orphan.path || path === orphan.part) enabled = false;
	});
	using sync = spyOn(fs, "open");
	await originalStorage(f.db).recover(() => enabled);
	expect((await orphan.exists()).filter(Boolean)).toHaveLength(1);
	expect(sync.mock.calls.filter(([path]) => path === f.db.directory)).toHaveLength(1);
});

test("joint removal keeps the receipt through a poster failure and touches only video derivatives", async () => {
	await using f = await openDelivery();
	const { h, video, frame } = await saved(f);
	const current = await poster(f, video.revision);
	const other = await poster(f, frame.revision);
	const store = originalStorage(f.db);
	const receipt = await pairRemoval(f.db, () => true).fence(
		h.id,
		2,
		frame.revision,
		"remove-both",
		() => {},
	);
	expect(receipt).toBeTruthy();
	const cleanup = store.jointRemoval(() => true);
	{
		const rm = fs.rm;
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (path === current.part) throw Error("busy");
			return rm(path, options);
		});
		await expect(cleanup.finish(h.id)).rejects.toThrow("busy");
	}
	expect(await f.db.use((db) => pendingRemoval(db, h.id))).toEqual(receipt);
	await f.db.use((db) =>
		db.run(sql`DELETE FROM gallery_original_removal WHERE revision=${video.revision}`),
	);
	const retained = await poster(f, video.revision);
	await store.recover(() => true);
	expect(await retained.exists()).toEqual([true, true]);
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${video.revision})`),
	);
	await fs.rm(retained.part);
	await fs.symlink(other.path, retained.part);
	await expect(cleanup.finish(h.id)).rejects.toThrow("reserved original or poster");
	expect((await fs.lstat(retained.part)).isSymbolicLink()).toBeTrue();
	expect(await f.db.use((db) => pendingRemoval(db, h.id))).toEqual(receipt);
	await fs.rm(retained.part);
	expect(await cleanup.finish(h.id)).toBe("complete");
	expect(await retained.exists()).toEqual([false, false]);
	expect(await other.exists()).toEqual([true, true]);
});

// A promoted video can have identical bytes. Only the writing attempt differs.
async function promoted(f: DeliveryFixture) {
	const { h, video } = await saved(f);
	const job = await imageJobStore(f.db).get(h.id);
	if (!job) throw Error("missing job");
	const attempt = crypto.randomUUID();
	const revision = deliveryRevision(job, attempt, 1, video.digest);
	const path = join(f.db.directory, originalName(revision));
	await fs.writeFile(path, clip);
	const retirement = {
		kind: "promoted",
		position: 1,
		generation: 1,
		role: "video",
		rank: 3,
		token: video.writing_attempt,
		revision,
		survivor: video.revision,
		attempt,
		digest: video.digest,
	};
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_pair_member SET tries=1,details=${JSON.stringify({ retryUntil: h.controls.expiry, retirement })} WHERE position=1`,
		);
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(
			sql`INSERT INTO gallery_staging(position,job_id,media_position,attempt,bytes) VALUES(3,${h.id},1,${video.writing_attempt},${capture.bytes})`,
		);
	});
	const old = await poster(f, revision);
	const survivor = await poster(f, video.revision);
	const charges = () => f.db.use((db) => db.all(sql`SELECT attempt,bytes FROM gallery_staging`));
	return { h, video, revision, path, old, survivor, charges };
}

test("a missing retirement tombstone never turns its poster or original into an orphan", async () => {
	await using f = await openDelivery();
	const { h, revision, path, old, survivor, charges } = await promoted(f);
	await f.db.use((db) =>
		db.run(sql`DELETE FROM gallery_original_removal WHERE revision=${revision}`),
	);
	const store = originalStorage(f.db);
	await store.recover(() => true);
	expect(await old.exists()).toEqual([true, true]);
	expect(await survivor.exists()).toEqual([true, true]);
	expect(await Bun.file(path).exists()).toBeTrue();
	expect(await charges()).toHaveLength(1);
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`),
	);
	await store.recover(() => true);
	expect(await old.exists()).toEqual([false, false]);
	expect(await survivor.exists()).toEqual([true, false]);
	expect(await charges()).toBeEmpty();
});

test.each(["invalid", "duplicate"])(
	"cleanup and orphan pruning stop on %s retirement evidence",
	async (kind) => {
		await using f = await openDelivery();
		const { old, survivor, charges } = await promoted(f);
		const orphan = await poster(f, "c".repeat(32));
		await f.db.use((db) =>
			db.run(
				kind === "invalid"
					? sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retirement.revision','bad') WHERE position=1`
					: sql`UPDATE gallery_pair_member SET details='{"retirement":null,' || substr(details,2) WHERE position=1`,
			),
		);
		await originalStorage(f.db).recover(() => true);
		expect(await old.exists()).toEqual([true, true]);
		expect(await survivor.exists()).toEqual([true, true]);
		expect(await orphan.exists()).toEqual([true, true]);
		expect(await charges()).toHaveLength(1);
	},
);

test("retirement retries after poster unlink and directory sync failures with the exact charge", async () => {
	await using f = await openDelivery();
	const { video, old, survivor, charges } = await promoted(f);
	const storage = originalStorage(f.db);
	const [row] = await storage.pendingPairRetirements(() => true);
	const finish = () =>
		storage.retirePair(
			row,
			() => true,
			{
				now: () => 0,
				readable: async () => false,
				available: async () => false,
				bind: () => {
					throw Error("unexpected retry");
				},
			},
			new AbortController().signal,
		);
	const held = [{ attempt: video.writing_attempt, bytes: capture.bytes }];
	{
		const rm = fs.rm;
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (path === old.path) throw Error("busy");
			return rm(path, options);
		});
		await expect(finish()).rejects.toThrow("busy");
	}
	expect(await charges()).toEqual(held);
	{
		using _sync = spyOn(fs, "open").mockRejectedValueOnce(Error("sync"));
		await expect(finish()).rejects.toThrow("sync");
	}
	expect(await old.exists()).toEqual([false, false]);
	expect(await charges()).toEqual(held);
	await finish();
	expect(await survivor.exists()).toEqual([true, true]);
	expect(await charges()).toBeEmpty();
});
test.each(["retirement", "removal"])(
	"a surviving publication blocks %s of its claimed revision",
	async (mode) => {
		await using f = await openDelivery();
		const state = mode === "retirement" ? await promoted(f) : await saved(f);
		const { h, video } = state;
		const revision = "old" in state ? state.revision : video.revision;
		const files = "old" in state ? state.old : await poster(f, revision);
		const path = "old" in state ? state.path : video.path;
		const listed = () =>
			f.db.use(async (db) =>
				(await settledPairBatch(db, [h.id], Number.MAX_SAFE_INTEGER)).has(h.id),
			);
		if (mode === "retirement") expect(await listed()).toBeTrue();
		if (mode === "removal")
			expect(
				await pairRemoval(f.db, () => true).fence(h.id, 1, revision, "remove-both", () => {}),
			).toBeTruthy();
		await f.db.use(async (db) => {
			await db.run(
				sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id) SELECT 'outside',binding,provider,revision,quote,state,model,created_at,'another' FROM image_job WHERE id=${h.id}`,
			);
			await db.run(
				sql`INSERT INTO gallery_pair_member(job_id,position,generation,revision,width,height,saved_at,duration_ms,outcome) VALUES('outside',1,1,${revision},1,1,1,1,'saved')`,
			);
			await db.run(sql`DELETE FROM image_job WHERE id='outside'`);
		});
		const storage = originalStorage(f.db);
		if ("old" in state) {
			expect(await listed()).toBeFalse();
			await storage.recover(() => true);
		} else await storage.jointRemoval(() => true).finish(h.id);
		expect(await files.exists()).toEqual([true, true]);
		expect(await Bun.file(path).exists()).toBeTrue();
		if ("old" in state) expect(await state.charges()).toHaveLength(1);
	},
);
test.each(["missing", "mismatched"])(
	"an unavailable video with a %s private record may still own its poster",
	async (mode) => {
		await using f = await openDelivery();
		const { video } = await saved(f);
		const current = await poster(f, video.revision);
		await f.db.use(async (db) => {
			await db.run(
				sql`UPDATE gallery_pair_member SET outcome='unavailable',revision=NULL,width=NULL,height=NULL,duration_ms=NULL,saved_at=NULL WHERE position=1`,
			);
			await db.run(
				mode === "mismatched"
					? sql`UPDATE gallery_original SET available=0,revision=${"f".repeat(32)} WHERE position=1`
					: sql`DELETE FROM gallery_original WHERE revision=${video.revision}`,
			);
		});
		await originalStorage(f.db).recover(() => true);
		expect(await current.exists()).toEqual([true, true]);
		expect(await Bun.file(video.path).exists()).toBeTrue();
	},
);
