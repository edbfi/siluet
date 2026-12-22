import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { selectedJobs } from "../services/jobs/job-snapshot";
import { savedSets } from "../services/jobs/set-summary";
import { sharedClosed, sharedRouting } from "../services/queue/contracts/shared-video-binding";
import { videoDispatchCheck } from "../services/queue/contracts/video-dispatch";
import { wanTerms } from "../services/queue/contracts/wan-input";
import { sharedReviewId, wanReviewId } from "../services/queue/review-signature";
import { activityRows } from "./activity-store";
import { permitsFileHandoff } from "./draft-copy";
import { fence } from "./gallery-items";
import { originalRecords, queueSinglePreview } from "./gallery-original";
import { type ImageJob, imageJobStore } from "./image-job-store";
import { sameDelivery } from "./job-delivery";
import { historyState, memberAmounts, overviewPage, thumbnails } from "./job-overview";
import { providerStore } from "./provider-store";
import { saveIntentStore } from "./save-intent";
import { offlineTrial, originalWorkEnabled, sharedRoutingSql } from "./set-retry";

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

function deliveryFlags(
	{ id, binding = null, contract, save_outcome = null }: Parameters<typeof sharedClosed>[0],
	stamp: string | null = null,
) {
	const { originalWorkEnabled, offlineTrial } = sharedRoutingSql(stamp);
	return sql`WITH image_job(id,binding,contract,save_outcome) AS
		(VALUES (${id},${binding},${contract},${save_outcome}))
		SELECT ${originalWorkEnabled} AS enabled, ${offlineTrial} AS trial FROM image_job`;
}

test("SQL and Jobs enable only matching production shared versions", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const digest = "a".repeat(64);
	await f.db.use(async (tx) => {
		for (const marker of [1, 2, 3, 4, 5, 6, 7, 8, null]) {
			const binding = marker ? `original-shared-single-v${marker}:${digest}` : digest;
			for (const version of [1, 2, 3, 4, 5, 6, 7, 8, null]) {
				const contract = JSON.stringify({
					delivery: { version, issuer: "shared-original", kind: "single-video" },
				});
				const live = marker === version && version !== null && [2, 3, 4, 5, 7].includes(version);
				const result = await tx.get(deliveryFlags({ id, binding, contract }));
				expect(result).toEqual({
					enabled: Number(live),
					trial: Number(marker === version && (version === 1 || version === 6)),
				});
				expect(sharedClosed({ id, binding, contract })).toBe(!live);
			}
		}
	});
});

test("only the owning archive routes a Pro job and keeps it out of paused cleanup", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const stamp = `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`;
	const other = stamp.replace(/^a/, "c");
	const binding = `original-shared-single-v6:${"d".repeat(64)}`;
	const delivery = { version: 6, issuer: "shared-original", kind: "single-video" };
	const contract = JSON.stringify({ candidateStamp: stamp, delivery });
	const job = { id, binding, contract };
	for (const route of [sharedRouting, sharedRoutingSql])
		expect(() => route("HEAD")).toThrow("Invalid Seedance build stamp");
	await f.db.use(async (db) => {
		async function check(
			build: string | null,
			row: Parameters<typeof sharedClosed>[0],
			enabled: boolean,
			trial = false,
		) {
			const route = sharedRouting(build);
			expect(await db.get(deliveryFlags(row, build)), row.contract ?? "missing").toEqual({
				enabled: Number(enabled),
				trial: Number(trial),
			});
			expect(route.sharedClosed(row)).toBe(!enabled);
			expect(route.pausedSharedVersion(row)).toBe(!enabled);
		}
		await check(null, job, false, true);
		await check(stamp, job, true);
		await check(other, job, false);
		const duplicate = `"candidateStamp" : "${other}"`;
		for (const changed of [
			null,
			"{",
			`${contract}\0`,
			JSON.stringify({ delivery }),
			JSON.stringify({ delivery, nested: { candidateStamp: stamp } }),
			contract.replace(stamp, "HEAD"),
			contract.replace('":"', '": "'),
			contract.replace("candidateStamp", "\\u0063andidateStamp"),
			contract.replace(stamp, `\\u0061${stamp.slice(1)}`),
			`{${duplicate},${contract.slice(1)}`,
			`${contract.slice(0, -1)},${duplicate}}`,
			`${contract.slice(0, -1)},"nested":{"candidateStamp":"${stamp}"}}`,
			contract.replace('"version":6', '"version":5'),
			contract.replace('"version":6', '"version":6.0'),
			contract.replace('"version":6', '"version":6e0'),
			contract.replace('"version":6', '"version":5,"version":6'),
			contract.replace('"version":6', '"version":6,"version":5'),
			`${contract.slice(0, -1)},"kind":"video-and-last-frame"}`,
		])
			await check(stamp, { ...job, contract: changed }, false);
		await check(stamp, { ...job, save_outcome: '{"pairIntent":{}}' }, false);
		await check(stamp, { ...job, id: wanReviewId(now) }, false);
		for (const version of [1, 2, 3, 4, 5, 7]) {
			await check(
				stamp,
				{
					id,
					binding: binding.replace("-v6", `-v${version}`),
					contract: JSON.stringify({ delivery: { ...delivery, version } }),
				},
				version !== 1,
				version === 1,
			);
		}
	});
});

test("a stamped archive keeps even damaged Pro bindings out of ordinary Save", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const stamp = `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`;
	const stamped = sharedRoutingSql(stamp);
	const ordinary = sharedRoutingSql(null);
	const digest = "d".repeat(64);
	await f.db.use(async (db) => {
		for (const version of [1, 2, 3, 4, 5, 6, 7]) {
			const contract = JSON.stringify({
				...(version === 6 && { candidateStamp: stamp }),
				delivery: { version, issuer: "shared-original", kind: "single-video" },
			});
			for (const suffix of [digest, "broken"]) {
				const binding = `original-shared-single-v${version}:${suffix}`;
				const result = await db.get(sql`WITH image_job(id,binding,contract,save_outcome) AS
					(VALUES (${id},${binding},${contract},NULL))
					SELECT ${stamped.saveIntentEnabled} AS stamped, ${ordinary.saveIntentEnabled} AS ordinary
					FROM image_job`);
				expect(result, binding).toEqual({ stamped: Number(version !== 6), ordinary: 1 });
			}
		}
	});
});

test("only a stamped archive lists a sent Pro trial as closed work", async () => {
	await using f = await openDelivery();
	// Every other build keeps the ordinary rule itself, not an equivalent one.
	const ordinary = sharedRoutingSql(null);
	expect(ordinary.listedWorkEnabled).toBe(ordinary.originalWorkEnabled);
	const stamp = `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`;
	const { listedWorkEnabled } = sharedRoutingSql(stamp);
	const id = sharedReviewId(now);
	await f.db.use(async (db) => {
		for (const version of [2, 6, 7])
			for (const state of ["submitting", "waiting", "running", "completed"]) {
				const contract = JSON.stringify({
					...(version === 6 && { candidateStamp: stamp }),
					delivery: { version, issuer: "shared-original", kind: "single-video" },
				});
				const binding = `original-shared-single-v${version}:${"d".repeat(64)}`;
				const row = await db.get(sql`WITH image_job(id,binding,contract,save_outcome,state) AS
					(VALUES (${id},${binding},${contract},NULL,${state}))
					SELECT ${listedWorkEnabled} AS listed FROM image_job`);
				const listed = Number(version !== 6 || state === "submitting");
				expect(row, `v${version} ${state}`).toEqual({ listed });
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
					const result = await tx.get(deliveryFlags({ id: changed, binding, contract }));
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
		const result = await f.db.use((tx) => tx.get(deliveryFlags({ id, binding, contract })));
		expect(result).toEqual({ enabled: 0, trial: 0 });
		expect(sharedClosed({ id, binding, contract })).toBeTrue();
	}
});

test("a pair outcome marker blocks ordinary work, shared work and offline trials", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const digest = "a".repeat(64);
	const single = (version: number) => ({
		id,
		binding: `original-shared-single-v${version}:${digest}`,
		contract: JSON.stringify({
			delivery: { version, issuer: "shared-original", kind: "single-video" },
		}),
	});
	const ordinary = { id: crypto.randomUUID(), binding: digest, contract: null };
	await f.db.use(async (tx) => {
		for (const source of [ordinary, single(5), single(1), single(6)]) {
			for (const save_outcome of [
				'{"pairIntent":1,"seal":"fixture"}',
				String.raw`{"value":{"pairInte\u006Et":null},"value":{}}`,
				'{"pairRemoval":null}',
				String.raw`{"pairRemov\u0061l":null}`,
				'{"pairRemoved":1}',
				String.raw`{"pairRemov\u0065d":1}`,
			]) {
				const job = { ...source, save_outcome };
				expect(await tx.get(deliveryFlags(job))).toEqual({ enabled: 0, trial: 0 });
				expect(sharedClosed(job)).toBeTrue();
			}
		}
	});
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

// Default to a non-reserved ID so failure cannot depend on the UUID namespace.
async function completedPair(
	db: DeliveryFixture["db"],
	evidence: "binding" | "member" | "contract",
	id: string = crypto.randomUUID(),
) {
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
	const binding = `original-shared-pair-v1:${"a".repeat(64)}`;
	await db.use(async (tx) => {
		await tx.run(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds,phase_changed_at)
			VALUES (${id},${binding},'toapis','happywan','text-to-video',1,'{}','completed',
			${now - 10000},${now - 9000},${id},'[]',45,${now})`);
		if (evidence === "contract") {
			await tx.run(
				sql`UPDATE image_job SET binding='stripped', contract='{"delivery":{"kind":"video-and-last-frame"}}' WHERE id=${id}`,
			);
		}
		if (evidence === "member") {
			await tx.run(sql`INSERT INTO gallery_pair_member(job_id,position,generation,due)
				VALUES (${id},2,1,0)`);
			await tx.run(sql`UPDATE image_job SET binding='stripped' WHERE id=${id}`);
		}
	});
	return id;
}

test.each(["binding", "member", "contract"] as const)(
	"a pair %s alone blocks single preview recovery and verification",
	async (evidence) => {
		await using f = await openDelivery();
		const id = await completedPair(f.db, evidence);
		const revision = "a".repeat(32);
		const records = originalRecords(f.db);
		await f.db.use((db) =>
			db.run(sql`INSERT INTO gallery_original
				(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES (${id},1,${revision},${crypto.randomUUID()},'video',1,'1/2/3',${"b".repeat(64)},'verified',1,0)`),
		);
		expect(
			await f.db.use((db) => db.transaction((tx) => queueSinglePreview(tx, id, now, { revision }))),
		).toBeFalse();
		await f.db.use((db) =>
			db.run(sql`UPDATE gallery_original SET classification='pending' WHERE job_id=${id}`),
		);
		expect(await records.pending()).toBeEmpty();
		const row = await records.find(revision);
		if (!row) throw Error("Missing video");
		expect(await records.written(id, row.writing_attempt)).toBeEmpty();
		expect(
			await records.classify(revision, { classification: "verified" }, async () => true),
		).toEqual({ updated: false });
		await records.reidentify(row, "4/5/6");
		await records.missing(row);
		expect(await records.find(revision)).toMatchObject({ available: 1, file_identity: "1/2/3" });
		expect(await imageJobStore(f.db).get(id)).toMatchObject({ save_hold: null, save_due: null });
	},
);

test("ordinary Retry and Download again cannot clear a pair hold after both markers are lost", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member");
	const saves = saveIntentStore(f.db);
	for (const hold of ["removed", "failed"]) {
		await f.db.use((db) => db.run(sql`UPDATE image_job SET save_hold=${hold} WHERE id=${id}`));
		expect(await saves.retry(id, now, async () => true)).toBeFalse();
		expect(await imageJobStore(f.db).get(id)).toMatchObject({ save_hold: hold, save_due: null });
	}
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET save_hold=NULL,save_due=${now} WHERE id=${id}`),
	);
	expect(await saves.pendingSaves(now)).toBeEmpty();
	expect(await saves.claim(id, "save", now)).toBeUndefined();
});

test("a surviving pair intent with a mixed Save report cannot offer ordinary actions or details", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "binding");
	const outcome = '{"pairIntent":null,"reason":"disk","preview":true,"members":[{"position":1}]}';
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE image_job SET binding='stripped',save_hold='failed',save_outcome=${outcome} WHERE id=${id}`,
		);
		const [job] = await selectedJobs(db, [id], () => true, now);
		expect(job).toMatchObject({ state: "completed", canRefresh: false, retryable: false });
		expect(job?.set).toBeUndefined();
		expect(job?.diskFull).toBeUndefined();
		expect(job?.retryPreview).toBeUndefined();
	});
});

test("a surviving member hides disputed Gallery results from Jobs without hiding the task", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member");
	await f.db.use(async (db) => {
		const snapshot = async () => (await selectedJobs(db, [id], () => true, now))[0];
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
			VALUES (${id},2,lower(hex(randomblob(16))),${crypto.randomUUID()},'image',1,'1/2/3',${"b".repeat(64)},'pending',1,0)`);
		expect((await snapshot())?.library).toBe("none");
		await db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile)
			VALUES (${id},'saved','image/png',1,1,1,'private',${now},'attempt',2,1,'standard')`);
		await db.run(sql`INSERT INTO gallery_member(job_id,set_attempt,position,state,reason)
			VALUES (${id},'attempt',2,'undelivered','undelivered')`);
		expect(await snapshot()).toMatchObject({ state: "completed", library: "none" });
		expect((await savedSets(db, [id])).size).toBe(0);
		const state = await historyState(db, () => true, now);
		const group = { type: "job", id } as const;
		expect((await overviewPage(db, { filter: "saved" }, state)).total).toBe(0);
		expect(await thumbnails(db, group)).toBeEmpty();
		const [amount] = await Array.fromAsync(memberAmounts(db, group, state));
		expect(amount?.phase).toBe("completed");
	});
});

test("a surviving member blocks Activity endings, ordinary status reads and completion writes", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member");
	const store = imageJobStore(f.db);
	const activity = await activityRows(f.db, now, 60000, 1, async () => () => true);
	expect(activity.recent).toBeEmpty();
	expect(await store.reserveRead(id, "read", () => now, 5000, false)).toBeUndefined();

	// A stale read may predate the change. Exercise both status commit paths.
	for (const state of ["completed", "waiting"]) {
		const job = await f.db.use((db) =>
			db.get<ImageJob>(sql`UPDATE image_job SET state=${state},
				read_token='stale' WHERE id=${id} RETURNING *`),
		);
		if (!job) throw Error("Missing pair");
		expect(
			await store.recordStatus(job, "stale", now, {
				linksOnly: state === "completed",
				completedObservation: true,
				state: "completed",
				transientFailure: null,
				retry: null,
				queryAfter: 0,
				nextReadAt: now + 5000,
				failures: 0,
				note: null,
				failureReason: null,
				billing: null,
				expiresAt: null,
				saveHold: null,
			}),
		).toBeUndefined();
		expect(await store.get(id)).toMatchObject({ state, save_due: null, next_read_at: null });
	}
});

test("Wan status can survive a foreign binding, but cannot override membership", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member", wanReviewId(now));
	const terms = JSON.stringify(wanTerms([], "text-to-video", 1, false));
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET model='wan2.6',video_terms=${terms} WHERE id=${id}`),
	);
	const store = imageJobStore(f.db);
	const mayRead = async () =>
		f.db.use(async (db) => (await selectedJobs(db, [id], () => true, now))[0].canRefresh);
	expect(await mayRead()).toBeFalse();
	expect(await store.reserveRead(id, "read", () => now, 5000, false)).toBeUndefined();
	await f.db.use(async (db) => {
		await db.run(sql`DELETE FROM gallery_pair_member WHERE job_id=${id}`);
		await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},2)`);
	});
	expect(await mayRead()).toBeFalse();
	await f.db.use(async (db) => {
		await db.run(sql`DELETE FROM gallery_staging WHERE job_id=${id}`);
		await db.run(
			sql`UPDATE image_job SET binding='original-shared-pair-v1:damaged',save_hold='failed' WHERE id=${id}`,
		);
		await db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES (${id},'saved','image/png',1,1,1,'private',${now})`);
	});
	await f.db.use(async (db) => {
		// Earlier builds could persist an undated Save failure in Attention.
		await db.run(sql`UPDATE draft_overview SET attention=1, refresh=NULL WHERE id=${id}`);
		const state = await historyState(db, () => true, now);
		expect((await overviewPage(db, { filter: "attention" }, state)).total).toBe(0);
	});
	const activity = await activityRows(f.db, now, 60000, 1, async () => () => true);
	expect(activity.recent).toMatchObject([{ id, phase: "completed", save_failure: null }]);
	expect(await mayRead()).toBeTrue();
	expect(await store.reserveRead(id, "read", () => now, 5000, false)).toMatchObject({ id });
});

test("a surviving member overrides both active and offline single-video profiles", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member", sharedReviewId(now));
	await f.db.use(async (db) => {
		const stamp = `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`;
		const active = sharedRoutingSql(stamp);
		const read = sql`SELECT ${active.originalWorkEnabled} AS active, ${originalWorkEnabled} AS enabled, ${offlineTrial} AS trial
			FROM image_job WHERE id=${id}`;
		for (const version of [1, 4, 6]) {
			const binding = `original-shared-single-v${version}:${"a".repeat(64)}`;
			const contract = JSON.stringify({
				...(version === 6 && { candidateStamp: stamp }),
				delivery: { version, issuer: "shared-original", kind: "single-video" },
			});
			await db.run(
				sql`UPDATE image_job SET binding=${binding},contract=${contract} WHERE id=${id}`,
			);
			expect(await db.get(read)).toEqual({ active: 0, enabled: 0, trial: 0 });
		}
	});
});

test("paired staging invalidates a cached Save and hides failed set details and actions", async () => {
	await using f = await openDelivery();
	const id = await completedPair(f.db, "member");
	await f.db.use(async (db) => {
		await db.run(sql`DELETE FROM gallery_pair_member WHERE job_id=${id}`);
		await db.run(
			sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES (${id},'saved','image/png',1,1,1,'private',${now})`,
		);
		const state = await historyState(db, () => true, now);
		const count = async () => (await overviewPage(db, { filter: "saved" }, state)).total;
		expect(await count()).toBe(1);
		await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},2)`);
		expect(await count()).toBe(0);
		await db.run(sql`DELETE FROM gallery_staging WHERE job_id=${id}`);
		expect(await count()).toBe(1);
		await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},2)`);
		await db.run(sql`UPDATE image_job SET expires_at=${now - 1} WHERE id=${id}`);
		expect((await overviewPage(db, { filter: "attention" }, state)).total).toBe(0);
		const report = JSON.stringify({
			requested: 2,
			delivered: 1,
			saved: 0,
			members: [{ position: 1, state: "unavailable", reason: "missing" }],
		});
		await db.run(
			sql`UPDATE image_job SET expires_at=NULL,save_hold='failed',save_outcome=${report} WHERE id=${id}`,
		);
		const [job] = await selectedJobs(db, [id], () => true, now);
		expect(job).toMatchObject({ library: "none", retryable: false, canRefresh: false });
		expect(job.set).toBeUndefined();
		const [amount] = await Array.fromAsync(memberAmounts(db, { type: "job", id }, state));
		expect(amount?.phase).toBe("completed");
		expect((await overviewPage(db, { filter: "attention" }, state)).total).toBe(0);
	});
});
