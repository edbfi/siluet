import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { setup } from "../services/jobs/pair-handoff.fixture";
import { capture } from "../services/queue/contracts/original-delivery";
import { completedPair, keyNeeded, pairFixture } from "../services/queue/happywan-pair.fixture";
import { legacyToapisJobCount } from "./image-job-store";
import { firstPairWork } from "./pair-completion";
import { pairRetryReason } from "./pair-retry-access";
import { providerStore } from "./provider-store";

test("only the polling archive warns that an active pair needs the current ToAPIs key", async () => {
	await using f = await openDelivery();
	const { job, dispatch } = await pairFixture(f.db);
	const store = providerStore(f.db);
	await store.save("toapis", dispatch.key, now, false, 0);
	const needed = (provider: "toapis" | "poyo" = "toapis", pairs?: boolean) =>
		keyNeeded(f.db, now, pairs, provider);
	const set = (change: ReturnType<typeof sql>) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET ${change} WHERE id=${job.id}`));

	for (const state of ["submitting", "waiting", "running"]) {
		await set(sql`contract=${job.contract},state=${state}`);
		expect(await needed()).toBe(0);
		expect(await needed("toapis", true)).toBe(1);
		expect(await needed("poyo", true)).toBe(0);
	}
	// Pairs accepted under the first contract version still need their key.
	await set(sql`contract=json_set(${job.contract},'$.delivery.version',1)`);
	expect(await needed("toapis", true)).toBe(1);
	expect(
		await f.db.use((db) => db.get(sql`SELECT ${legacyToapisJobCount(now, false)} AS count`)),
	).toEqual({ count: 0 });
	for (const change of [
		sql`state='failed'`,
		sql`contract='{'`,
		sql`contract=${job.contract}||char(0)`,
		sql`contract=json_set(${job.contract},'$.delivery.kind','single-video')`,
		sql`binding=binding||'0'`,
		sql`model='wan2.6'`,
		sql`operation='image-to-video'`,
		sql`business_id='lookup'`,
		sql`contract=json_set(${job.contract},'$.delivery.version',3)`,
		sql`contract=json_set(${job.contract},'$.delivery.version','2')`,
	]) {
		await set(
			sql`state='waiting',contract=${job.contract},binding=${job.binding},model='happywan',operation='text-to-video',business_id=NULL`,
		);
		await set(change);
		expect(await needed("toapis", true)).toBe(0);
	}
	await set(
		sql`state='waiting',contract=${job.contract},binding=${job.binding},model='happywan',operation='text-to-video',business_id=NULL`,
	);
	expect(await needed("toapis", true)).toBe(1);
	await store.save("toapis", "replacement", now + 1, false, 1);
	expect(await needed("toapis", true)).toBe(0);
});

test("a finished pair warns until its files no longer need the original key", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { id, controls } = h;
	await h.refresh();
	const end = controls.expiry;
	const cutoff = end - 60_000;
	const at = controls.time;
	const store = providerStore(f.db);
	const needed = (time = at) => keyNeeded(f.db, time, true);
	const job = (change: ReturnType<typeof sql>) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET ${change} WHERE id=${id}`));
	const member = (change: ReturnType<typeof sql>, position = 2) =>
		f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET ${change} WHERE job_id=${id} AND position=${position}`,
			),
		);

	// Both files wait to download. Without a cutoff of their own, the result window ends the warning.
	expect(await needed()).toBe(1);
	expect(await keyNeeded(f.db, at)).toBe(0);
	expect(await keyNeeded(f.db, at, true, "poyo")).toBe(0);
	expect(
		await f.db.use((db) => db.get(sql`SELECT ${legacyToapisJobCount(at, false)} AS count`)),
	).toEqual({ count: 0 });
	expect([await needed(end - 1), await needed(end)]).toEqual([1, 0]);
	// Warn through a pause, even if Retry is closed.
	await job(sql`pause_reason='authorization'`);
	expect(await needed()).toBe(1);
	await job(sql`pause_reason=NULL`);

	// Only the last frame can still need the key below.
	await h.jobs.close();
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_staging`));
	await member(sql`due=NULL,outcome='unsupported',hold='unsupported',details=NULL`, 1);
	// Another pair's waiting file, past its own result window, must not count for this one.
	const other = await completedPair(f.db);
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE image_job SET expires_at=${at} WHERE id=${other.id}`);
		await db.run(
			sql`INSERT INTO gallery_pair_member(job_id,position,generation,due) VALUES(${other.id},1,1,${at})`,
		);
	});
	const set = (
		outcome: string,
		{ hold = null, due = null, attempt = null, ...details }: Record<string, unknown> = {},
	) =>
		member(sql`outcome=${outcome},hold=${hold},due=${due},attempt=${attempt},
			claimed_at=${attempt && at},details=${JSON.stringify({ retryUntil: cutoff, ...details })}`);
	const last = async () =>
		(await f.db.use((db) => firstPairWork(db, id, at, "settle")))?.members[0];
	const untilCutoff = [1, 0, 0];
	const untilEnd = [1, 1, 0];
	const never = [0, 0, 0];
	const warned = async () => [await needed(cutoff - 1), await needed(cutoff), await needed(end)];

	await set("pending", { due: at });
	expect(await warned()).toEqual(untilCutoff);
	await set("damaged", { due: at });
	expect(await warned()).toEqual(untilCutoff);
	// A started transfer can commit after its cutoff, but only with its key.
	await set("pending", { due: at, attempt: crypto.randomUUID() });
	// However long ago it started, only settling it ends the warning inside the window.
	await member(sql`claimed_at=${cutoff - 2 * capture.totalMs}`);
	expect(await warned()).toEqual(untilEnd);
	// One claimed just before the window ends has twice its time limit to start and finish.
	await member(sql`claimed_at=${end - 1}`);
	const limit = end - 1 + 2 * capture.totalMs;
	expect([await needed(end), await needed(limit - 1), await needed(limit)]).toEqual([1, 1, 0]);
	// A retry due at or after either deadline can never start.
	await set("pending", { due: cutoff - 1 });
	expect(await warned()).toEqual(untilCutoff);
	await set("pending", { due: cutoff });
	expect(await warned()).toEqual(never);
	await set("pending", { due: end - 1, retryUntil: undefined });
	expect(await warned()).toEqual(untilEnd);
	await set("pending", { due: end, retryUntil: undefined });
	expect(await warned()).toEqual(never);
	for (const [outcome, reason] of [
		["missing", "not-returned"],
		["failed", "invalid-link"],
		["failed", "download"],
		["failed", "read"],
		["failed", "disk"],
		["failed", "destination"],
	]) {
		await set(outcome, { hold: "failed", reason });
		expect(pairRetryReason((await last()) ?? expect.unreachable())).toBeDefined();
		expect(await warned()).toEqual(untilCutoff);
	}
	await set("failed", { hold: "failed", reason: "expired" });
	expect(pairRetryReason((await last()) ?? expect.unreachable())).toBeUndefined();
	expect(await warned()).toEqual(never);
	// A held damaged file, then one whose downloaded replacement awaits its check.
	await set("damaged", { hold: "failed" });
	expect(await warned()).toEqual(untilCutoff);
	await set("damaged");
	expect(await warned()).toEqual(untilEnd);
	for (const [outcome, hold] of [
		["captured", null],
		["saved", null],
		["unavailable", null],
		["unsupported", "unsupported"],
	]) {
		await set(outcome as string, { hold });
		expect(await warned()).toEqual(never);
	}

	await set("missing", { hold: "failed", reason: "not-returned" });
	expect(await needed()).toBe(1);
	for (const change of [sql`save_hold='removed'`, sql`model='wan2.6'`, sql`state='failed'`]) {
		await job(change);
		expect(await needed()).toBe(0);
		await job(sql`save_hold=NULL,model='happywan',state='completed'`);
		expect(await needed()).toBe(1);
	}
	// Even the same key gets a new revision, which the pair cannot use.
	const key = (await store.credential("toapis", 1, "toapis-video", "job"))?.key;
	if (!key) throw Error("Missing key");
	expect(await store.save("toapis", key, at, false, 1)).toBe(true);
	expect(await needed()).toBe(0);
	await job(sql`revision=2`);
	expect(await needed()).toBe(1);
	await store.remove("toapis");
	expect(await needed()).toBe(0);
});
