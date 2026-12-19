import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { sharedClosed } from "../services/queue/contracts/shared-video-binding";
import { videoDispatchCheck } from "../services/queue/contracts/video-dispatch";
import { sharedReviewId } from "../services/queue/review-signature";
import { permitsFileHandoff } from "./draft-copy";
import { fence } from "./gallery-items";
import { type ImageJob, imageJobStore } from "./image-job-store";
import { sameDelivery } from "./job-delivery";
import { saveIntentStore } from "./save-intent";
import { offlineTrial, originalWorkEnabled } from "./set-retry";

test("shared delivery rejects a stale snapshot after a change to the agreement or its clocks", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	await f.db.use(async (tx) => {
		const job = await tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds)
			VALUES (${id},'original-shared-single-v1:example','poyo','happywan','text-to-video',1,
			'{}',1,'completed',${now - 1000},${now},'task','[]',45) RETURNING *`);
		if (!job) throw Error("Missing shared job");
		const matches = async (before: ImageJob) =>
			!!(await tx.get(sql`SELECT id FROM image_job WHERE ${sameDelivery(before)}`));
		expect(await matches(job)).toBe(true);
		for (const changed of [
			{ quote: '{"status":"unknown"}' },
			{ accepted_unknown: 0 },
			{ created_at: now - 1 },
			{ submission_recorded_at: now + 1 },
			{ file_owner: "other" },
			{ uncertain_from: now },
			{ retry_state: "ready" as const },
		]) {
			expect(await matches({ ...job, ...changed }), Object.keys(changed)[0]).toBe(false);
		}
	});
});

test("SQL and Jobs enable only matching production shared versions", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const digest = "a".repeat(64);
	await f.db.use(async (tx) => {
		for (const marker of [1, 2, 3, 4, 5, null]) {
			const binding = marker ? `original-shared-single-v${marker}:${digest}` : digest;
			for (const version of [1, 2, 3, 4, 5, null]) {
				const contract = JSON.stringify({
					delivery: { version, issuer: "shared-original", kind: "single-video" },
				});
				const live = marker === version && (version === 2 || version === 3 || version === 4);
				const result = await tx.get(sql`WITH image_job(id,binding,contract) AS
					(VALUES (${id},${binding},${contract}))
					SELECT ${originalWorkEnabled} AS enabled, ${offlineTrial} AS trial FROM image_job`);
				expect(result).toEqual({
					enabled: Number(live),
					trial: Number(marker === 1 && version === 1),
				});
				expect(sharedClosed({ id, binding, contract })).toBe(!live);
			}
		}
	});
});

test("shared markers cannot reopen ordinary work under another UUID", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const digest = "a".repeat(64);
	await f.db.use(async (tx) => {
		for (const version of [4, 5, 6, 7, 8]) {
			const changed = id.slice(0, 14) + version + id.slice(15);
			for (const [prefix, kind, v] of [
				["pair", "video-and-last-frame", 1],
				["single", "single-video", 4],
			] as const) {
				const signed = `original-shared-${prefix}-v${v}:${digest}`;
				const profile = JSON.stringify({
					delivery: { version: v, issuer: "shared-original", kind },
				});
				for (const [binding, contract] of [
					[signed, profile],
					[digest, profile],
					[digest, "\0" + profile],
					[signed, null],
					[digest, JSON.stringify({ delivery: { kind } })],
					[digest, null],
				] as const) {
					const enabled =
						version === 7
							? prefix === "single" && binding === signed && contract === profile
							: binding === digest && contract === null;
					const result = await tx.get(sql`WITH image_job(id,binding,contract) AS
					(VALUES (${changed},${binding},${contract}))
					SELECT ${originalWorkEnabled} AS enabled, ${offlineTrial} AS trial FROM image_job`);
					expect(result).toEqual({ enabled: Number(enabled), trial: 0 });
					expect(sharedClosed({ id: changed, binding, contract })).toBe(!enabled);
				}
			}
		}
	});
});

test("an escaped pair marker cannot hide behind a repeated single-video kind", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const binding = `original-shared-single-v4:${"a".repeat(64)}`;
	const pair = String.raw`"k\u0069nd":"video-and-last-fr\u0061me"`;
	const single = '"kind":"single-video"';
	for (const kinds of [
		[single, pair],
		[pair, single],
	]) {
		const contract = `{"delivery":{"version":4,"issuer":"shared-original",${kinds.join(",")}}}`;
		const result = await f.db.use((tx) =>
			tx.get(sql`WITH image_job(id,binding,contract) AS
					(VALUES (${id},${binding},${contract}))
					SELECT ${originalWorkEnabled} AS enabled FROM image_job`),
		);
		expect(result).toEqual({ enabled: 0 });
		expect(sharedClosed({ id, binding, contract })).toBeTrue();
	}
});

test("a surviving shared binding prevents dispatch, task attachment and read reservations", async () => {
	await using f = await openDelivery();
	const store = imageJobStore(f.db);
	const binding = `original-shared-pair-v1:${"a".repeat(64)}`;
	await f.db.use((tx) =>
		tx.run(sql`INSERT INTO image_job
		(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at, video_terms,save_seconds)
		VALUES ('ordinary',${binding},'poyo','happywan','text-to-video',1,'{}',1,'submitting',${now - 10000},'[]',45)`),
	);
	expect(await store.beginDispatch("ordinary", "poyo", now)).toBeUndefined();
	const check = videoDispatchCheck(
		"ordinary",
		"fixture-key",
		{ provider: "poyo", body: { model: "happywan", input: {} } },
		now,
	);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(
				sql`UPDATE image_job SET binding='ordinary',dispatch_started_at=${now} WHERE id='ordinary'`,
			);
			expect(await check(tx)).toBeTrue();
			// A surviving marker can also arrive between reservation and the final handoff.
			await tx.run(
				sql`UPDATE image_job SET contract='{"kind":"video-and-last-frame"}' WHERE id='ordinary'`,
			);
			expect(await check(tx)).toBeFalse();
			expect(await permitsFileHandoff(tx, "ordinary", 1)).toBeFalse();
			await tx.run(sql`UPDATE image_job SET binding=${binding},contract=NULL WHERE id='ordinary'`);
		}),
	);
	await store.recordSubmission("ordinary", { kind: "accepted", taskId: "crossed" }, now, 0);
	expect(await store.get("ordinary")).toMatchObject({ state: "unknown", task_id: null });
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET state='waiting',task_id='task',submission_recorded_at=${now}, next_read_at=${now} WHERE id='ordinary'`,
		),
	);
	expect(await store.reserveRead("ordinary", "read", () => now, 5000, false)).toBeUndefined();
	expect((await store.get("ordinary"))?.read_token).toBeNull();
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(sql`UPDATE image_job SET state='completed',save_due=${now},save_attempt='active',
				save_claimed_at=${now} WHERE id='ordinary'`);
			expect(await fence(tx, "ordinary", "active")).toBeFalse();
		}),
	);
});

test("disabled pairs stay out of automatic and expired Save claims", async () => {
	await using f = await openDelivery();
	const store = saveIntentStore(f.db);
	const binding = `original-shared-pair-v1:${"a".repeat(64)}`;
	const contract = JSON.stringify({
		delivery: { issuer: "shared-original", kind: "video-and-last-frame", version: 1 },
	});
	for (const [id, stored] of [
		[sharedReviewId(now), contract],
		[sharedReviewId(now), null],
		[crypto.randomUUID(), contract],
	] as const) {
		await f.db.use((tx) =>
			tx.run(sql`INSERT INTO image_job
			(id,binding,contract,provider,model,operation,revision,quote,accepted_unknown,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds,save_due,expires_at)
			VALUES (${id},${binding},${stored},'toapis','happywan','text-to-video',1,
			'{}',1,'completed',${now - 1000},${now},${id},'[]',45,${now},${now + 5000})`),
		);
		expect(await store.pendingSaves(now)).toBeEmpty();
		expect(await store.claim(id, "save", now)).toBeUndefined();
		expect(await store.claimExpired(id, "save", now + 6000)).toBeUndefined();
	}
});
