import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { capture } from "../services/queue/contracts/original-delivery";
import { completedPair, pairObservation } from "../services/queue/happywan-pair.fixture";
import { imageStagingLimit, stagingWriters } from "./gallery-staging";
import { recordPairIntents } from "./pair-completion";
import { stagePairIntent } from "./pair-intent.fixture";
import { claimedPairWork, type PairSlot, type PairWriter } from "./pair-staging";
import { saveIntentStore } from "./save-intent";

async function queue(f: DeliveryFixture) {
	const job = await completedPair(f.db);
	const reply = await pairObservation();
	const time = now + 15000;
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(
				sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
			);
			await recordPairIntents(tx, job, reply, time);
		}),
	);
	const writers = new Set<string>();
	const slots = new Set<number>([0, 1, 2]);
	const controls = { enabled: true, time, reserved: 0, released: 0, onReserve: () => {} };
	const saves = saveIntentStore(f.db, () => controls.enabled);
	const claim = (slot: 1 | 2 | PairSlot, nextEligibility = Infinity) => {
		return saves.claimPairStaged(
			typeof slot === "number"
				? { job, position: slot, generation: 1, cause: "completion" }
				: { job, ...slot },
			{
				clock: () => controls.time,
				limit: imageStagingLimit,
				canSchedule: (_job, member) => slots.has(member === 0 ? 0 : member.position),
				refresh: (at) => at >= nextEligibility,
				reserveWriter(token) {
					controls.reserved++;
					controls.onReserve();
					writers.add(token);
					return () => {
						controls.released++;
						writers.delete(token);
					};
				},
			},
		);
	};
	return { job, slots, writers, claim, saves, controls };
}

test.each([1, 2] as const)(
	"pair reserves the frame before the clip and releases position %d first",
	async (first) => {
		await using f = await openDelivery();
		const { claim, saves, job, writers } = await queue(f);
		expect(await claim(1)).toBe("refresh");
		const frame = await claim(2);
		const video = await claim(1);
		if (!frame || typeof frame === "string" || !video || typeof video === "string")
			throw Error("missing reservations");
		expect(await claim(2)).toBeUndefined();
		expect(writers.size).toBe(2);
		const charges = await f.db.use(stagingWriters);
		expect(charges).toHaveLength(2);
		for (const { token } of [video, frame])
			expect(charges).toContainEqual({ attempt: token, bytes: capture.bytes });
		const [a, b] = first === 1 ? [video, frame] : [frame, video];
		expect(await saves.releasePairStaged({ ...a, generation: 2 })).toBe(false);
		expect(await saves.releasePairStaged({ ...a, position: b.position })).toBe(false);
		a.releaseWriter();
		expect(await saves.releasePairStaged(a)).toBe(true);
		expect(writers).toEqual(new Set([b.token]));
		expect(await f.db.use(stagingWriters)).toEqual([{ attempt: b.token, bytes: capture.bytes }]);
		b.releaseWriter();
		expect(await saves.releasePairStaged(b)).toBe(true);
		expect(writers.size).toBe(0);
		expect(await f.db.use(stagingWriters)).toEqual([]);
		expect(
			await f.db.use((db) =>
				db.all(
					sql`SELECT media_position,bytes FROM gallery_staging WHERE job_id=${job.id} ORDER BY position`,
				),
			),
		).toEqual([
			{ media_position: 2, bytes: 0 },
			{ media_position: 1, bytes: 0 },
		]);
	},
);

async function ordinary(f: DeliveryFixture, bytes = 0, id = "ordinary", due = now) {
	await f.db.use(async (db) => {
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,save_due)
			VALUES (${id},${id},'poyo',1,'{}','completed','seedream-5.5',${now},${now},${id},${due})`);
		await db.run(sql`INSERT INTO gallery_staging(job_id,bytes) VALUES (${id},${bytes})`);
	});
	return (saves: ReturnType<typeof saveIntentStore>, controls?: { time: number }) =>
		saves.claimStaged(id, crypto.randomUUID(), {
			bytes: 1,
			limit: imageStagingLimit,
			clock: () => controls?.time ?? now + 15000,
			reserveWriter:
				controls &&
				(() => {
					controls.time++;
					return true;
				}),
			canSchedule: () => true,
		});
}

test("an ordinary Save cannot share a live writer token with the pair", async () => {
	await using f = await openDelivery();
	const { claim, controls, saves } = await queue(f);
	await ordinary(f);
	const assign = (attempt: string | null) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET save_attempt=${attempt} WHERE id='ordinary'`));
	const frame = await claim(2);
	if (!frame || typeof frame === "string") throw Error("missing frame claim");
	await assign(frame.token);
	expect(
		await f.db.use((db) => db.transaction((tx) => claimedPairWork(tx, frame, controls.time))),
	).toBeUndefined();
	expect(await saves.releasePairStaged(frame)).toBe(false);
	expect(await saves.settlePairStaged(frame, () => controls.time)).toEqual({ kind: "fenced" });
	await assign(null);
	expect(await saves.releasePairStaged(frame)).toBe(true);
	frame.releaseWriter();
});

test("an older ordinary charge blocks the pair while eligible and still counts while paused", async () => {
	await using f = await openDelivery();
	await ordinary(f, imageStagingLimit - capture.bytes + 1);
	const { claim, writers } = await queue(f);
	expect(await claim(2)).toBe("refresh");
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason='authorization' WHERE id='ordinary'`),
	);
	expect(await claim(2)).toBe("capacity");
	expect(writers.size).toBe(0);
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_staging SET bytes=bytes-1 WHERE job_id='ordinary'`),
	);
	expect(await claim(2)).toMatchObject({ position: 2 });
	expect(await claim(1)).toBe("capacity");
	expect(writers.size).toBe(1);
});

test("a Save becoming due during reservation keeps its earlier rank", async () => {
	await using f = await openDelivery();
	await ordinary(f);
	const { claim, controls, writers } = await queue(f);
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=${controls.time + 1} WHERE id='ordinary'`),
	);
	controls.onReserve = () => {
		controls.time++;
	};
	expect(await claim(2)).toBe("refresh");
	expect(controls.released).toBe(1);
	expect(writers.size).toBe(0);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
});

test("ordinary work respects an earlier enabled pair but ignores offline ranks in production", async () => {
	await using f = await openDelivery();
	const { saves, controls, job } = await queue(f);
	const admit = await ordinary(f);
	expect(await admit(saves)).toBe("refresh");
	// A clock behind the last Refresh can catch up while taking the writer slot.
	controls.time--;
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET updated_at=${controls.time + 1} WHERE id=${job.id}`),
	);
	expect(await admit(saves, controls)).toBe("refresh");
	expect(controls.time).toBe(now + 15000);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	expect(await admit(saveIntentStore(f.db))).toMatchObject({ id: "ordinary" });
});

test("an older ordinary Save becomes due while reserving a writer in the mixed queue", async () => {
	await using f = await openDelivery();
	const controls = { time: now + 15000 };
	await ordinary(f, 0, "earlier", controls.time + 1);
	const admit = await ordinary(f);
	const { saves } = await queue(f);
	expect(await admit(saves, controls)).toBe("refresh");
	expect(controls.time).toBe(now + 15001);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
});

test("a frame slot opening during video reservation preserves FIFO in the same millisecond", async () => {
	await using f = await openDelivery();
	const { slots, claim, controls, writers } = await queue(f);
	slots.delete(2);
	controls.onReserve = () => slots.add(2);
	expect(await claim(1)).toBe("refresh");
	expect(controls.released).toBe(1);
	expect(writers.size).toBe(0);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
});

test("an unavailable image slot lets the video take its own slot", async () => {
	await using f = await openDelivery();
	const { slots, claim } = await queue(f);
	slots.delete(2);
	expect(await claim(2)).toBeUndefined();
	expect(await claim(1)).toMatchObject({ position: 1 });
	slots.add(2);
	expect(await claim(2)).toMatchObject({ position: 2 });
});

test.each([
	[
		"charge",
		sql`CREATE TRIGGER skip_charge BEFORE UPDATE OF bytes ON gallery_staging BEGIN SELECT RAISE(IGNORE); END`,
	],
	[
		"member",
		sql`CREATE TRIGGER skip_attempt BEFORE UPDATE OF attempt ON gallery_pair_member BEGIN SELECT RAISE(IGNORE); END`,
	],
	[
		"altered job deadline",
		sql`CREATE TRIGGER alter_deadline AFTER UPDATE OF bytes ON gallery_staging
			BEGIN UPDATE image_job SET expires_at=created_at+60000; END`,
	],
	["disabled", null],
	["rollback", null],
	["expired", sql`UPDATE image_job SET expires_at=${now + 15001}`],
] as const)("pair reservation releases the writer and both fences on %s", async (mode, setup) => {
	await using f = await openDelivery();
	const { writers, claim, controls } = await queue(f);
	if (setup) await f.db.use((db) => db.run(setup));
	if (mode === "disabled")
		controls.onReserve = () => {
			controls.enabled = false;
		};
	if (mode === "rollback")
		controls.onReserve = () => {
			controls.time--;
		};
	if (mode === "expired")
		controls.onReserve = () => {
			controls.time++;
		};
	expect(await claim(2)).toBeUndefined();
	if (mode === "altered job deadline")
		expect(await f.db.use((db) => db.get(sql`SELECT expires_at FROM image_job`))).toEqual({
			expires_at: null,
		});
	expect(controls.reserved).toBe(1);
	expect(controls.released).toBe(1);
	expect(writers.size).toBe(0);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	expect(
		await f.db.use((db) =>
			db.all(sql`SELECT position FROM gallery_pair_member WHERE attempt IS NOT NULL OR tries<>0`),
		),
	).toBeEmpty();
});

test.each([
	["clock before latest Refresh", sql`UPDATE image_job SET updated_at=${now + 15001}`],
	["credential", sql`DELETE FROM provider_credential WHERE provider='toapis'`],
	["listing", sql`DELETE FROM provider_inventory`],
	["withdrawn", sql`UPDATE image_job SET save_hold='removed'`],
	["crossed", sql`UPDATE image_job SET task_id='swapped'`],
	["rank", sql`DELETE FROM gallery_staging WHERE media_position=1`],
	["member", sql`DELETE FROM gallery_pair_member WHERE position=2`],
	["expired result", sql`UPDATE image_job SET expires_at=${now + 15000}`],
	[
		"frame behind video",
		sql`UPDATE gallery_staging SET position=position+2 WHERE media_position=2`,
	],
	["generation", sql`UPDATE gallery_pair_member SET generation=2 WHERE position=2`],
] as const)(
	"a changed %s blocks pair admission without blocking later ordinary work",
	async (_, change) => {
		await using f = await openDelivery();
		const { claim, controls, saves } = await queue(f);
		await f.db.use((db) => db.run(change));
		expect(await claim(1)).toBeUndefined();
		expect(await claim(2)).toBeUndefined();
		expect(controls.reserved).toBe(0);
		const admit = await ordinary(f);
		expect(await admit(saves)).toMatchObject({ id: "ordinary" });
	},
);

test.each([
	["signer", sql`DELETE FROM image_review_key`],
	["cause", sql`UPDATE gallery_pair_member SET cause='retry' WHERE position=2`],
	["sibling", sql`UPDATE gallery_pair_member SET generation=2,cause='retry' WHERE position=1`],
	["removed", sql`UPDATE image_job SET save_hold='removed'`],
	["withdrawn", sql`UPDATE image_job SET pause_reason='authorization',expires_at=0`],
] as const)("clean release checks both positions after a change to %s", async (mode, change) => {
	await using f = await openDelivery();
	const { claim, saves, controls } = await queue(f);
	const frame = await claim(2);
	if (!frame || typeof frame === "string") throw Error("missing frame claim");
	frame.releaseWriter();
	const valid = mode === "withdrawn";
	await f.db.use(async (db) => {
		await db.run(change);
		if (valid) await db.run(sql`DELETE FROM provider_credential WHERE provider='toapis'`);
	});
	controls.enabled = !valid;
	const before = await members(f);
	expect(await saves.releasePairStaged(frame)).toBe(valid);
	expect(await members(f)).toEqual(
		valid ? [before[0], { ...before[1], attempt: null, bytes: 0 }] : before,
	);
});

test("a new writer in the same tick cannot be released by the former writer", async () => {
	await using f = await openDelivery();
	const { claim, saves, controls } = await queue(f);
	const old = await claim(2);
	if (!old || typeof old === "string") throw Error("missing frame claim");
	old.releaseWriter();
	expect(await saves.releasePairStaged(old)).toBe(true);
	const next = await claim(2);
	if (!next || typeof next === "string") throw Error("missing second writer");
	expect(next.token).not.toBe(old.token);
	expect(
		await f.db.use((db) => db.transaction((tx) => claimedPairWork(tx, old, controls.time))),
	).toBeUndefined();
	expect(await saves.settlePairStaged(old, () => controls.time)).toEqual({ kind: "fenced" });
	expect(await saves.releasePairStaged(old)).toBe(false);
	next.releaseWriter();
	expect(await saves.releasePairStaged(next)).toBe(true);
	expect(controls.released).toBe(2);
});

test("clean release rolls back a change to the sibling's valid due time", async () => {
	await using f = await openDelivery();
	const { claim, saves } = await queue(f);
	const frame = await claim(2);
	if (!frame || typeof frame === "string") throw Error("missing frame claim");
	frame.releaseWriter();
	const before = await members(f);
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER alter_sibling AFTER UPDATE OF bytes ON gallery_staging
		BEGIN UPDATE gallery_pair_member SET due=due-1 WHERE position=1; END`),
	);
	await expect(saves.releasePairStaged(frame)).rejects.toThrow();
	expect(await members(f)).toEqual(before);
});

test("failed charge release rolls back the member change and a conflicting capture keeps its writer allowance", async () => {
	await using f = await openDelivery();
	const { claim, saves, job } = await queue(f);
	const frame = await claim(2);
	if (!frame || typeof frame === "string") throw Error("missing frame claim");
	frame.releaseWriter();
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER ignore_release BEFORE UPDATE ON gallery_staging
		BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(saves.releasePairStaged(frame)).rejects.toThrow("Pair charge was not released");
	expect(
		await f.db.use((db) => db.get(sql`SELECT attempt FROM gallery_pair_member WHERE position=2`)),
	).toEqual({ attempt: frame.token });
	await f.db.use(async (db) => {
		await db.run(sql`DROP TRIGGER ignore_release`);
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,
			file_identity,digest,classification,available,candidate) VALUES
			(${job.id},2,${"a".repeat(32)},${frame.token},'image',5,'1/2/3',${"b".repeat(64)},'pending',1,0)`);
	});
	expect(await saves.releasePairStaged(frame)).toBe(false);
	expect(await saves.settlePairStaged(frame, () => now + 15000)).toEqual({ kind: "fenced" });
	expect(await saves.recoverCrashedPairs(now + 15000)).toBe(0);
	expect(await f.db.use(stagingWriters)).toEqual([{ attempt: frame.token, bytes: capture.bytes }]);
	expect(
		await f.db.use((db) => db.get(sql`SELECT bytes FROM gallery_staging WHERE media_position=2`)),
	).toEqual({ bytes: capture.bytes });
});

function members(f: DeliveryFixture) {
	return f.db.use((db) =>
		db.all(sql`SELECT m.position,m.due,m.outcome,m.hold,m.tries,m.attempt,
		json_extract(m.details,'$.reason') AS reason,s.position AS rank,s.bytes
		FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND s.media_position=m.position
		ORDER BY m.position`),
	);
}

test("a frame in backoff leaves the clip eligible, then retries at its original rank", async () => {
	await using f = await openDelivery();
	const { claim, controls, saves, slots } = await queue(f);
	const initial = await members(f);
	let frame = await claim(2);
	for (const delay of [30_000, 120_000]) {
		if (!frame || typeof frame === "string") throw Error("missing frame claim");
		const scan = controls.time;
		frame.releaseWriter();
		const settlement = saves.settlePairStaged(frame, () => controls.time);
		// Backoff starts under the write lock, even if the request waited for a sibling.
		controls.time++;
		expect(await settlement).toMatchObject({ kind: "deferred" });
		expect(await saves.settlePairStaged(frame, () => controls.time)).toEqual({ kind: "fenced" });
		expect((await members(f))[1]).toMatchObject({ due: controls.time + delay, rank: 1, bytes: 0 });
		// A scan begun before settlement must still see the sibling's pending primary.
		expect(await saves.stagedPairs(scan, () => controls.time)).toMatchObject([
			{ positions: expect.arrayContaining([expect.objectContaining({ position: 1 })]) },
		]);
		expect(await claim(2)).toBeUndefined();
		const video = await claim(1);
		if (!video || typeof video === "string") throw Error("missing clip claim");
		video.releaseWriter();
		expect(await saves.releasePairStaged(video)).toBe(true);
		expect((await members(f))[0]).toEqual(initial[0]);
		controls.time += delay - 1;
		expect(await claim(2)).toBeUndefined();
		// This pass did not shortlist the waiting frame. It becomes ready before commit.
		slots.delete(2);
		controls.onReserve = () => {
			controls.time++;
		};
		expect(await claim(1, controls.time + 1)).toBe("refresh");
		controls.onReserve = () => {};
		slots.add(2);
		frame = await claim(2);
	}
	if (!frame || typeof frame === "string") throw Error("missing last frame claim");
	frame.releaseWriter();
	expect(await saves.settlePairStaged(frame, () => controls.time)).toMatchObject({ kind: "held" });
	expect(await members(f)).toMatchObject([
		initial[0],
		{ tries: 3, due: null, hold: "failed", outcome: "failed", rank: null },
	]);
	expect(await claim(1)).toMatchObject({ position: 1 });
});

test("expiry retires a paused waiter without releasing a live writer or spending a try", async () => {
	await using f = await openDelivery();
	const { claim, controls, saves, job } = await queue(f);
	const frame = await claim(2);
	if (!frame || typeof frame === "string") throw Error("missing frame claim");
	const end = controls.time + 1;
	await f.db.use((db) => db.run(sql`UPDATE image_job SET expires_at=${end - 0.5}`));
	expect(await saves.expirePairStaged(job.id, end)).toBe(0);
	expect(await saves.settlePairStaged(frame, () => end)).toEqual({ kind: "fenced" });
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET expires_at=${end},pause_reason='authorization'`),
	);
	expect(await saves.expirePairStaged(job.id, end - 1)).toBe(0);
	expect(await saves.expirePairStaged(job.id, end)).toBe(1);
	expect(await saves.expirePairStaged(job.id, end)).toBe(0);
	expect(await members(f)).toMatchObject([
		{ tries: 0, due: null, hold: "failed", reason: "expired", rank: null },
		{ tries: 0, attempt: frame.token, bytes: capture.bytes },
	]);
	frame.releaseWriter();
	expect(await saves.settlePairStaged(frame, () => end)).toMatchObject({ kind: "held" });
	expect((await members(f))[1]).toMatchObject({
		tries: 1,
		reason: "expired",
		rank: null,
		attempt: null,
	});
});

test("failed settlement is bound to the original writer even if the caller reuses the reservation", async () => {
	await using f = await openDelivery();
	const { claim, controls, saves } = await queue(f);
	const frame = await claim(2);
	const video = await claim(1);
	if (!frame || typeof frame === "string" || !video || typeof video === "string")
		throw Error("missing reservations");
	const original = await members(f);
	const crossed = { ...frame, token: video.token };
	const result = saves.settlePairStaged(crossed, () => controls.time);
	crossed.token = frame.token;
	expect(await result).toEqual({ kind: "fenced" });
	expect(
		await saves.settlePairStaged(
			{ ...frame, job: { ...frame.job, task_id: "other" } },
			() => controls.time,
		),
	).toEqual({ kind: "fenced" });
	expect(await saves.settlePairStaged({ ...frame, generation: 2 }, () => controls.time)).toEqual({
		kind: "fenced",
	});
	expect(await saves.settlePairStaged(frame, () => controls.time - 1)).toEqual({ kind: "fenced" });
	expect(await members(f)).toEqual(original);
});

test("fixture withdrawal and an ignored staging write cannot partially settle interrupted writers", async () => {
	await using f = await openDelivery();
	const { claim, controls } = await queue(f);
	await claim(2);
	await claim(1);
	const initial = await members(f);
	let calls = 0;
	for (const enabled of [undefined, () => ++calls === 1]) {
		const saves = saveIntentStore(f.db, enabled);
		expect(await saves.recoverCrashedPairs(controls.time)).toBe(0);
		expect(await members(f)).toEqual(initial);
	}
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER ignore_clip BEFORE UPDATE ON gallery_staging
		WHEN OLD.media_position=1 BEGIN SELECT RAISE(IGNORE); END`),
	);
	await expect(
		saveIntentStore(f.db, () => true).recoverCrashedPairs(controls.time),
	).rejects.toThrow("Pair attempt was not settled");
	expect(await members(f)).toEqual(initial);
});

test("a Download again writer and its cleanup charge reject Retry at the same generation", async () => {
	await using f = await openDelivery();
	const { claim, saves, job, controls } = await queue(f);
	const { time } = controls;
	await f.db.use((db) =>
		db.transaction((tx) =>
			stagePairIntent(tx, job.id, { 1: 4, 2: 4 }, { 1: "download-again", 2: "download-again" }),
		),
	);
	const clock = () => controls.time;
	const [pair] = (await saves.stagedPairs(time, clock, job.id)) ?? [];
	expect(pair?.positions).toMatchObject([
		{ position: 2, generation: 4, cause: "download-again" },
		{ position: 1, generation: 4, cause: "download-again" },
	]);
	const [frame, video] = pair.positions;
	expect(await claim(video)).toBe("refresh");
	expect(await claim({ ...frame, cause: "retry" })).toBeUndefined();
	const a = await claim(frame);
	const b = await claim(video);
	if (!a || typeof a === "string" || !b || typeof b === "string")
		throw Error("missing reservations");
	expect(a.cause).toBe("download-again");
	const stale = { ...a, cause: "retry" as const };
	const check = (writer: PairWriter) =>
		f.db.use((db) => db.transaction((tx) => claimedPairWork(tx, writer, time)));
	expect(await check(a)).toBeDefined();
	expect(await check(stale)).toBeUndefined();
	a.releaseWriter();
	b.releaseWriter();
	expect(await saves.releasePairStaged(stale)).toBeFalse();
	expect(await saves.releasePairStaged(b)).toBeTrue();
	expect(await saves.settlePairStaged(stale, clock)).toEqual({ kind: "fenced" });
	expect(await saves.settlePairStaged(a, clock, "close", true)).toEqual({ kind: "released" });
	const [charge] = await saves.pairCleanupCharges();
	expect(charge).toMatchObject({ generation: 4, cause: "download-again", token: a.token });
	expect(await saves.reconcilePairCleanup(stale, "shortage")).toBeFalse();
	expect(await saves.reconcilePairCleanup(stale)).toBeFalse();
	expect(await saves.reconcilePairCleanup(charge)).toBeTrue();
});
