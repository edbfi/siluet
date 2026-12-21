import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { TaskObservation } from "../providers/image-job";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { statusUpdate } from "../services/jobs/observation";
import { completedPair, pairFiles, pairObservation } from "../services/queue/happywan-pair.fixture";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import { firstPairWork, type PairMember, recordPairIntents } from "./pair-completion";
import { stagePairIntent } from "./pair-intent.fixture";
import { reopenedPairs } from "./pair-recovery";
import { admitPairRetry, pairRetryDecision } from "./pair-retry-admission";

const time = now + 15000;
const end = time + 60000;

async function stopped(f: DeliveryFixture) {
	const job = await completedPair(f.db);
	const initial = await pairObservation({});
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await recordPairIntents(tx, job, initial, time);
			await tx.run(
				sql`UPDATE image_job SET pause_reason='authorization',expires_at=${end} WHERE id=${job.id}`,
			);
			await tx.run(
				sql`UPDATE gallery_pair_member SET outcome='failed',tries=3,details=${JSON.stringify({ retryUntil: end - 1000, reason: "download" })} WHERE position=1 AND job_id=${job.id}`,
			);
		}),
	);
	return job.id;
}

async function damaged(f: DeliveryFixture, retainPrior = false) {
	const id = await stopped(f);
	const attempt = crypto.randomUUID();
	const digest = "d".repeat(64);
	return f.db.use((db) =>
		db.transaction(async (tx) => {
			const work = await firstPairWork(tx, id, time, "settle");
			if (!work) throw Error("Missing prepared pair");
			const revision = deliveryRevision(work.job, attempt, 1, digest);
			await tx.run(sql`UPDATE gallery_pair_member SET outcome='damaged',details=${JSON.stringify({ retryUntil: end - 1000, previousRevision: retainPrior ? revision : undefined })}
			WHERE job_id=${id} AND position=1`);
			await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,reason,available,candidate)
			VALUES(${id},1,${revision},${attempt},'video',3,'1/2/3',${digest},'damaged','decode',1,0)`);
			await stagePairIntent(tx, id, { 1: 2, 2: 3 });
			return { id, revision };
		}),
	);
}

function check(
	f: DeliveryFixture,
	id: string,
	position: 1 | 2,
	reply: TaskObservation,
	priorUnchanged?: (member: PairMember) => Promise<boolean>,
) {
	return f.db.use((db) =>
		db.transaction(
			async (tx) => {
				const before = await firstPairWork(tx, id, time, "settle");
				if (!before) throw Error("Missing prepared pair");
				const { update } = statusUpdate(before.job, reply, time, 5000);
				const decision = pairRetryDecision(before.job, position, reply, update);
				const row = await tx.get<ImageJob>(
					sql`UPDATE image_job SET expires_at=${decision.expiresAt},pause_reason=${decision.note},billing=${update.billing && JSON.stringify(update.billing)} WHERE id=${id} RETURNING *`,
				);
				if (!row) throw Error("Missing status");
				const armed = await admitPairRetry(tx, before, row, decision, time, priorUnchanged);
				const after = await firstPairWork(tx, id, time, "settle");
				expect(after?.job).toEqual(row);
				expect(after?.members.find((m) => m.position !== position)).toEqual(
					before.members.find((m) => m.position !== position),
				);
				return { armed, row, target: after?.members.find((m) => m.position === position) };
			},
			{ behavior: "immediate" },
		),
	);
}

test("a first JPEG starts one new generation at the tail and narrows only the frame", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	const other = await completedPair(f.db);
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(position,job_id) VALUES(81,${other.id})`),
	);
	const { armed, row, target } = await check(
		f,
		id,
		2,
		await pairObservation({ last_frame_url: pairFiles.last_frame_url }, end - 5000),
	);
	expect(armed).toEqual([
		{
			position: 2,
			due: time,
			cutoff: end - 5000,
			retry: { cause: "retry", rank: 82, tries: 0, generation: 2, previousRevision: undefined },
		},
	]);
	expect(row).toMatchObject({ pause_reason: null, expires_at: end });
	expect(target).toMatchObject({
		generation: 2,
		cause: "retry",
		tries: 0,
		outcome: "pending",
		due: time,
		bytes: 0,
		rank: 82,
		cutoff: end - 5000,
	});
});

test("a video Retry resets its spent tries but retains an earlier limit across advanced siblings", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	await f.db.use((db) => db.transaction((tx) => stagePairIntent(tx, id, { 1: 2, 2: 4 })));
	const { armed, row, target } = await check(
		f,
		id,
		1,
		await pairObservation(pairFiles, end + 5000),
	);
	expect(armed).toEqual([
		{
			position: 1,
			due: time,
			cutoff: end - 1000,
			retry: { cause: "retry", rank: 1, tries: 0, generation: 3, previousRevision: undefined },
		},
	]);
	expect(row.expires_at).toBe(end);
	expect(target).toMatchObject({ generation: 3, tries: 0, outcome: "pending", cutoff: end - 1000 });
});

test("failed admission can shorten the shared end but cannot renew either member", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	const missing = await check(f, id, 2, await pairObservation({ url: pairFiles.url }, end - 2000));
	expect(missing.armed).toEqual([]);
	expect(missing.row).toMatchObject({
		pause_reason: null,
		expires_at: end - 2000,
		save_outcome: null,
	});
	expect(missing.target).toMatchObject({
		generation: 1,
		outcome: "missing",
		cutoff: end - 2000,
		details: JSON.stringify({ retryUntil: end - 2000, reason: "not-returned" }),
	});
	const expired = await check(
		f,
		id,
		2,
		await pairObservation({ last_frame_url: pairFiles.last_frame_url }, time),
	);
	expect(expired.armed).toEqual([]);
	expect(expired.target).toMatchObject({
		generation: 1,
		hold: "failed",
		outcome: "missing",
		cutoff: time,
	});
	expect(JSON.parse(expired.target?.details ?? "{}").reason).toBe("not-returned");
	expect(expired.row.expires_at).toBe(end - 2000);
});

test("a missing or invalid clip narrows the signed video without changing the prior failure", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	await f.db.use((db) => db.transaction((tx) => stagePairIntent(tx, id, { 1: 4, 2: 1 })));
	for (const reply of [
		await pairObservation({}, end - 3000),
		await pairObservation({ url: "invalid" }, end + 1000),
		await pairObservation({ ...pairFiles, format: "mov" }, end + 1000),
	]) {
		const { armed, row, target } = await check(f, id, 1, reply);
		expect(armed).toEqual([]);
		expect(row).toMatchObject({ pause_reason: null, expires_at: end });
		expect(target).toMatchObject({
			outcome: "failed",
			hold: "failed",
			generation: 4,
			tries: 3,
			cutoff: end - 3000,
			details: JSON.stringify({ retryUntil: end - 3000, reason: "download" }),
		});
	}
});

test("a new pause replaces the prior pause and unrelated completions cannot clear it", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	for (const reply of [
		{ kind: "paused", reason: "status-size", retryAfter: null } as const,
		{ kind: "temporary", retryAfter: null } as const,
		await pairObservation(pairFiles, time, "other"),
	]) {
		const { row, armed, target } = await check(f, id, 2, reply);
		expect(row).toMatchObject({ pause_reason: "status-size", expires_at: end });
		expect(armed).toEqual([]);
		expect(target).toMatchObject({ generation: 1, outcome: "missing", cutoff: null });
	}
	const rejected = await check(f, id, 2, await pairObservation(pairFiles, NaN));
	expect(rejected.armed).toEqual([]);
	expect(rejected.row).toMatchObject({ pause_reason: null, expires_at: end });
	expect(rejected.target?.cutoff).toBeNull();
});

test("conflicting billing prevents admission but keeps both earlier limits and clears the old pause", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	const reply = await pairObservation(pairFiles, end - 5000);
	if (reply.kind !== "observed") throw Error("Missing observation");
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await stagePairIntent(tx, id, { 1: 2, 2: 1 });
			await tx.run(
				sql`UPDATE image_job SET billing='{"status":"settled","credits":"4","usd":null}' WHERE id=${id}`,
			);
		}),
	);
	reply.billing = { status: "settled", credits: "5", usd: null };
	const conflict = await check(f, id, 2, reply);
	expect(conflict.row).toMatchObject({ pause_reason: null, expires_at: end - 5000 });
	expect(JSON.parse(conflict.row.billing ?? "{}").status).toBe("conflicting");
	expect(conflict.armed).toEqual([]);
	expect(conflict.target).toMatchObject({
		generation: 1,
		outcome: "missing",
		due: null,
		cutoff: end - 5000,
	});
});

test("admission keeps the damaged original bound to a fresh generation", async () => {
	await using f = await openDelivery();
	const { id, revision } = await damaged(f);
	const { armed, target } = await check(
		f,
		id,
		1,
		await pairObservation(pairFiles, end - 5000),
		async (member) => member.original === revision && member.file_identity === "1/2/3",
	);
	expect(armed).toEqual([
		{
			position: 1,
			due: time,
			cutoff: end - 5000,
			retry: { cause: "retry", rank: 1, tries: 0, generation: 3, previousRevision: revision },
		},
	]);
	expect(target).toMatchObject({
		generation: 3,
		cause: "retry",
		tries: 0,
		hold: null,
		due: time,
		outcome: "damaged",
		original: revision,
		available: 1,
		classification: "damaged",
		reason: "decode",
		details: JSON.stringify({ retryUntil: end - 5000, previousRevision: revision }),
	});
});

test("a changed prior before or after admission leaves only the shorter deadline", async () => {
	await using f = await openDelivery();
	const { id, revision } = await damaged(f, true);
	let first = true;
	for (const [cutoff, valid] of [
		[end - 2000, undefined],
		[end - 3000, async () => false],
		[
			end - 4000,
			async () => {
				const prior = first;
				first = false;
				return prior;
			},
		],
	] as const) {
		const { armed, row, target } = await check(
			f,
			id,
			1,
			await pairObservation(pairFiles, cutoff),
			valid,
		);
		expect(armed).toEqual([]);
		expect(row).toMatchObject({ pause_reason: null, expires_at: cutoff });
		expect(target).toMatchObject({
			generation: 2,
			tries: 3,
			hold: "failed",
			due: null,
			rank: null,
			outcome: "damaged",
			original: revision,
			available: 1,
			cutoff,
			details: JSON.stringify({ retryUntil: cutoff, previousRevision: revision }),
		});
	}
});

test("an overflowing FIFO rank cannot grant a transfer or lose the new expiry", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	const other = await completedPair(f.db);
	await f.db.use((db) =>
		db.run(
			sql`INSERT INTO gallery_staging(position,job_id) VALUES(${Number.MAX_SAFE_INTEGER},${other.id})`,
		),
	);
	const { armed, row, target } = await check(
		f,
		id,
		1,
		await pairObservation(pairFiles, end - 2000),
	);
	expect(armed).toEqual([]);
	expect(row.expires_at).toBe(end - 2000);
	expect(target).toMatchObject({
		generation: 1,
		tries: 3,
		hold: "failed",
		rank: null,
		cutoff: end - 2000,
	});
});

test("the final representable generation cannot roll over", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	await f.db.use((db) =>
		db.transaction((tx) => stagePairIntent(tx, id, { 1: Number.MAX_SAFE_INTEGER, 2: 1 })),
	);
	await expect(check(f, id, 1, await pairObservation(pairFiles, end - 2000))).rejects.toThrow(
		"no longer authorized",
	);
	const work = await f.db.use((db) => firstPairWork(db, id, time, "settle"));
	expect(work?.members[1]).toMatchObject({
		generation: Number.MAX_SAFE_INTEGER,
		rank: null,
		hold: "failed",
	});
});

test("a withheld frame survives a shorter deadline, video Retry and disabled restart until fresh admission", async () => {
	await using f = await openDelivery();
	const id = await stopped(f);
	await f.db.use((db) =>
		db.transaction((tx) =>
			stagePairIntent(tx, id, { 1: 3, 2: 2 }, { 1: "download-again", 2: "retry" }, 2),
		),
	);
	const shorter = await check(f, id, 2, await pairObservation({}, end - 5000));
	expect(shorter.armed).toEqual([]);
	expect(JSON.parse(shorter.row.save_outcome ?? "{}")).toMatchObject({
		pairIntent: 2,
		withheld: 2,
	});
	const video = await check(f, id, 1, await pairObservation(pairFiles, end - 3000));
	expect(video.target).toMatchObject({ generation: 4, cause: "retry", outcome: "pending" });
	expect(JSON.parse(video.row.save_outcome ?? "{}")).toMatchObject({ pairIntent: 2, withheld: 2 });
	await f.restart();
	expect(await reopenedPairs(f.db)).toMatchObject([{ job_id: id, position: 1, generation: 4 }]);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			const work = await firstPairWork(tx, id, time, "settle");
			expect(work?.job.save_outcome).toBe(video.row.save_outcome);
			await tx.run(sql`DELETE FROM gallery_staging WHERE job_id=${id}`);
			await tx.run(
				sql`UPDATE gallery_pair_member SET outcome='failed',hold='failed',due=NULL,details=json_set(details,'$.reason','disk') WHERE position=1 AND job_id=${id}`,
			);
		}),
	);
	const frame = await check(f, id, 2, await pairObservation(pairFiles));
	expect(frame.target).toMatchObject({
		generation: 3,
		cause: "retry",
		outcome: "pending",
		cutoff: end - 5000,
	});
	expect(JSON.parse(frame.row.save_outcome ?? "{}").pairIntent).toBe(1);
});

test("a held original from before removal cannot reappear under a withheld position", async () => {
	await using f = await openDelivery();
	const { id } = await damaged(f);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await stagePairIntent(tx, id, { 1: 2, 2: 3 }, { 2: "download-again" }, 1);
			expect(await firstPairWork(tx, id, time, "settle")).toBeUndefined();
			await stagePairIntent(tx, id, { 1: 2, 2: 3 }, { 2: "download-again" });
			expect(await firstPairWork(tx, id, time, "settle")).toBeDefined();
		}),
	);
});
