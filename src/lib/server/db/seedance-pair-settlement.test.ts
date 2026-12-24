import { expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { setup as happyWan } from "../services/jobs/pair-handoff.fixture";
import { models } from "../services/queue/seedance-pair.fixture";
import { deliveryIdentity } from "./job-delivery";
import type { PairSlot, PairWriter } from "./pair-staging";
import { saveIntentStore, seedancePairWriters } from "./save-intent";
import { bytes, completed } from "./seedance-pair-staging.fixture";

const rows = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(sql`SELECT m.position,m.generation,m.cause,m.due,m.tries,m.attempt,m.claimed_at,
		m.outcome,m.hold,json_extract(m.details,'$.reason') AS reason,s.position AS rank,s.attempt AS token,s.bytes
		FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND m.position=s.media_position
		ORDER BY m.position DESC`),
	);

function waiting(slot: PairSlot, token: string | null = null) {
	return {
		...slot,
		attempt: null,
		claimed_at: null,
		outcome: "pending",
		hold: null,
		reason: null,
		token,
		bytes: token ? bytes : 0,
	};
}

function writing(slot: PairSlot, writer: PairWriter) {
	return { ...waiting(slot, writer.token), attempt: writer.token, claimed_at: writer.claimedAt };
}

function held(slot: PairSlot, reason: string, token: string | null = null) {
	return {
		...waiting(slot, token),
		reason,
		outcome: "failed",
		hold: "failed",
		due: null,
		rank: token ? slot.rank : null,
		bytes: token ? bytes : null,
	};
}

async function claimed(f: DeliveryFixture, model = models[0]) {
	const pair = await completed(f, model);
	const [frame, clip] = pair.pending;
	const a = await pair.take(frame);
	const b = await pair.take(clip);
	return { ...pair, frame, clip, a, b };
}

test.each(models)("%s defers one failed writer independently", async (model) => {
	await using f = await openDelivery();
	const { frame, clip, a, b, clock, controls, store, check, release, permits } = await claimed(
		f,
		model,
	);
	const [failed, sibling] = model === models[0] ? [a, b] : [b, a];
	const initial = [writing(frame, a), writing(clip, b)];
	expect(await rows(f)).toEqual(initial);
	controls.time += 2000;
	const normal = saveIntentStore(f.db, () => true);
	expect(await normal.settlePairStaged(failed, clock)).toEqual({ kind: "fenced" });
	expect(await normal.recoverCrashedPairs(clock())).toBe(0);
	expect(await normal.stagedPairs(clock(), clock)).toEqual([]);
	expect(await rows(f)).toEqual(initial);
	failed.releaseWriter();
	const due = clock() + 30_000;
	expect(await store.settlePairStaged(failed, clock)).toEqual({
		kind: "deferred",
		due,
		tries: 1,
		settledAt: clock(),
	});
	const deferred = waiting({ ...(failed === a ? frame : clip), due, tries: 1 });
	expect(await rows(f)).toEqual(failed === a ? [deferred, initial[1]] : [initial[0], deferred]);
	expect(await check(sibling)).toBeTrue();
	sibling.releaseWriter();
	expect(await release(sibling)).toBeTrue();
	expect(await rows(f)).toEqual(
		failed === a ? [deferred, waiting(clip)] : [waiting(frame), deferred],
	);
	expect(permits.size).toBe(0);
	expect(
		await f.db.use((db) =>
			db.all(sql`SELECT 1 FROM gallery_original UNION ALL
		SELECT 1 FROM image_job WHERE save_due IS NOT NULL OR save_attempt IS NOT NULL OR save_outcome IS NOT NULL
		UNION ALL SELECT 1 FROM gallery_staging WHERE media_position=0`),
		),
	).toBeEmpty();
	expect(controls.posts).toBe(1);
	expect(controls.reads).toHaveLength(1);
});

test("only an exact committed retry can reclaim a cleaned rank, up to three tries", async () => {
	await using f = await openDelivery();
	const { pending, take, reserve, row, clock, controls, store, tracker, permits } =
		await completed(f);
	const [frame, clip] = pending;
	let writer = await take(frame);
	for (const [tries, delay] of [
		[1, 30_000],
		[2, 120_000],
	] as const) {
		writer.releaseWriter();
		controls.time += 2000;
		const due = clock() + delay;
		const cleanup = tries === 1;
		expect(await store.settlePairStaged(writer, clock, undefined, cleanup)).toEqual({
			kind: "deferred",
			due,
			tries,
			settledAt: clock(),
		});
		const next = { ...frame, due, tries };
		// The tracker still owns the original due time. Only simulate readiness for this database retry.
		const retry = seedancePairWriters(
			f.db,
			() => controls.enabled,
			(job, slot, time) =>
				slot.position === clip.position
					? tracker.ready(job, slot, time)
					: isDeepStrictEqual(deliveryIdentity(row), deliveryIdentity(job)) &&
						slot.position === frame.position &&
						slot.rank === frame.rank &&
						slot.generation === frame.generation &&
						slot.cause === frame.cause &&
						slot.previousRevision === frame.previousRevision &&
						slot.tries === tries &&
						slot.due === due,
		);
		if (cleanup) {
			controls.time = due;
			expect(permits.size).toBe(0);
			expect(await rows(f)).toEqual([waiting(next, writer.token), waiting(clip)]);
			expect(await reserve(next, undefined, retry.claimPairStaged)).toBeUndefined();
			const sibling = await take(clip, retry.claimPairStaged);
			expect(await rows(f)).toEqual([waiting(next, writer.token), writing(clip, sibling)]);
			sibling.releaseWriter();
			expect(await store.releasePairStaged(sibling)).toBeTrue();
			expect(await store.reconcilePairCleanup(writer)).toBeTrue();
			expect(await store.reconcilePairCleanup(writer)).toBeFalse();
		} else {
			controls.time = due - 1;
			expect(await reserve(next, undefined, retry.claimPairStaged)).toBeUndefined();
			controls.time = due;
		}
		expect(await rows(f)).toEqual([waiting(next), waiting(clip)]);
		expect(tracker.ready(row, next, due)).toBeFalse();
		expect(await reserve(next)).toBeUndefined();
		const fresh = await take(next, retry.claimPairStaged);
		expect(fresh.token).not.toBe(writer.token);
		expect(await retry.revalidate(fresh, clock)).toBeTrue();
		expect(await store.settlePairStaged(writer, clock)).toEqual({ kind: "fenced" });
		expect(await store.reconcilePairCleanup(writer)).toBeFalse();
		expect(await rows(f)).toEqual([writing(next, fresh), waiting(clip)]);
		writer = fresh;
	}
	writer.releaseWriter();
	expect(await store.settlePairStaged(writer, clock)).toEqual({ kind: "held" });
	expect(await rows(f)).toEqual([held({ ...frame, tries: 3 }, "download"), waiting(clip)]);
	expect(controls.posts).toBe(1);
	expect(controls.reads).toHaveLength(1);
});

test("a destination collision spends one try and a disk hold spends none", async () => {
	await using f = await openDelivery();
	const { frame, clip, a, b, store, clock, tracker } = await claimed(f);
	tracker.clear();
	a.releaseWriter();
	expect(await store.settlePairStaged(a, clock, "destination")).toEqual({ kind: "held" });
	const collision = held({ ...frame, tries: 1 }, "destination");
	expect(await rows(f)).toEqual([collision, writing(clip, b)]);
	b.releaseWriter();
	expect(await store.settlePairStaged(b, clock, "disk")).toEqual({ kind: "held" });
	expect(await rows(f)).toEqual([collision, held(clip, "disk")]);
});

test("expiry retires the deferred frame but keeps both charges until their own cleanup", async () => {
	await using f = await openDelivery();
	const { frame, clip, a, b, store, clock, row } = await claimed(f, models[1]);
	a.releaseWriter();
	expect(await store.settlePairStaged(a, clock, undefined, true)).toMatchObject({
		kind: "deferred",
	});
	const normal = saveIntentStore(f.db, () => true);
	const end = now + 300_000;
	expect(await normal.pairCleanupCharges()).toEqual([]);
	expect(await normal.reconcilePairCleanup(a)).toBeFalse();
	expect(await normal.expirePairStaged(row.id, end)).toBe(0);
	expect(await store.expirePairStaged(row.id, end - 1)).toBe(0);
	expect(await store.expirePairStaged(row.id, end)).toBe(1);
	const spent = { ...frame, tries: 1 };
	expect(await rows(f)).toEqual([held(spent, "expired", a.token), writing(clip, b)]);
	expect(await store.reconcilePairCleanup(a, "shortage")).toBeTrue();
	expect(await rows(f)).toEqual([held(spent, "expired", a.token), writing(clip, b)]);
	expect(await store.reconcilePairCleanup(a)).toBeTrue();
	expect(await rows(f)).toEqual([held(spent, "expired"), writing(clip, b)]);
	b.releaseWriter();
	expect(await store.releasePairStaged(b)).toBeTrue();
});

test("withdrawal, key loss and clock rollback still allow exact cancellation and a late shortage", async () => {
	await using f = await openDelivery();
	const { frame, clip, a, b, store, clock, controls } = await claimed(f);
	controls.time--;
	controls.enabled = false;
	await f.db.use((db) => db.run(sql`DELETE FROM provider_credential WHERE provider='toapis'`));
	a.releaseWriter();
	b.releaseWriter();
	expect(await store.releasePairStaged(b)).toBeTrue();
	expect(await store.settlePairStaged(a, clock, "close", true)).toEqual({ kind: "released" });
	expect(await rows(f)).toEqual([waiting(frame, a.token), waiting(clip)]);
	expect(await store.reconcilePairCleanup(a, "shortage")).toBeTrue();
	expect(await rows(f)).toEqual([held(frame, "disk", a.token), waiting(clip)]);
	expect(await store.reconcilePairCleanup(a)).toBeTrue();
	expect(await rows(f)).toEqual([held(frame, "disk"), waiting(clip)]);
});

test("settlement and cleanup require every field of their respective writer identities", async () => {
	await using f = await openDelivery();
	const { frame, clip, a, b, store, clock } = await claimed(f);
	a.releaseWriter();
	const crossed = [
		{ job: { ...a.job, task_id: "other" } },
		{ token: b.token },
		{ position: b.position },
		{ rank: b.rank },
		{ generation: 2 },
		{ cause: "retry" },
		{ previousRevision: "old" },
	] as const;
	for (const change of [...crossed, { claimedAt: clock() + 1 }, { due: a.due + 1 }, { tries: 1 }]) {
		expect(await store.settlePairStaged({ ...a, ...change }, clock)).toEqual({ kind: "fenced" });
	}
	for (const time of [Number.NaN, clock() - 1]) {
		expect(await store.settlePairStaged(a, () => time)).toEqual({ kind: "fenced" });
	}
	expect(await rows(f)).toEqual([writing(frame, a), writing(clip, b)]);
	expect(await store.settlePairStaged(a, clock, "close", true)).toEqual({ kind: "released" });
	for (const change of crossed) {
		expect(await store.reconcilePairCleanup({ ...a, ...change })).toBeFalse();
	}
	expect(await rows(f)).toEqual([waiting(frame, a.token), writing(clip, b)]);
	expect(await store.reconcilePairCleanup(a)).toBeTrue();
	b.releaseWriter();
	expect(await store.releasePairStaged(b)).toBeTrue();
});

test.each([
	[
		"a broken task seal",
		sql`UPDATE image_job SET contract=json_set(contract,'$.taskSeal','invalid')`,
	],
	["an ordinary owner", sql`INSERT INTO gallery_staging(job_id) SELECT id FROM image_job`],
] as const)("%s freezes both settlement and cleanup", async (_, change) => {
	await using f = await openDelivery();
	const { frame, clip, a, b, store, clock } = await claimed(f);
	a.releaseWriter();
	b.releaseWriter();
	expect(await store.settlePairStaged(a, clock, "close", true)).toEqual({ kind: "released" });
	await f.db.use((db) => db.run(change));
	expect(await store.expirePairStaged(a.job.id, now + 300_000)).toBe(0);
	expect(await store.settlePairStaged(b, clock)).toEqual({ kind: "fenced" });
	expect(await store.reconcilePairCleanup(a)).toBeFalse();
	expect(await rows(f)).toEqual([waiting(frame, a.token), writing(clip, b)]);
});

test("withdrawal during settlement and an ignored staging update roll back the member", async () => {
	await using f = await openDelivery();
	const { pending, take, store, controls, clock } = await completed(f);
	const a = await take(pending[0]);
	a.releaseWriter();
	const before = await rows(f);
	expect(
		await store.settlePairStaged(a, () => {
			controls.enabled = false;
			return clock();
		}),
	).toEqual({ kind: "fenced" });
	expect(await rows(f)).toEqual(before);
	controls.enabled = true;
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER ignore_release BEFORE UPDATE ON gallery_staging
		BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(store.settlePairStaged(a, clock)).rejects.toThrow("Pair attempt was not settled");
	expect(await rows(f)).toEqual(before);
});

test("Seedance cannot settle, expire or clean up HappyWan", async () => {
	await using f = await openDelivery();
	const h = await happyWan(f);
	await h.refresh();
	const writer = await h.claim(2);
	writer.releaseWriter();
	const store = seedancePairWriters(
		f.db,
		() => true,
		() => true,
	);
	const clock = () => h.controls.time;
	expect(await store.settlePairStaged(writer, clock)).toEqual({ kind: "fenced" });
	expect(await h.saves.settlePairStaged(writer, clock, "close", true)).toEqual({
		kind: "released",
	});
	expect(await store.expirePairStaged(h.id, h.controls.expiry)).toBe(0);
	expect(await store.reconcilePairCleanup(writer)).toBeFalse();
	expect(await h.saves.reconcilePairCleanup(writer)).toBeTrue();
	await h.jobs.close();
});
