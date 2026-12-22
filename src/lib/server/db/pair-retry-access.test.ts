import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { capture } from "../services/queue/contracts/original-delivery";
import { deliveryRevision } from "./delivery-revision";
import type { ImageJob } from "./image-job-store";
import type { InstallationTransaction } from "./installation";
import { addSession, claimOwner, revokeSession } from "./owner-session.fixture";
import type { PairMember } from "./pair-completion";
import { stagePairIntent } from "./pair-intent.fixture";
import { authorizePairRetry, type PairRetryAction, pairRetryOptions } from "./pair-retry-access";
import { cancelPairRead, reservePairRead } from "./pair-status";
import { providerStore } from "./provider-store";

const digest = "session-a";
async function fixture(f: DeliveryFixture, active = false) {
	await claimOwner(f.db, "owner", digest, now);
	const h = await setup(f);
	const { id, controls } = h;
	if (!active) controls.item = { url: "invalid" };
	else controls.item = { url: controls.item.url };
	await h.refresh();
	await h.jobs.close();
	const credentials = providerStore(f.db);
	const readable = async (job: ImageJob, tx: InstallationTransaction) =>
		!!(await credentials.credential(job.provider, job.revision, "toapis-video", "job", tx))?.key;
	const options = (at = controls.time, priorUnchanged?: (member: PairMember) => Promise<boolean>) =>
		f.db.use((db) =>
			db.transaction((tx) => pairRetryOptions(tx, id, digest, at, readable, priorUnchanged)),
		);
	const act = (action: PairRetryAction, intact?: (member: PairMember) => Promise<boolean>) =>
		f.db.use((db) =>
			db.transaction((tx) =>
				authorizePairRetry(tx, action, controls.time, readable, undefined, intact),
			),
		);
	return { id, controls, options, act, readable };
}

test("a missing frame waits for the clip and then the job and provider cooldowns", async () => {
	await using f = await openDelivery();
	const { controls, options } = await fixture(f, true);
	expect(await options()).toEqual([
		{ position: 2, reason: "not-returned", delay: "pending", expiresAt: controls.expiry },
	]);
	await f.db.use(async (db) => {
		await db.run(sql`DELETE FROM gallery_staging WHERE media_position=1`);
		await db.run(
			sql`UPDATE gallery_pair_member SET hold='failed', outcome='failed', due=NULL,details='{"reason":"expired"}' WHERE position=1`,
		);
	});
	expect(await options(controls.time - 1)).toMatchObject([
		{ delay: "clock", until: controls.time + 5000 },
	]);
	const [job] = await options();
	expect(job.delay).toBe("cooldown");
	expect(job.signature).toBeUndefined();
	const until = controls.time + 30000;
	await f.db.use((db) =>
		db.run(
			sql`INSERT INTO provider_gate(provider,submit_after,query_after) VALUES('toapis',0,${until}) ON CONFLICT(provider) DO UPDATE SET query_after=${until}`,
		),
	);
	expect(await options(until - 1)).toEqual([
		{ position: 2, reason: "not-returned", delay: "cooldown", until, expiresAt: controls.expiry },
	]);
	expect((await options(until))[0]?.signature).toMatch(/^[a-f0-9]{64}$/);
	expect(await options(controls.expiry)).toBeEmpty();
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: until, reason: "not-returned" })} WHERE position=2`,
		),
	);
	expect(await options(until - 1)).toBeEmpty();
});

test("actions belong to one file and session and are spent by even a cancelled read", async () => {
	await using f = await openDelivery();
	const { id, controls, options, act, readable } = await fixture(f);
	controls.time += 15000;
	await addSession(f.db, "other", now);
	const actions = await options();
	expect(actions).toMatchObject([
		{ position: 2, reason: "not-returned" },
		{ position: 1, reason: "invalid-link" },
	]);
	const action = { id, digest, position: 2 as const, signature: actions[0].signature ?? "" };
	expect(await act({ ...action, position: 1 })).toBeUndefined();
	expect(await act({ ...action, digest: "other" })).toBeUndefined();
	const prior = (await act(action))?.job;
	if (!prior) throw Error("Missing authorization");
	const token = crypto.randomUUID();
	const at = controls.time;
	await f.db.use((db) =>
		db.transaction((tx) => reservePairRead(tx, prior, token, at, 30000, () => true)),
	);
	const reserved = { prior, token, until: at + 30000 };
	const check = (time = at) =>
		f.db.use((db) =>
			db.transaction((tx) => authorizePairRetry(tx, action, time, readable, reserved)),
		);
	expect(await act(action)).toBeUndefined();
	expect((await check())?.job.read_token).toBe(token);
	expect(await check(reserved.until)).toBeUndefined();
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_gate(provider,submit_after,query_after) VALUES('toapis',0,${at + 1}) ON CONFLICT(provider) DO UPDATE SET query_after=${at + 1}`,
		);
		expect(
			await db.transaction((tx) => authorizePairRetry(tx, action, at, readable, reserved)),
		).toBeUndefined();
		expect(
			await db.transaction((tx) =>
				authorizePairRetry(tx, action, at, readable, { ...reserved, settling: true }),
			),
		).toBeDefined();
	});
	controls.time = at + 1;
	expect((await check(controls.time))?.job.read_token).toBe(token);
	expect((await options())[0]).toEqual({
		position: 2,
		reason: "not-returned",
		delay: "pending",
		until: reserved.until,
		expiresAt: controls.expiry,
	});
	const afterTimeout = (await options(reserved.until))[0].signature;
	expect(afterTimeout).toBeDefined();
	expect(afterTimeout).not.toBe(action.signature);
	for (const change of [
		sql`UPDATE image_job SET next_read_at=next_read_at+1`,
		sql`UPDATE image_job SET updated_at=-1`,
		sql`UPDATE image_job SET updated_at=updated_at+1`,
		sql`UPDATE image_job SET expires_at=expires_at-1`,
		sql`UPDATE owner_security SET recovery_required=1`,
		sql`UPDATE provider_credential SET ciphertext=ciphertext||'x' WHERE provider='toapis'`,
		sql`UPDATE provider_credential SET revision=revision+1 WHERE provider='toapis'`,
		sql`UPDATE provider_inventory SET checked_at=0`,
		sql`UPDATE provider_inventory SET models='[]'`,
		sql`INSERT INTO gallery_staging(job_id) VALUES(${id})`,
		sql`UPDATE image_job SET video_observation_id=${crypto.randomUUID()}`,
		sql`UPDATE image_job SET read_token=${crypto.randomUUID()}`,
		sql`UPDATE image_job SET pause_reason='authorization'`,
		sql`UPDATE image_job SET billing='{"status":"pending"}'`,
		sql`UPDATE gallery_pair_member SET tries=1 WHERE position=1`,
		sql`UPDATE gallery_pair_member SET details='{"reason":"read"}' WHERE position=1`,
	]) {
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				await tx.run(sql`SAVEPOINT probe`);
				await tx.run(change);
				expect(
					await authorizePairRetry(tx, action, controls.time, readable, reserved),
				).toBeUndefined();
				await tx.run(sql`ROLLBACK TO probe`);
				await tx.run(sql`RELEASE probe`);
			}),
		);
	}
	await f.db.use((db) => cancelPairRead(db, prior, token, reserved.until));
	expect(await act(action)).toBeUndefined();
	const replacement = { ...action, signature: (await options())[0].signature ?? "" };
	expect(await act(replacement)).toBeDefined();
	await revokeSession(f.db, digest);
	expect(await act(replacement)).toBeUndefined();
});

test("only recoverable pauses with undisputed billing and an unexpired position can act", async () => {
	await using f = await openDelivery();
	const { controls, options } = await fixture(f);
	controls.time += 15000;
	const until = controls.time + 3000;
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: until, reason: "disk" })},outcome='failed' WHERE position=2`,
		),
	);
	for (const pause of [
		"authorization",
		"missing-task",
		"unknown-status",
		"status-size",
		"held-contract",
		"private-task-id",
	]) {
		await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason=${pause}`));
		const rows = await options();
		if (pause === "private-task-id" || pause === "held-contract") expect(rows).toEqual([]);
		else expect(rows[0]).toMatchObject({ reason: "disk", signature: expect.any(String) });
	}
	await f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason=NULL`));
	expect((await options(until)).map((r) => r.position)).toEqual([1]);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET billing='{"status":"conflicting"}'`));
	expect(await options()).toBeEmpty();
});

test("only the unchanged held damaged revision can be retried after cleanup", async () => {
	await using f = await openDelivery();
	const { id, controls, options, act } = await fixture(f);
	controls.time += 15000;
	const attempt = crypto.randomUUID();
	const hash = "d".repeat(64);
	const revision = await f.db.use(async (db) => {
		const job = await db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
		if (!job) throw Error("Missing job");
		const revision = deliveryRevision(job, attempt, 2, hash);
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,reason,available,candidate)
			VALUES(${id},2,${revision},${attempt},'image',3,'1/2/3',${hash},'damaged','decode',1,0)`);
		await db.run(
			sql`UPDATE gallery_pair_member SET outcome='damaged',tries=3,details=${JSON.stringify({ retryUntil: controls.expiry })} WHERE position=2`,
		);
		return revision;
	});
	const intact = async (m: PairMember) => m.original === revision;
	expect((await options()).map((o) => o.position)).toEqual([1]);
	expect((await options(controls.time, async () => false)).map((o) => o.position)).toEqual([1]);
	const [target] = await options(controls.time, intact);
	expect(target).toMatchObject({ position: 2, reason: "damaged", signature: expect.any(String) });
	const action = { id, digest, position: 2 as const, signature: target.signature ?? "" };
	expect(await act(action)).toBeUndefined();
	expect(await act(action, async () => false)).toBeUndefined();
	expect(await act(action, intact)).toBeDefined();
	await f.db.use((db) => db.run(sql`UPDATE gallery_original SET file_identity='2/3/4'`));
	expect(await act(action, intact)).toBeUndefined();
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: controls.expiry, previousRevision: revision })} WHERE position=2`,
		);
		await db.run(
			sql`INSERT INTO gallery_staging(job_id,media_position,attempt,bytes) VALUES(${id},2,${crypto.randomUUID()},${capture.bytes})`,
		);
	});
	expect(await options(controls.time, intact)).toEqual([
		{ position: 1, reason: "invalid-link", delay: "pending", expiresAt: controls.expiry },
	]);
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_staging WHERE media_position=2`));
	expect((await options(controls.time, intact)).map((o) => o.position)).toEqual([2, 1]);
	const mismatched = { retryUntil: controls.expiry, previousRevision: "a".repeat(32) };
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=${JSON.stringify(mismatched)} WHERE position=2`,
		),
	);
	expect((await options(controls.time, intact)).map((o) => o.position)).toEqual([1]);
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE gallery_original SET available=0`);
		await db.run(
			sql`UPDATE gallery_pair_member SET outcome='unavailable',hold=NULL,details=${JSON.stringify({ retryUntil: controls.expiry })} WHERE position=2`,
		);
	});
	expect((await options(controls.time, intact)).map((o) => o.position)).toEqual([1]);
});

test("an authenticated observation and valid clocks are required even after the job cooldown", async () => {
	await using f = await openDelivery();
	const { id, controls, options } = await fixture(f);
	controls.time += 15000;
	expect(await options(Number.NaN)).toBeEmpty();
	await f.db.use((db) =>
		db.transaction((tx) => stagePairIntent(tx, id, { 1: Number.MAX_SAFE_INTEGER, 2: 2 })),
	);
	expect((await options()).map((o) => o.position)).toEqual([2]);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET next_read_at=-1`));
	expect(await options()).toBeEmpty();
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET next_read_at=${controls.time}, video_observation_id=NULL`),
	);
	expect(await options()).toBeEmpty();
});

test("the detail offer expires when the video listing goes stale, even during cooldown", async () => {
	await using f = await openDelivery();
	const { controls, options } = await fixture(f);
	const expires = controls.time + 10000;
	await f.db.use((db) =>
		db.run(sql`UPDATE provider_inventory SET checked_at=${expires - 86400000}`),
	);
	expect((await options(expires - 1))[0]).toMatchObject({
		expiresAt: expires,
		signature: expect.any(String),
	});
	expect(await options(expires)).toBeEmpty();
	await f.db.use((db) =>
		db.run(sql`UPDATE provider_inventory SET checked_at=${controls.time + 1000 - 86400000}`),
	);
	const [waiting] = await options();
	expect(waiting.expiresAt).toBe(controls.time + 1000);
	expect(waiting.until).toBeUndefined();
});
