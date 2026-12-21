import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { originalStorage } from "../services/gallery/original-storage";
import { captured, clip } from "../services/gallery/pair-verification.fixture";
import { insert } from "../services/gallery/seedream-save.fixture";
import { galleryStorage } from "../services/gallery/storage";
import { createHistoryReader } from "../services/jobs/history-reader";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { capture } from "../services/queue/contracts/original-delivery";
import { sharedClosed } from "../services/queue/contracts/shared-video-binding";
import { completedPair } from "../services/queue/happywan-pair.fixture";
import { pendingOriginalRemovals, removeOriginals } from "./gallery-original";
import { galleryStagingStore, stagingWriters } from "./gallery-staging";
import { deliveryIdentity } from "./job-delivery";
import { historyState, overviewPage } from "./job-overview";
import { stagePairIntent } from "./pair-intent.fixture";
import { reopenedPairs } from "./pair-recovery";
import { pairRemoval } from "./pair-removal";
import {
	completedRemoval,
	completedRemovalSnapshot,
	narrowCompletedRemoval,
	pendingRemoval,
	removalReservations,
} from "./pair-removal-receipt";
import { reviewSignerIn } from "./review-signature";
import { runtimeEntry } from "./runtime-installation";
import { originalWorkEnabled } from "./set-retry";

test("disabled startup preserves indexed files on a bare pair hold and ambiguous receipts after ownership damage", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await save(2);
	await finish(2);
	await finish(1);
	const id = h.id,
		rows = await originalStorage(f.db).list(id);
	const other = await insert(f, true);
	await h.jobs.close();
	await f.db.use((db) => db.run(sql`UPDATE image_job SET save_hold='removed' WHERE id=${id}`));
	// A stale ordinary tombstone must not unlink a live pair revision on retry or restart.
	await f.db.use((db) =>
		db.run(
			sql`INSERT INTO gallery_original_removal(job_id,revision) VALUES (${other},${rows[0].revision})`,
		),
	);
	await originalStorage(f.db).retryRetired(other);
	await f.restart();
	expect(await originalStorage(f.db).list(id)).toHaveLength(2);
	expect(await Bun.file(rows[0].path).exists()).toBeTrue();
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_original_removal WHERE job_id=${other}`));
	const receipt = String.raw`{"pairRemov\u0061l":{"files":${JSON.stringify(rows.map((r) => r.revision))}},"pairRemov\u0061l":null}`;
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await removeOriginals(tx, id);
			await tx.run(sql`DELETE FROM gallery_pair_member WHERE job_id=${id}`);
			await tx.run(
				sql`UPDATE image_job SET binding='lost',contract=NULL,save_outcome=${receipt} WHERE id=${id}`,
			);
			await tx.run(
				sql`UPDATE gallery_original_removal SET job_id=${other} WHERE revision=${rows[1].revision}`,
			);
			expect(await pendingOriginalRemovals(tx, [id])).toEqual([]);
			expect(
				await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id} AND ${originalWorkEnabled}`),
			).toBeUndefined();
		}),
	);
	expect(sharedClosed({ id: other, contract: null, save_outcome: receipt })).toBeTrue();
	await f.restart();
	expect(await Promise.all(rows.map((r) => Bun.file(r.path).exists()))).toEqual([true, true]);
});

test("losing a receipt and tombstone cannot turn a disputed original into an orphan", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	const [file] = await originalStorage(f.db).list(h.id);
	await h.jobs.close();
	expect(
		await pairRemoval(f.db, () => true).fence(h.id, 1, file.revision, "remove-both", () => {}),
	).toBeTruthy();
	await f.db.use((db) =>
		db.run(sql`DELETE FROM gallery_original_removal WHERE revision=${file.revision}`),
	);
	for (const raw of [null, '{"pairRemoved":1,"seal":"invalid"}']) {
		await f.db.use((db) => db.run(sql`UPDATE image_job SET save_outcome=${raw} WHERE id=${h.id}`));
		await f.restart();
		expect(await Bun.file(file.path).exists()).toBeTrue();
	}
});

test("a skipped sweep retains interrupted ordinary and paired charges until a synced restart", async () => {
	await using f = await openDelivery();
	const { h } = await captured(f);
	const id = await insert(f);
	const damaged = await insert(f, true);
	const attempt = crypto.randomUUID();
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_staging SET attempt=${attempt},bytes=${capture.bytes} WHERE job_id=${id}`,
		);
		// A set can publish its first position before the next transfer stops.
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
            VALUES (${id},1,${"a".repeat(32)},${attempt},'image',5,'1/2/3',${"b".repeat(64)},'verified',1,0)`);
		await db.run(
			sql`UPDATE image_job SET save_hold='removed',save_outcome='{"pairRemoval":null}' WHERE id=${damaged}`,
		);
	});
	const partial = join(f.db.directory, `capture-${crypto.randomUUID()}.part`);
	await fs.writeFile(partial, "pending");
	expect(await h.reopen()).toBe(0);
	const [charge] = await galleryStagingStore(f.db).charged();
	expect(await galleryStorage(f.db).reconcileImageStaging(charge, [], 0)).toBeFalse();
	expect(await Bun.file(partial).exists()).toBeTrue();
	const storage = galleryStorage(f.db);
	await expect(storage.remove(id, undefined, "remove")).rejects.toThrow(
		"Original removal still pending",
	);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id=${damaged}`));
	expect(await storage.remove(id, undefined, "retry")).toBeTrue();
	await h.jobs.close();
	await f.restart();
	expect(await galleryStorage(f.db).reconcileImageStaging(charge, [], 0)).toBeFalse();
	expect(await h.reopen()).toBe(2);
	expect(await Bun.file(partial).exists()).toBeFalse();
	expect(await galleryStorage(f.db).reconcileImageStaging(charge, [], 0)).toBeTrue();
	await h.jobs.close();
});

test("the joint fence validates both positions, retains exact writer charges and rolls back ignored writes", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await finish(2);
	const id = h.id;
	const [frame] = await originalStorage(f.db).list(id);
	const [writer] = await f.db.use(stagingWriters);
	const other = await insert(f, true);
	const removal = pairRemoval(f.db, () => true);
	const fence = (revision = frame.revision) =>
		removal.fence(id, 2, revision, "remove-both", () => {});
	expect(await fence("f".repeat(32))).toBeFalsy();
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET save_attempt=${writer.attempt} WHERE id=${other}`),
	);
	expect(await fence()).toBeFalsy();
	expect(await originalStorage(f.db).list(id)).toHaveLength(1);
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE image_job SET save_attempt=NULL WHERE id=${other}`);
		await db.run(
			sql`CREATE TRIGGER skip BEFORE UPDATE ON gallery_pair_member BEGIN SELECT RAISE(IGNORE);END`,
		);
	});
	await expect(fence()).rejects.toThrow();
	expect(await originalStorage(f.db).list(id)).toHaveLength(1);
	await f.db.use((db) => db.run(sql`DROP TRIGGER skip`));
	let enabled = true;
	await expect(
		pairRemoval(f.db, () => enabled).fence(id, 2, frame.revision, "remove-both", () => {
			enabled = false;
		}),
	).rejects.toThrow();
	expect(await originalStorage(f.db).list(id)).toHaveLength(1);
	expect(await fence()).toBeTruthy();
	expect(await removal.fence(id, 2, frame.revision, "retry", () => {})).toBeTruthy();
	expect(await removal.fence(id, 1, frame.revision, "retry", () => {})).toBeFalsy();
	expect(await originalStorage(f.db).list(id)).toHaveLength(0);
	expect(await f.db.use(stagingWriters)).toEqual([
		{ attempt: writer.attempt, bytes: capture.bytes },
	]);
	expect(await f.db.use((db) => pendingOriginalRemovals(db, [id]))).toEqual([]);
	expect((await reopenedPairs(f.db)).some((row) => row.job_id === id)).toBeFalse();
	const attention = await f.db.use(async (db) =>
		overviewPage(db, { filter: "attention" }, await historyState(db, () => true, h.controls.time)),
	);
	expect(attention.items.some((item) => item.id === id)).toBeFalse();
	expect(
		await removal.finish(
			id,
			() => false,
			async () => {
				throw Error("unexpected unlink");
			},
		),
	).toBe("waiting");
	expect(await Bun.file(frame.path).exists()).toBeTrue();
	await h.jobs.close();
	await f.restart();
	expect(await Bun.file(frame.path).exists()).toBeTrue();
	expect(await f.db.use(stagingWriters)).toEqual([writer]);

	await f.db.use((db) => db.run(sql`DELETE FROM gallery_original_removal WHERE job_id=${id}`));
	await f.restart();
	expect(await Bun.file(frame.path).exists()).toBeTrue();
	expect(
		await pairRemoval(f.db, () => true).finish(
			id,
			() => true,
			async () => {
				throw Error("unexpected unlink");
			},
		),
	).toBe("quarantined");
});

test("only a complete enabled sweep acknowledges an interrupted transfer through a later cleanup failure", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	const [clip] = await originalStorage(f.db).list(h.id);
	const fence = pairRemoval(f.db, () => true);
	const earlier = h.controls.time - 1;
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: earlier })} WHERE job_id=${h.id} AND position=1`,
		),
	);
	const receipt = await fence.fence(h.id, 1, clip.revision, "remove-both", () => {});
	expect(receipt?.members).toMatchObject([
		{ position: 2, details: JSON.stringify({ retryUntil: h.controls.expiry }) },
		{ position: 1, details: JSON.stringify({ retryUntil: earlier }) },
	]);
	const partial = join(f.db.directory, `capture-${crypto.randomUUID()}.part`);
	const orphan = join(f.db.directory, `original-${"a".repeat(32)}`);
	await fs.writeFile(partial, "unfinished");
	await h.jobs.close();
	await f.restart();
	expect(await Bun.file(partial).exists()).toBeTrue();
	await fs.writeFile(orphan, "linked");
	const storage = originalStorage(f.db);
	const stopped = runtimeEntry(f.db).pairStops;
	expect(stopped.size).toBe(0);
	await fs.rm(partial);
	await fs.symlink(clip.path, partial);
	await expect(storage.recover(() => true)).rejects.toThrow("reserved partial");
	expect((await fs.lstat(partial)).isSymbolicLink()).toBeTrue();
	expect(stopped.size).toBe(0);
	await fs.unlink(partial);
	await fs.writeFile(partial, "unfinished");
	{
		using _sync = spyOn(fs, "open").mockRejectedValueOnce(Error("busy"));
		await expect(storage.recover(() => true)).rejects.toThrow("busy");
	}
	expect(await Bun.file(orphan).exists()).toBeFalse();
	expect(await Bun.file(partial).exists()).toBeFalse();
	expect(stopped.size).toBe(0);
	{
		using _unlink = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
		await storage.recover(() => true);
	}
	expect(stopped.get(h.id)?.size).toBe(1);
	expect(await f.db.use(stagingWriters)).toHaveLength(1);
	const cleanup = storage.jointRemoval(() => true);
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER ignore_proof BEFORE UPDATE OF save_outcome ON image_job
		BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(cleanup.finish(h.id)).rejects.toThrow();
	expect(await f.db.use(stagingWriters)).toHaveLength(1);
	await f.db.use((db) => db.run(sql`DROP TRIGGER ignore_proof`));
	expect(await cleanup.finish(h.id)).toBe("complete");
	expect(stopped.size).toBe(0);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	expect(await cleanup.pending()).toBeEmpty();
	await fs.writeFile(orphan, "unreserved");
	await f.restart();
	expect(await Bun.file(orphan).exists()).toBeFalse();
	expect(await f.db.use((db) => completedRemoval(db, h.id))).toBeTruthy();
});

test("joint cleanup binds the stored expiry even when the effective deadline is zero", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	await save(2);
	await h.jobs.close();
	const { id } = h;
	const storage = originalStorage(f.db);
	const [clip] = await storage.list(id);
	const removal = pairRemoval(f.db, () => true);
	const cleanup = storage.jointRemoval(() => true);
	// These distinct SQLite integers have the same JavaScript number.
	const original = sql`UPDATE image_job SET expires_at=9223372036854775807 WHERE id=${id}`;
	const changed = sql`UPDATE image_job SET expires_at=9223372036854775806 WHERE id=${id}`;
	await f.db.use((db) => db.run(original));
	const pending = await removal.fence(id, 1, clip.revision, "remove-both", () => {});
	const enabled = () => true;
	const history = createHistoryReader(
		f.db,
		async () => enabled,
		() => now,
		enabled,
	);
	const labels = async (target = id) => {
		const detail = await history.detail(target);
		const group = (await history.overview()).items.find(
			(item) => item.type !== "dispatch" && item.anchor.id === target,
		);
		if (!detail || !group || group.type === "dispatch") throw Error("Missing paired history");
		return [detail.job.library, group.anchor.library];
	};
	expect(await labels()).toEqual(["removed", "removed"]);
	expect(pending?.members).toMatchObject(
		[2, 1].map((position) => ({ position, details: '{"retryUntil":0}' })),
	);
	await f.db.use((db) => db.run(changed));
	expect(await labels()).not.toContain("removed");
	expect(await cleanup.finish(id)).toBe("quarantined");
	expect(await Bun.file(clip.path).exists()).toBeTrue();
	await f.db.use(async (db) => {
		await db.run(original);
		await db.run(sql`CREATE TRIGGER alter_member AFTER DELETE ON gallery_original_removal
			BEGIN UPDATE gallery_pair_member SET tries=1 WHERE job_id=OLD.job_id AND position=2; END`);
	});
	await expect(cleanup.finish(id)).rejects.toThrow();
	expect(await f.db.use((db) => pendingRemoval(db, id))).toEqual(pending);
	await f.db.use((db) => db.run(sql`DROP TRIGGER alter_member`));
	expect(await cleanup.finish(id)).toBe("complete");
	expect(await labels()).toEqual(["removed", "removed"]);
	const other = await completedPair(f.db);
	expect(await labels()).toEqual(["removed", "removed"]);
	expect(await labels(other.id)).not.toContain("removed");
	await f.db.use(async (db) => {
		const proof = await completedRemoval(db, id);
		if (!proof) throw Error("missing completion");
		await db.run(
			sql`UPDATE image_job SET save_hold='removed',save_outcome=${proof},expires_at=9223372036854775807 WHERE id=${other.id}`,
		);
		await db.run(sql`INSERT INTO gallery_pair_member(job_id,position,generation,outcome,details)
			SELECT ${other.id},position,generation,outcome,details FROM gallery_pair_member WHERE job_id=${id}`);
		expect(await completedRemoval(db, other.id)).toBeUndefined();
		await db.run(changed);
		expect(await completedRemoval(db, id)).toBeUndefined();
		await db.run(original);
		expect(await completedRemoval(db, id)).toBe(proof);
		await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},2)`);
		expect(await completedRemoval(db, id)).toBeUndefined();
		await db.run(sql`DELETE FROM gallery_staging WHERE job_id=${id}`);
		await db.run(
			sql`INSERT INTO gallery_original_removal(job_id,revision) VALUES (${id},${clip.revision})`,
		);
		expect(await completedRemoval(db, id)).toBeUndefined();
		await db.run(sql`DELETE FROM gallery_original_removal WHERE job_id=${id}`);
		await db.run(sql`UPDATE gallery_pair_member SET tries=1 WHERE job_id=${id} AND position=2`);
		expect(await completedRemoval(db, id)).toBeUndefined();
		await db.run(sql`UPDATE gallery_pair_member SET tries=0 WHERE job_id=${id} AND position=2`);
		expect(await completedRemoval(db, id)).toBe(proof);
		await db.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id=${id}`);
		expect(await completedRemoval(db, id)).toBeUndefined();
		expect(await pendingRemoval(db, id)).toBeUndefined();
	});
});

test("joint cleanup refuses links and directories, then removes changed regular files after a billing refresh", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	await save(2);
	const storage = originalStorage(f.db);
	const [clip, frame] = await storage.list(h.id);
	const removal = pairRemoval(f.db, () => true);
	const pending = await removal.fence(h.id, 1, clip.revision, "remove-both", () => {});
	expect(pending).toBeTruthy();
	h.controls.settled = true;
	h.controls.expiry -= 60000;
	await h.refresh();
	expect(
		await f.db.use((db) =>
			db.get(
				sql`SELECT json_extract(billing,'$.status') AS status FROM image_job WHERE id=${h.id}`,
			),
		),
	).toEqual({ status: "settled" });
	expect(await f.db.use((db) => pendingRemoval(db, h.id))).toEqual(pending);
	const cleanup = storage.jointRemoval(() => true);
	await f.db.use(async (db) => {
		const receipt = await db.get<{ save_outcome: string }>(
			sql`SELECT save_outcome FROM image_job WHERE id=${h.id}`,
		);
		if (!receipt) throw Error("missing receipt");
		const tampered = JSON.parse(receipt.save_outcome);
		tampered.pairRemoval.files[0].available = 0;
		await db.run(
			sql`UPDATE image_job SET save_outcome=${JSON.stringify(tampered)} WHERE id=${h.id}`,
		);
		expect(await pendingRemoval(db, h.id)).toBeUndefined();
		await db.run(sql`UPDATE image_job SET save_outcome=${receipt.save_outcome} WHERE id=${h.id}`);
	});
	await fs.unlink(frame.path);
	await fs.symlink(clip.path, frame.path);
	await expect(cleanup.finish(h.id)).rejects.toThrow("reserved original");
	expect((await fs.lstat(frame.path)).isSymbolicLink()).toBeTrue();
	expect(await Bun.file(clip.path).exists()).toBeTrue();
	await fs.unlink(frame.path);
	await fs.mkdir(frame.path);
	await expect(cleanup.finish(h.id)).rejects.toThrow("reserved original");
	expect(await f.db.use((db) => pendingRemoval(db, h.id))).toEqual(pending);
	await fs.rmdir(frame.path);
	await fs.writeFile(frame.path, "changed");
	expect(await cleanup.finish(h.id)).toBe("complete");
	expect(await Bun.file(frame.path).exists()).toBeFalse();
	expect(await Bun.file(clip.path).exists()).toBeFalse();
});

test("joint removal binds a retried file and a fileless writer through restart", async () => {
	await using f = await openDelivery();
	const { h, save } = await captured(f);
	await save(1);
	await h.jobs.close();
	const { id } = h;
	const [clip] = await originalStorage(f.db).list(id);
	const earlier = JSON.stringify({ retryUntil: h.controls.expiry - 1 });
	await f.db.use((db) =>
		db.transaction(
			async (tx) => {
				await tx.run(
					sql`UPDATE gallery_pair_member SET details=${earlier} WHERE job_id=${id} AND position=2`,
				);
				await stagePairIntent(tx, id, { 1: 2, 2: 3 });
			},
			{ behavior: "immediate" },
		),
	);
	const intent = await pairRemoval(f.db, () => true).fence(
		id,
		1,
		clip.revision,
		"remove-both",
		() => {},
	);
	expect(intent).toMatchObject({
		members: [
			{ position: 2, generation: 3, cause: "retry", details: earlier },
			{ position: 1, generation: 2, cause: "retry" },
		],
		files: [{ position: 1, generation: 2, revision: clip.revision }],
		charges: [{ position: 2, generation: 3, kind: "transfer" }],
	});
	expect(await f.db.use(removalReservations)).toEqual(new Set([clip.revision]));
	const [writer] = await f.db.use(stagingWriters);
	runtimeEntry(f.db).pairStops.set(id, new Set([`1/2/${writer.attempt}`]));
	expect(
		await originalStorage(f.db)
			.jointRemoval(() => true)
			.finish(id),
	).toBe("waiting");
	await f.restart();
	const change = (generation: number) =>
		f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET generation=${generation} WHERE job_id=${id} AND position=2`,
			),
		);
	await change(4);
	const storage = originalStorage(f.db);
	expect(await storage.jointRemoval(() => true).finish(id)).toBe("quarantined");
	expect(await Bun.file(clip.path).exists()).toBeTrue();
	await change(3);
	await storage.recover(() => true);
	expect(await Bun.file(clip.path).exists()).toBeFalse();
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	await f.restart();
	const proof = () => f.db.use((db) => completedRemoval(db, id));
	expect(await proof()).toMatch(/^\{"pairRemoved":2,"seal":"[a-f0-9]{64}"\}$/);
	await change(4);
	expect(await proof()).toBeUndefined();
});

test.each([1, 2])(
	"removed v%d pairs can only shorten deadlines under the exact cleanup proof",
	async (version) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { id } = h;
		delete h.controls.item.last_frame_url;
		await h.refresh();
		expect(
			await h.jobs.capturePair?.(await h.claim(1), {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(clip),
			}),
		).toBe("saved");
		await h.jobs.close();
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				if (version === 1) await tx.run(sql`UPDATE image_job SET expires_at=NULL WHERE id=${id}`);
				else await stagePairIntent(tx, id, { 1: 2, 2: 1 });
			}),
		);
		const storage = originalStorage(f.db);
		const [video] = await storage.list(id);
		await pairRemoval(f.db, () => true).fence(id, 1, video.revision, "remove-both", () => {});
		const snapshot = () => f.db.use((db) => completedRemovalSnapshot(db, id));
		expect(await snapshot()).toBeUndefined();
		expect(await storage.jointRemoval(() => true).finish(id)).toBe("complete");
		const prior = await snapshot();
		if (!prior) throw Error("missing proof");
		const { raw, end } = prior;
		const until = h.controls.expiry;
		expect(prior.members).toMatchObject([
			{
				position: 2,
				generation: 1,
				cause: "completion",
				hold: "failed",
				outcome: "missing",
				reason: "not-returned",
				retryUntil: end,
			},
			{
				position: 1,
				generation: version,
				cause: version === 1 ? "completion" : "retry",
				outcome: "captured",
				retryUntil: until,
			},
		]);
		const narrow = (
			proof: string,
			limits: { end?: number; frameUntil?: number; videoUntil?: number },
		) =>
			f.db.use((db) =>
				db.transaction((tx) => narrowCompletedRemoval(tx, id, proof, limits), {
					behavior: "immediate",
				}),
			);
		expect(await narrow(raw, { end, frameUntil: end })).toEqual(prior);
		await expect(narrow(raw, { end: end + 1 })).rejects.toThrow();
		await expect(narrow(raw, { frameUntil: end + 1 })).rejects.toThrow();
		await expect(narrow(raw, { videoUntil: until + 1 })).rejects.toThrow();
		await expect(narrow(raw, { videoUntil: -1 })).rejects.toThrow();
		const frame = await narrow(raw, { end, frameUntil: until - 2 });
		expect(frame.job.expires_at).toBe(version === 1 ? null : until);
		expect(frame.raw).not.toBe(raw);
		await expect(narrow(raw, { end: until - 3 })).rejects.toThrow();
		await f.db.use((db) =>
			db.run(
				version === 1
					? sql`CREATE TRIGGER alter_history AFTER UPDATE OF details ON gallery_pair_member
					BEGIN UPDATE gallery_pair_member SET tries=1 WHERE job_id=NEW.job_id AND position=2; END`
					: sql`CREATE TRIGGER alter_history AFTER UPDATE OF save_outcome ON image_job
					BEGIN UPDATE image_job SET updated_at=updated_at+1 WHERE id=NEW.id; END`,
			),
		);
		await expect(narrow(frame.raw, { end: until - 1 })).rejects.toThrow();
		expect(await snapshot()).toEqual(frame);
		await f.db.use((db) => db.run(sql`DROP TRIGGER alter_history`));
		const next = await narrow(frame.raw, { end: until - 1 });
		expect(next.members.map((m) => m.retryUntil)).toEqual([until - 2, until - 1]);
		const both = await narrow(next.raw, { end: until - 3 });
		expect(both.job).toEqual({ ...prior.job, expires_at: until - 3, save_outcome: both.raw });
		expect(both.members).toEqual(
			prior.members.map((m) => ({
				...m,
				retryUntil: until - 3,
				details: JSON.stringify({ retryUntil: until - 3, reason: m.reason }),
			})),
		);
		const sign = await f.db.use(reviewSignerIn);
		const seal = sign(
			`pair-removed-v${version}`,
			deliveryIdentity(prior.job),
			{ type: "integer", value: String(until - 3) },
			"removed",
			both.members.map(({ position, hold, outcome, tries, details, generation, cause }) => ({
				position,
				hold,
				outcome,
				tries,
				details,
				...(version === 2 && { generation, cause }),
			})),
		);
		expect(both.raw).toBe(JSON.stringify({ pairRemoved: version, seal }));
		expect(await f.db.use((db) => completedRemoval(db, id))).toBe(both.raw);
		const closed = await narrow(both.raw, { videoUntil: 0 });
		expect(closed.members.map((m) => m.retryUntil)).toEqual([until - 3, 0]);
		expect(closed.end).toBe(until - 3);
		await expect(narrow(closed.raw, { videoUntil: 1 })).rejects.toThrow();
		await f.db.use((db) => db.run(sql`UPDATE gallery_pair_member SET tries=1 WHERE job_id=${id}`));
		await expect(narrow(closed.raw, { end: 0 })).rejects.toThrow();
	},
);
