import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { completedPair, pairFiles, pairObservation } from "../services/queue/happywan-pair.fixture";
import { settledPairBatch } from "./pair-batch";
import {
	firstPairWork,
	freshPairCompletion,
	pairExpiry,
	recordPairIntents,
} from "./pair-completion";
import { narrowPairIntent } from "./pair-intent";
import { stagePairIntent } from "./pair-intent.fixture";

const time = now + 15000;
test("a surviving intent blocks rebuilding a lost pair during the first read", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			const active = { ...job, state: "waiting" as const, completion_seen: 0 };
			await tx.run(
				sql`UPDATE image_job SET state='waiting', completion_seen=0, save_outcome='{"pairIntent":1}'`,
			);
			expect(await freshPairCompletion(tx, active)).toBeFalse();
		}),
	);
});

test("one active retry can narrow shared expiry without authorizing two ranked downloads", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	const reply = await pairObservation(pairFiles, time + 60000);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await recordPairIntents(tx, job, reply, time);
			await stagePairIntent(tx, job.id, { 1: 2, 2: 1 });
			expect(await firstPairWork(tx, job.id, time)).toBeUndefined();
			await tx.run(sql`DELETE FROM gallery_staging WHERE media_position=2`);
			await tx.run(
				sql`UPDATE gallery_pair_member SET outcome='missing',hold='failed',due=NULL,details='{"reason":"not-returned"}' WHERE position=2`,
			);
			const work = await firstPairWork(tx, job.id, time);
			expect(work?.members).toMatchObject([
				{ position: 2, generation: 1, cause: "completion" },
				{ position: 1, generation: 2, cause: "retry" },
			]);
			if (!work) throw Error("Missing advanced pair");
			expect(pairExpiry(work.job, reply, false, time, work.members)).toBe(time + 60000);
		}),
	);
});

test("scalar and batch readers reject changes to either generation, seal or deadline", async () => {
	await using f = await openDelivery();
	const a = await completedPair(f.db);
	const b = await completedPair(f.db);
	const reply = await pairObservation({ url: pairFiles.url });
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			for (const job of [a, b]) await recordPairIntents(tx, job, reply, time);
			await stagePairIntent(tx, a.id, { 1: 2, 2: 3 });
			await stagePairIntent(tx, b.id, { 1: 1, 2: 2 });
			const reads = async (valid: boolean) => {
				const batch = await settledPairBatch(tx, [a.id, b.id], time);
				expect([...batch.keys()].sort()).toEqual(valid ? [a.id, b.id].sort() : [b.id]);
				for (const job of [a, b])
					expect(await firstPairWork(tx, job.id, time, "settle")).toEqual(batch.get(job.id));
			};
			await reads(true);
			for (const mutation of [
				sql`UPDATE image_job SET save_outcome=NULL WHERE id=${a.id}`,
				sql`UPDATE image_job SET save_outcome=save_outcome||' ' WHERE id=${a.id}`,
				sql`UPDATE image_job SET expires_at=${time} WHERE id=${a.id}`,
				sql`UPDATE gallery_pair_member SET generation=generation+1 WHERE job_id=${a.id} AND position=2`,
				sql`UPDATE gallery_pair_member SET cause='download-again' WHERE job_id=${a.id} AND position=1`,
				sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retryUntil',${time}) WHERE job_id=${a.id} AND position=2`,
			]) {
				await tx.run(sql`SAVEPOINT mutation`);
				await tx.run(mutation);
				await reads(false);
				await tx.run(sql`ROLLBACK TO mutation`);
				await tx.run(sql`RELEASE mutation`);
			}
		}),
	);
});

test("a narrower seal covers the written limits and refuses stale or extended state", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	const reply = await pairObservation({ url: pairFiles.url });
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await recordPairIntents(tx, job, reply, time);
			await stagePairIntent(tx, job.id, { 1: 2, 2: 1 });
			const prior = await firstPairWork(tx, job.id, time);
			if (!prior) throw Error("Missing advanced pair");
			const shared = time + 90000;
			const clip = time + 60000;
			const update = async (expiresAt: number, cutoff: number) => {
				await tx.run(sql`UPDATE image_job SET expires_at=${expiresAt}`);
				await tx.run(
					sql`UPDATE gallery_pair_member SET details=json_object('retryUntil',${cutoff}) WHERE position=1`,
				);
			};

			await update(shared, shared + 1);
			await expect(
				narrowPairIntent(tx, prior.job, prior.members, {
					expiresAt: shared,
					cutoffs: { 1: shared + 1 },
				}),
			).rejects.toThrow();
			await update(shared, clip);
			const changes = { expiresAt: shared, cutoffs: { 1: clip } };
			const sealed = await narrowPairIntent(tx, prior.job, prior.members, changes);
			const after = await firstPairWork(tx, job.id, time);
			if (!after) throw Error("Missing updated pair");
			expect(after.job.save_outcome).toBe(sealed);
			await expect(narrowPairIntent(tx, prior.job, prior.members, changes)).rejects.toThrow();
			for (const [end, cutoff] of [
				[shared + 1, clip],
				[shared, clip + 1],
				[clip - 2, clip - 1],
			]) {
				await update(end, cutoff);
				await expect(
					narrowPairIntent(tx, after.job, after.members, {
						expiresAt: end,
						cutoffs: { 1: cutoff },
					}),
				).rejects.toThrow();
			}
			await tx.run(sql`UPDATE gallery_pair_member SET details=NULL WHERE position=1`);
			await expect(
				narrowPairIntent(tx, after.job, after.members, {
					cutoffs: { 1: null as unknown as number },
				}),
			).rejects.toThrow();
			await update(shared, clip - 1);
			await expect(
				narrowPairIntent(tx, after.job, after.members, { cutoffs: { 1: clip - 2 } }),
			).rejects.toThrow();
		}),
	);
});

test("only a signed joint Download again can restore two fileless ranks after generation one", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	const reply = await pairObservation();
	const { id } = job;
	const both = { 1: "download-again", 2: "download-again" } as const;
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await recordPairIntents(tx, job, reply, time);
			const reads = async (valid: boolean) => {
				const scalar = await firstPairWork(tx, id, time);
				expect(!!scalar).toBe(valid);
				expect((await settledPairBatch(tx, [id], time)).get(id)).toEqual(scalar);
			};
			await stagePairIntent(tx, id, { 1: 4, 2: 4 }, both);
			await reads(true);
			await tx.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id=${id}`);
			await reads(false);
			await stagePairIntent(tx, id, { 1: 4, 2: 4 });
			await reads(false);
			await stagePairIntent(tx, id, { 1: 4, 2: 4 }, { 1: "download-again" });
			await reads(false);
			await stagePairIntent(tx, id, { 1: 4, 2: 4 }, { 2: "download-again" });
			await reads(false);
			await stagePairIntent(tx, id, { 1: 4, 2: 3 }, both);
			await reads(false);
			await stagePairIntent(tx, id, { 1: 4, 2: 4 }, both);
			await tx.run(sql`UPDATE gallery_staging SET position=99 WHERE media_position=2`);
			await reads(false);
			await tx.run(sql`DELETE FROM gallery_staging WHERE media_position=2`);
			await tx.run(
				sql`UPDATE gallery_pair_member SET outcome='missing',hold='failed',due=NULL,details='{"reason":"not-returned"}' WHERE position=2`,
			);
			await stagePairIntent(tx, id, { 1: 4, 2: 3 }, { 1: "download-again" }, 2);
			await reads(true);
			const current = await firstPairWork(tx, id, time);
			if (!current) throw Error("Missing partial admission");
			const shorter = time + 30000;
			await tx.run(sql`UPDATE image_job SET expires_at=${shorter} WHERE id=${id}`);
			const raw = await narrowPairIntent(tx, current.job, current.members, { expiresAt: shorter });
			if (!raw) throw Error("Missing partial seal");
			await reads(true);
			const { seal, withheld } = JSON.parse(raw);
			expect(withheld).toBe(2);
			for (const changed of [
				{ pairIntent: 1, seal },
				{ pairIntent: 2, withheld: 1, seal },
				{ pairIntent: 2, seal },
			]) {
				await tx.run(
					sql`UPDATE image_job SET save_outcome=${JSON.stringify(changed)} WHERE id=${id}`,
				);
				await reads(false);
			}
			await stagePairIntent(tx, id, { 1: 4, 2: 1 }, both);
			await reads(false);
		}),
	);
});

test("the same Retry rank is stale before admission and valid after a fresh grant", async () => {
	await using f = await openDelivery();
	const job = await completedPair(f.db);
	const { id } = job;
	const reply = await pairObservation(pairFiles, time + 60000);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await recordPairIntents(tx, job, reply, time);
			await tx.run(sql`DELETE FROM gallery_staging WHERE media_position=1`);
			await tx.run(
				sql`UPDATE gallery_pair_member SET outcome='failed',hold='failed',due=NULL,details='{"reason":"disk"}' WHERE position=1`,
			);
			const generations = { 1: 3, 2: 2 };
			const causes = { 1: "download-again", 2: "retry" } as const;
			await stagePairIntent(tx, id, generations, causes, 2);
			expect(await firstPairWork(tx, id, time)).toBeUndefined();
			expect((await settledPairBatch(tx, [id], time)).size).toBe(0);
			await stagePairIntent(tx, id, generations, causes);
			expect(await firstPairWork(tx, id, time)).toBeDefined();
		}),
	);
});
