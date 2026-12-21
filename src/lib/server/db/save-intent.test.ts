import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { installLegacyToapis } from "../../../../tests/fixtures/legacy-toapis";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { poyoLayerKey } from "../../shared/gallery/positioned-layers";
import { linksExpireAt } from "../services/jobs/result-window";
import { fence } from "./gallery-items";
import { originalRecords } from "./gallery-original";
import {
	canReconcileStaging,
	galleryStagingStore,
	imageStagingLimit,
	reconcileStagingCharge,
	stagingWriters,
} from "./gallery-staging";
import { type ImageJob, imageJobStore } from "./image-job-store";
import { type Installation, openInstallation } from "./installation";
import { providerStore } from "./provider-store";
import {
	finishSingleCapture,
	holdSinglePreview,
	previewRevisionSql,
	saveBackoff,
	saveIntentStore,
	saveTryLimit,
} from "./save-intent";
import { type SetWork, setCaptureStore } from "./set-capture";

let directory: string;
let installation: Installation;
const now = 1_800_000_000_000;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-key", now, true, 0);
});
afterEach(async () => {
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

const run = (statement: ReturnType<typeof sql>) => installation.use((db) => db.run(statement));
const row = (id: string) =>
	installation.use((db) =>
		db.get<Pick<ImageJob, "save_due" | "save_hold" | "save_attempt" | "save_tries">>(
			sql`SELECT save_due, save_hold, save_attempt, save_tries FROM image_job WHERE id=${id}`,
		),
	);
async function insert(id: string, state = "running", extra?: ReturnType<typeof sql>) {
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,submission_recorded_at,task_id)
		VALUES (${id},${id},'poyo',1,'{}',${state},'seedream-5.5',${now},${now + 120_000},${now},${`${id}-task`})`);
	if (extra) await run(extra);
}
const update = (state: "running" | "completed", note: ImageJob["pause_reason"] = null) => ({
	completedObservation: state === "completed",
	transientFailure: null,
	retry: null,
	queryAfter: 0,
	state,
	nextReadAt: now + 5_000,
	failures: 0,
	note,
	failureReason: null,
	billing: null,
	expiresAt: null,
	saveHold: null,
});
async function record(
	id: string,
	state: "running" | "completed",
	note: ImageJob["pause_reason"] = null,
) {
	const store = imageJobStore(installation);
	await run(sql`UPDATE image_job SET read_token='read' WHERE id=${id}`);
	const job = await store.get(id);
	if (!job) throw new Error("Missing fixture job.");
	return store.recordStatus(job, "read", now, update(state, note));
}

test("first completion arms once", async () => {
	await insert("job");
	expect(await record("job", "running")).toMatchObject({ armed: false });
	expect(await row("job")).toMatchObject({ save_due: null });
	expect(await record("job", "completed")).toMatchObject({ armed: true, pending: false });
	expect(await row("job")).toMatchObject({ save_due: now, save_hold: null, save_tries: 0 });
	await run(sql`UPDATE image_job SET save_due=${now + 60_000} WHERE id='job'`);
	expect(await record("job", "completed")).toMatchObject({ armed: false, pending: true });
	expect(await row("job")).toMatchObject({ save_due: now + 60_000 });
});

const admit = (id: string, at = now + 1) =>
	saveIntentStore(installation).claimStaged(id, crypto.randomUUID(), {
		bytes: 10,
		limit: imageStagingLimit,
		clock: () => at,
		canSchedule: () => true,
	});

test("a layer published after the pending scan blocks only its own retry at admission", async () => {
	const saves = saveIntentStore(installation);
	const staging = galleryStagingStore(installation);
	const originals = originalRecords(installation);
	for (const id of ["layers", "later"]) {
		await insert(id, "completed", sql`UPDATE image_job SET save_due=${now} WHERE id=${id}`);
		await staging.enqueue(id);
	}
	await run(sql`UPDATE image_job SET model=${poyoLayerKey.model},operation=${poyoLayerKey.operation}
		WHERE id='layers'`);
	const attempt = crypto.randomUUID();
	await saves.claim("layers", attempt, now);
	expect(await originals.pending()).toEqual([]);

	// A running transfer publishes the base and defers the failed second layer
	// before this pass admits the now-due retry.
	const revision = "a".repeat(32);
	expect(
		await originals.publish(
			{ jobId: "layers", position: 1, attempt, kind: "image" },
			{ revision, digest: "b".repeat(64), size: 10, file_identity: "1/2/3" },
			async () => true,
		),
	).toBe(true);
	await saves.defer("layers", attempt, now + 1, 1);
	expect(await admit("layers")).toBeUndefined();
	expect(await admit("later")).toMatchObject({ id: "later" });
	expect(await saves.pendingSaves(now + 1)).toEqual([]);
	expect(await saves.nextDue(now)).toBeNull();
	expect(await row("layers")).toMatchObject({ save_tries: 1, save_attempt: null });
	await originals.classify(revision, { classification: "verified" }, async () => true);
	expect(await admit("layers")).toMatchObject({ id: "layers" });
});

const deepArray = `${"[".repeat(1500)}0${"]".repeat(1500)}`;

test("a deep ordinary contract with a Unicode escape still admits Save", async () => {
	const job = "ordinary";
	const contract = String.raw`{"revision":"legacy","note\"revision":"m8a-v1","note":"m8\u0061-v1","text":"\u2603","other":${deepArray}}`;
	await insert(
		job,
		"completed",
		sql`UPDATE image_job SET save_due=${now},contract=${contract} WHERE id=${job}`,
	);
	const saves = saveIntentStore(installation);
	expect(await saves.pendingSaves(now)).toMatchObject([{ id: job }]);
	expect(await saves.claim(job, "token", now)).toMatchObject({ id: job, save_attempt: "token" });
});

for (const [marker, field] of [
	["operation", sql`operation='video-extension'`],
	["binding", sql`binding='extension-mp4-v1:damaged'`],
	["contract", sql`contract='{ "revision" : "m8a-v1" }'`],
	["duplicate revision", sql`contract='{ "revision" : "legacy", "revision" : "m8a-v1" }'`],
	["escaped revision", sql`contract='{"revi\\u0073ion" : "m8\\u0061-v1"}'`],
	[
		"deep revision",
		sql`contract=${String.raw`{ "revision" : "m8\u0061-v1", "other":${deepArray}}`}`,
	],
] as const) {
	test(`an extension ${marker} alone pauses Save without blocking later jobs`, async () => {
		const saves = saveIntentStore(installation);
		const staging = galleryStagingStore(installation);
		await insert(
			"trial",
			"completed",
			sql`UPDATE image_job SET ${field},
			save_due=${now},save_tries=2,expires_at=${now + 1} WHERE id='trial'`,
		);
		const pending = await row("trial");
		expect(await saves.nextDue(now - 1)).toBeNull();
		expect(await saves.pendingSaves(now)).toEqual([]);
		expect(await saves.pendingSaves(now + 1)).toEqual([]);
		expect(await saves.claim("trial", "token", now)).toBeUndefined();
		expect(await saves.claimExpired("trial", "token", now + 1)).toBeUndefined();

		await insert("later", "completed", sql`UPDATE image_job SET save_due=${now} WHERE id='later'`);
		await staging.enqueue("trial");
		await staging.enqueue("later");
		expect(await admit("trial", now)).toBeUndefined();
		expect(await admit("later", now)).toMatchObject({ id: "later" });

		const interrupted = () =>
			run(sql`UPDATE image_job SET save_attempt='old',
			save_claimed_at=${now} WHERE id='trial'`);
		for (const settle of [
			() => saves.hold("trial", "old", "unsupported", now),
			() => saves.defer("trial", "old", now + 10, 3),
			() => saves.expire("trial", "old", now + 1),
		]) {
			await interrupted();
			expect(await settle()).toBe("fenced");
			expect(await row("trial")).toEqual(pending);
		}
		await interrupted();
		expect(
			await installation.use((db) => db.transaction((tx) => fence(tx, "trial", "old"))),
		).toBeFalse();
		await saves.recoverCrashed(now + 1);
		expect(await row("trial")).toEqual(pending);
	});
}

test("ordinary staging uses its own FIFO rank even with earlier media positions", async () => {
	const staging = galleryStagingStore(installation);
	for (const id of ["older", "later"])
		await insert(id, "completed", sql`UPDATE image_job SET save_due=${now} WHERE id=${id}`);
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('pair',2)`);
	await staging.enqueue("older");
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('pair',1)`);
	expect(await staging.queued(["later"])).toEqual([
		{ job_id: "older", position: 2, bytes: 0, attempt: null },
		{ job_id: "later", position: 4, bytes: 0, attempt: null },
	]);
	await staging.enqueue("later");
	expect(await admit("later")).toBe("refresh");
	expect(await admit("older")).toMatchObject({ id: "older" });
	expect(await admit("later")).toMatchObject({ id: "later" });
	await run(sql`UPDATE image_job SET save_due=NULL`);
	await staging.prune();
	expect(
		await installation.use((db) =>
			db.all(sql`SELECT position,media_position,bytes FROM gallery_staging ORDER BY position`),
		),
	).toEqual([
		{ position: 1, media_position: 2, bytes: 0 },
		{ position: 2, media_position: 0, bytes: 10 },
		{ position: 3, media_position: 1, bytes: 0 },
		{ position: 4, media_position: 0, bytes: 10 },
	]);
});

test("pair writers count against ordinary capacity and survive ordinary reconciliation", async () => {
	const staging = galleryStagingStore(installation);
	await insert("job", "completed", sql`UPDATE image_job SET save_due=${now}`);
	const frame = crypto.randomUUID();
	await run(sql`INSERT INTO gallery_staging(job_id,media_position,bytes,attempt)
		VALUES ('pair',2,5,${frame}),('pair',1,6,'clip')`);
	await staging.enqueue("job");
	const claim = (limit: number) =>
		saveIntentStore(installation).claimStaged("job", "single", {
			bytes: 10,
			limit,
			clock: () => now,
			canSchedule: () => true,
		});
	expect(await claim(20)).toBe("capacity");
	expect(await claim(21)).toMatchObject({ save_attempt: "single" });
	const pair = [
		{ attempt: frame, bytes: 5 },
		{ attempt: "clip", bytes: 6 },
	];
	const writers = async () =>
		(await installation.use(stagingWriters)).sort((a, b) => a.bytes - b.bytes);
	expect(await writers()).toEqual([...pair, { attempt: "single", bytes: 10 }]);
	await saveIntentStore(installation).recoverCrashed(now);
	const ordinary = { job_id: "job", position: 3, bytes: 10, attempt: "single" };
	expect(await staging.charges()).toEqual([ordinary]);
	expect(await staging.charged()).toEqual([ordinary]);
	await run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,
		file_identity,digest,classification,available,candidate)
		VALUES ('pair',2,${"a".repeat(32)},${frame},'image',5,'1/2/3',${"b".repeat(64)},'pending',1,1)`);
	expect(await staging.reconcilable()).toEqual([ordinary]);
	await installation.use((db) =>
		db.transaction(async (tx) => {
			expect(
				await canReconcileStaging(tx, { job_id: "pair", position: 1, ...pair[0] }),
			).toBeUndefined();
			expect(await canReconcileStaging(tx, ordinary)).toBeTruthy();
			await reconcileStagingCharge(tx, "job", 0);
		}),
	);
	expect(await staging.charged()).toEqual([]);
	// A matching candidate without an authenticated pair cannot release a writer allowance.
	expect(await writers()).toEqual(pair);
	await run(sql`UPDATE gallery_original SET position=1 WHERE writing_attempt=${frame}`);
	expect(await writers()).toEqual(pair);
	await run(sql`DELETE FROM gallery_original WHERE writing_attempt=${frame}`);
	expect(await writers()).toEqual(pair);
});

test("a missing retry can reference only ordinary staging", async () => {
	await run(sql`PRAGMA foreign_keys=ON`);
	await insert("set", "completed");
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('set',1)`);
	const retry = sql`INSERT INTO gallery_missing_retry(job_id,revision,due) VALUES ('set','revision',0)`;
	const foreignKey = { cause: { message: expect.stringContaining("FOREIGN KEY") } };
	await expect(run(retry)).rejects.toMatchObject(foreignKey);
	await expect(
		run(sql`INSERT INTO gallery_missing_retry(job_id,media_position,revision,due)
		VALUES ('set',1,'revision',0)`),
	).rejects.toMatchObject({ cause: { message: expect.stringContaining("CHECK") } });
	for (const position of [-1, 0.5, 3])
		await expect(
			run(sql`INSERT INTO gallery_staging(job_id,media_position)
			VALUES ('set',${position})`),
		).rejects.toMatchObject({ cause: { message: expect.stringContaining("CHECK") } });
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('set',0)`);
	await run(retry);
	await expect(run(sql`DELETE FROM gallery_staging WHERE media_position=0`)).rejects.toMatchObject(
		foreignKey,
	);
	await run(sql`DELETE FROM gallery_staging WHERE media_position=1`);
});

test("a retained charge counts towards its retry and one extra byte blocks admission", async () => {
	const saves = saveIntentStore(installation);
	const staging = galleryStagingStore(installation);
	const MiB = 1024 * 1024;
	const retained = 100 * MiB;
	const full = 2_570 * MiB;
	for (const id of ["retry", "elsewhere"]) {
		await insert(id, "completed", sql`UPDATE image_job SET save_due=${now} WHERE id=${id}`);
		await staging.enqueue(id);
	}
	await run(sql`UPDATE gallery_staging SET bytes=${retained} WHERE job_id='retry'`);
	await run(sql`UPDATE gallery_staging SET bytes=${3_770 * MiB + 1} WHERE job_id='elsewhere'`);
	const token = crypto.randomUUID();
	expect(
		await saves.claimStaged("retry", token, {
			bytes: full,
			limit: imageStagingLimit,
			clock: () => now,
			canSchedule: () => true,
		}),
	).toBe("capacity");
	expect(await row("retry")).toMatchObject({ save_tries: 0, save_attempt: null });
	expect((await staging.charges())[0]).toMatchObject({ bytes: retained, attempt: null });

	await run(sql`UPDATE gallery_staging SET bytes=bytes-1 WHERE job_id='elsewhere'`);
	expect(
		await saves.claimStaged("retry", token, {
			bytes: full,
			limit: imageStagingLimit,
			clock: () => now,
			canSchedule: () => true,
		}),
	).toMatchObject({
		save_tries: 0,
		save_attempt: token,
	});
	const charges = await staging.charges();
	expect(charges[0]).toMatchObject({ job_id: "retry", bytes: full, attempt: token });
	expect(charges.reduce((sum, { bytes }) => sum + bytes, 0)).toBe(imageStagingLimit);
});

test("a link-less first completion records Download failed in the same commit", async () => {
	await insert("job");
	await run(sql`UPDATE image_job SET read_token='read' WHERE id='job'`);
	const store = imageJobStore(installation);
	const job = await store.get("job");
	if (!job) throw new Error("Missing fixture job.");
	expect(
		await store.recordStatus(job, "read", now, { ...update("completed"), saveHold: "failed" }),
	).toMatchObject({ armed: false, pending: false });
	expect(await row("job")).toMatchObject({ save_due: null, save_hold: "failed", save_tries: 0 });
	// A later link-less read leaves the hold alone.
	expect(await record("job", "completed")).toMatchObject({ armed: false, pending: false });
	expect(await row("job")).toMatchObject({ save_due: null, save_hold: "failed" });
});

test("Refresh on a saved, unavailable or removed job arms nothing", async () => {
	for (const [id, gallery, hold] of [
		["saved", "saved", null],
		["unavailable", "unavailable", null],
		["removed", null, "removed"],
	] as const) {
		await insert(
			id,
			"completed",
			hold ? sql`UPDATE image_job SET save_hold=${hold} WHERE id=${id}` : undefined,
		);
		if (gallery)
			await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
				VALUES (${id},${gallery},'image/png',1,1,1,'d',1)`);
		expect(await record(id, "completed")).toMatchObject({
			armed: false,
			pending: false,
			resumed: false,
		});
		expect(await row(id)).toMatchObject({ save_due: null, save_hold: hold });
	}
	// A first completion with a Gallery row or a hold records no intent either.
	await insert("late");
	await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
		VALUES ('late','saved','image/png',1,1,1,'d',1)`);
	expect(await record("late", "completed")).toMatchObject({ armed: false });
	expect(await row("late")).toMatchObject({ save_due: null });
});

test("a Refresh that leaves a read pause resumes a pending intent", async () => {
	await insert("job");
	await record("job", "completed", "unknown-status");
	expect(await record("job", "completed", "unknown-status")).toMatchObject({
		pending: true,
		resumed: false,
	});
	expect(await record("job", "completed")).toMatchObject({ pending: true, resumed: true });
});

test("every outcome is fenced by its attempt token", async () => {
	const saves = saveIntentStore(installation);
	await insert("job", "completed", sql`UPDATE image_job SET save_due=${now} WHERE id='job'`);
	expect(await saves.claim("job", "early", now - 1)).toBeUndefined();
	expect((await saves.pendingSaves(now)).map((job) => job.id)).toEqual(["job"]);
	expect(await saves.claim("job", "first", now)).toMatchObject({
		id: "job",
		save_attempt: "first",
	});
	expect(await saves.claim("job", "second", now)).toBeUndefined();
	expect(await saves.pendingSaves(now)).toEqual([]);
	expect(await saves.defer("job", "first", now + 30_000, 1)).toBe("done");
	expect(await row("job")).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	expect(await saves.nextDue(now)).toBe(now + 30_000);
	expect(await saves.claim("job", "second", now + 30_000)).toBeTruthy();
	// Remove records its hold and clears the attempt; the old attempt can no longer write.
	await run(
		sql`UPDATE image_job SET save_hold='removed', save_due=NULL, save_attempt=NULL WHERE id='job'`,
	);
	for (const outcome of [
		() => saves.defer("job", "second", now + 60_000, 2),
		() => saves.hold("job", "second", "failed", 0),
		() => saves.expire("job", "second", now),
		() => saves.release("job", "second"),
	])
		expect(await outcome()).toBe("fenced");
	expect(await row("job")).toEqual({
		save_due: null,
		save_hold: "removed",
		save_attempt: null,
		save_tries: 1,
	});
	expect(await saves.nextDue(now)).toBeNull();
});

test("a worker pass clears only claims that belong to no running attempt", async () => {
	const saves = saveIntentStore(installation);
	for (const id of ["running", "stale"])
		await insert(id, "completed", sql`UPDATE image_job SET save_due=${now} WHERE id=${id}`);
	await saves.claim("running", "live", now);
	await saves.claim("stale", "lost", now);
	await saves.clearAbandoned(["live"]);
	expect(await row("running")).toMatchObject({ save_attempt: "live", save_due: now });
	expect(await row("stale")).toMatchObject({ save_attempt: null, save_due: now });
});

test("a pass with no running attempt clears every claim and keeps its intent, tries and holds", async () => {
	const saves = saveIntentStore(installation);
	await insert(
		"job",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, save_tries=2 WHERE id='job'`,
	);
	await saves.claim("job", "crashed", now);
	await saves.clearAbandoned([]);
	expect(await row("job")).toEqual({
		save_due: now,
		save_hold: null,
		save_attempt: null,
		save_tries: 2,
	});
	await saves.claim("job", "next", now);
	expect(await saves.release("job", "next")).toBe("done");
	expect(await saves.hold("job", "next", "webm", 0)).toBe("fenced");
	await saves.claim("job", "last", now);
	expect(await saves.hold("job", "last", "webm", 0)).toBe("done");
	expect(await row("job")).toEqual({
		save_due: null,
		save_hold: "webm",
		save_attempt: null,
		save_tries: 2,
	});
	await insert(
		"expiring",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, expires_at=${now - 1} WHERE id='expiring'`,
	);
	await saves.claim("expiring", "token", now);
	expect(await saves.expire("expiring", "token", now)).toBe("done");
	expect(await row("expiring")).toMatchObject({ save_due: null, save_hold: null });
});

test("a claim that survives to startup counts one try and defers by the save backoff", async () => {
	const saves = saveIntentStore(installation);
	expect(saveBackoff).toEqual([30_000, 120_000]);
	expect(saveTryLimit).toBe(3);
	const later = now + 600_000;
	const cases = {
		first: sql`UPDATE image_job SET save_due=${now}, save_attempt='a' WHERE id='first'`,
		second: sql`UPDATE image_job SET save_due=${now}, save_tries=1, save_attempt='b' WHERE id='second'`,
		// A claim whose intent has no due time still counts and becomes due after the backoff.
		undue: sql`UPDATE image_job SET save_due=NULL, save_attempt='c' WHERE id='undue'`,
		// A later due time, such as a Retry-After, is kept.
		later: sql`UPDATE image_job SET save_due=${later}, save_attempt='d' WHERE id='later'`,
		unclaimed: sql`UPDATE image_job SET save_due=${now}, save_tries=1 WHERE id='unclaimed'`,
	};
	for (const [id, setup] of Object.entries(cases)) await insert(id, "completed", setup);
	await saves.recoverCrashed(now);
	expect(await row("first")).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	expect(await row("second")).toEqual({
		save_due: now + 120_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 2,
	});
	expect(await row("undue")).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	expect(await row("later")).toMatchObject({ save_due: later, save_tries: 1, save_attempt: null });
	expect(await row("unclaimed")).toEqual({
		save_due: now,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	// A custom backoff applies in the same way.
	await run(sql`UPDATE image_job SET save_attempt='e' WHERE id='first'`);
	await saves.recoverCrashed(now, [5, 7]);
	expect(await row("first")).toMatchObject({ save_due: now + 30_000, save_tries: 2 });
	await run(sql`UPDATE image_job SET save_due=${now}, save_attempt='f' WHERE id='unclaimed'`);
	await saves.recoverCrashed(now, [5, 7]);
	expect(await row("unclaimed")).toMatchObject({ save_due: now + 7, save_tries: 2 });
});

async function claimedSetRetry() {
	const saves = saveIntentStore(installation);
	const sets = setCaptureStore(installation);
	const prior: SetWork = { captureSet: "first", reasons: ["provider", "transfer"] };
	await insert("set", "completed", sql`UPDATE image_job SET save_due=${now} WHERE id='set'`);
	const claimed = await saves.claim("set", prior.captureSet, now);
	if (!claimed) throw new Error("Missing claim");
	await sets.begin(claimed, prior, () => now);
	await sets.release(claimed, prior);
	const [job] = await sets.pending(now, () => true);
	const second = now + saveBackoff[0];
	expect(await sets.defer(job, now, second, 1)).toBeTruthy();
	expect(await saves.claim("set", "second", second)).toBeTruthy();
	return { saves, sets, prior, second };
}

test("a crash before the next set transfer counts the claim and preserves the prior positions", async () => {
	const { saves, sets, prior, second } = await claimedSetRetry();
	const third = second + saveBackoff[1];
	await saves.recoverCrashed(second);
	expect(await row("set")).toEqual({
		save_attempt: null,
		save_tries: 2,
		save_due: third,
		save_hold: null,
	});
	expect(await sets.pending(second, () => true)).toEqual([]);
	expect(await saves.claim("set", "early", third - 1)).toBeUndefined();
	expect(await saves.claim("set", "third", third)).toBeTruthy();
	await saves.recoverCrashed(third);
	await saves.recoverCrashed(third);
	expect(await saves.pendingSaves(third)).toEqual([]);
	const [local] = await sets.pending(third, () => true);
	expect(local).toMatchObject({
		save_attempt: null,
		save_tries: saveTryLimit,
		save_due: null,
		save_hold: null,
	});
	expect(JSON.parse(local.save_outcome ?? "null")).toEqual({ ...prior, stop: true });
});

test("expiry during a crashed set's backoff finishes locally without charging another try", async () => {
	const { saves, sets, prior, second } = await claimedSetRetry();
	const expiry = second + 1;
	await run(sql`UPDATE image_job SET expires_at=${expiry} WHERE id='set'`);
	await saves.recoverCrashed(second);
	expect(await saves.pendingSaves(expiry)).toEqual([]);
	const [local] = await sets.pending(expiry, () => true);
	const work: SetWork = JSON.parse(local.save_outcome ?? "null");
	expect(work).toEqual({ ...prior, stop: true });
	await sets.end(local, expiry, {
		skipTry: work.stop,
		summary: {
			requested: 2,
			delivered: 1,
			saved: 0,
			members: [
				{ position: 1, state: "failed", reason: "provider" },
				{ position: 2, state: "unavailable", reason: "expired" },
			],
		},
	});
	expect(await row("set")).toMatchObject({ save_tries: 2, save_due: null, save_hold: "failed" });
});

test("a new transfer replaces the recovered marker and leaves its own try for local classification", async () => {
	const { saves, sets, prior, second } = await claimedSetRetry();
	await saves.recoverCrashed(second);
	const third = second + saveBackoff[1];
	const work = { ...prior, captureSet: "third" };
	const claimed = await saves.claim("set", work.captureSet, third);
	if (!claimed) throw new Error("Missing claim");
	expect(await sets.begin(claimed, work, () => third)).toBeTruthy();
	await saves.recoverCrashed(third);
	const [local] = await sets.pending(third, () => true);
	expect(local).toMatchObject({
		save_attempt: null,
		save_tries: 2,
		save_due: null,
		save_hold: null,
	});
	expect(JSON.parse(local.save_outcome ?? "null")).toEqual(work);
});

test("the third crashed claim shows Download failed, tries never pass the limit, and retry resets them", async () => {
	const saves = saveIntentStore(installation);
	await insert("job", "completed", sql`UPDATE image_job SET save_due=${now} WHERE id='job'`);
	for (const tries of [1, 2]) {
		expect(await saves.claim("job", `crash-${tries}`, now + 10 ** 6)).toBeTruthy();
		await saves.recoverCrashed(now);
		expect(await row("job")).toMatchObject({ save_hold: null, save_tries: tries });
	}
	expect(await saves.claim("job", "crash-3", now + 10 ** 6)).toBeTruthy();
	await saves.recoverCrashed(now);
	expect(await row("job")).toEqual({
		save_due: null,
		save_hold: "failed",
		save_attempt: null,
		save_tries: 3,
	});
	// A claimed row already at the limit, as the CHECK allows, stays at 3.
	await insert(
		"limit",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, save_tries=3, save_attempt='x' WHERE id='limit'`,
	);
	await saves.recoverCrashed(now);
	expect(await row("limit")).toEqual({
		save_due: null,
		save_hold: "failed",
		save_attempt: null,
		save_tries: 3,
	});
	expect(await saves.retry("job", now, async () => false)).toBe(true);
	expect(await row("job")).toEqual({
		save_due: now,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
});

test("a held claim loses its claim at startup and keeps its hold and tries", async () => {
	const saves = saveIntentStore(installation);
	for (const hold of ["removed", "unsupported"] as const)
		await insert(
			hold,
			"completed",
			sql`UPDATE image_job SET save_due=NULL, save_hold=${hold}, save_tries=2, save_attempt='held'
				WHERE id=${hold}`,
		);
	await saves.recoverCrashed(now);
	for (const hold of ["removed", "unsupported"] as const)
		expect(await row(hold)).toEqual({
			save_due: null,
			save_hold: hold,
			save_attempt: null,
			save_tries: 2,
		});
});

async function savedSetWithGap(id: string) {
	const set = "6c5c0a7e-1d4f-4f44-9a52-1f3f0f6b8e21";
	await insert(id, "completed");
	await run(sql`INSERT INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile)
		VALUES (${id},'saved','image/png',8,8,1,${"a".repeat(64)},1,${set},2,2,'standard')`);
	await run(sql`INSERT INTO gallery_member
		(job_id,set_attempt,writing_attempt,position,state,reason,mime,width,height,size,digest)
		VALUES (${id},${set},${set},1,'saved',NULL,'image/png',8,8,1,${"a".repeat(64)}),
			(${id},${set},NULL,2,'unavailable','transfer',NULL,NULL,NULL,NULL,NULL)`);
	return set;
}

const pairBinding = `original-shared-pair-v1:${"a".repeat(64)}`;

test("a pair marker fences single capture completion, preview holds and lost preview recovery", async () => {
	await insert("job", "completed");
	const job = await imageJobStore(installation).get("job");
	if (!job) throw new Error("Missing fixture job.");
	const revision = "a".repeat(32);
	const digest = "b".repeat(64);
	await run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,
		file_identity,digest,classification,available,candidate)
		VALUES ('job',1,${revision},${crypto.randomUUID()},'image',1,'1/2/3',${digest},'verified',1,0)`);
	await run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
		VALUES ('job','unavailable','image/jpeg',1,1,1,${digest},0)`);
	const preview = () =>
		installation.use((db) =>
			db.get(sql`SELECT (${previewRevisionSql}) AS revision FROM gallery_image`),
		);
	expect(await preview()).toEqual({ revision });
	await run(sql`UPDATE image_job SET binding=${pairBinding}`);
	expect(await preview()).toEqual({ revision: null });
	await run(sql`DELETE FROM gallery_image`);
	await expect(
		installation.use((db) =>
			db.transaction((tx) => finishSingleCapture(tx, job, true, now, saveBackoff)),
		),
	).rejects.toThrow("no longer current");
	await expect(
		installation.use((db) => db.transaction((tx) => holdSinglePreview(tx, job.id))),
	).rejects.toThrow("Cannot hold this preview");
	expect(await row("job")).toMatchObject({ save_due: null, save_hold: null, save_tries: 0 });
});

test("a pair charge alone cannot authorize an ordinary set transfer", async () => {
	await insert("job", "completed", sql`UPDATE image_job SET save_attempt='token'`);
	await run(
		sql`INSERT INTO gallery_staging(job_id,media_position,attempt,bytes) VALUES ('job',1,'token',10)`,
	);
	const sets = setCaptureStore(installation);
	expect(await sets.authorized("job", "token", 10)).toBeUndefined();
	await run(sql`UPDATE gallery_staging SET media_position=0`);
	expect(await sets.authorized("job", "token", 10)).toBeTruthy();
	await run(
		sql`UPDATE image_job SET binding=${pairBinding},save_attempt=NULL,save_outcome='{"captureSet":"token","reasons":[]}'`,
	);
	expect(await sets.pending(now, () => false)).toEqual([]);
});

test("a missing retry in cooldown cannot borrow a pair charge", async () => {
	const revision = await savedSetWithGap("job");
	await run(
		sql`INSERT INTO gallery_staging(job_id,media_position,attempt,bytes) VALUES ('job',1,'manual',10)`,
	);
	await run(sql`UPDATE image_job SET save_attempt='manual'`);
	await saveIntentStore(installation).deferMissing("job", "manual", revision, now + 60_000, now);
	expect(await installation.use((db) => db.all(sql`SELECT * FROM gallery_missing_retry`))).toEqual(
		[],
	);
});

test("a surviving pair member blocks missing retries and publication after both markers are lost", async () => {
	const saves = saveIntentStore(installation);
	const revision = await savedSetWithGap("job");
	const job = await imageJobStore(installation).get("job");
	if (!job) throw new Error("Missing fixture job.");
	await run(sql`UPDATE image_job SET binding=${pairBinding}`);
	await run(
		sql`INSERT INTO gallery_pair_member(job_id,position,generation,due) VALUES ('job',2,1,0)`,
	);
	await run(sql`UPDATE image_job SET binding='job'`);
	expect(await saves.queueMissing(job, revision, () => now)).toBe(false);
	expect(await saves.claimMissing("job", "manual", now)).toBeUndefined();
	await run(sql`INSERT INTO gallery_staging(job_id,attempt,bytes) VALUES ('job','manual',10)`);
	await run(sql`UPDATE image_job SET save_attempt='manual'`);
	expect(await installation.use((db) => db.transaction((tx) => fence(tx, "job", "manual")))).toBe(
		false,
	);
	expect((await row("job"))?.save_attempt).toBe("manual");
	await saves.deferMissing("job", "manual", revision, now + 60_000, now);
	expect(await installation.use((db) => db.all(sql`SELECT * FROM gallery_missing_retry`))).toEqual(
		[],
	);
});

test.each([
	["Poyo.ai explicit expiry", "poyo", now + 60_000, now, now + 60_000],
	["Poyo.ai submission fallback", "poyo", null, now + 10_000, now + 10_000 + 3 * 86_400_000],
	["Poyo.ai legacy creation fallback", "poyo", null, null, now + 3 * 86_400_000],
	["ToAPIs explicit expiry", "toapis", now + 120_000, now, now + 120_000],
	["ToAPIs unknown expiry", "toapis", null, now, null],
] as const)(
	"Retry missing positions agrees with the result window for %s",
	async (_label, provider, expiresAt, submittedAt, expected) => {
		const id = "window";
		const saves = saveIntentStore(installation);
		const set = await savedSetWithGap(id);
		if (provider === "toapis")
			await providerStore(installation).save("toapis", "fixture-key", now, false, 0);
		const model = provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5";
		await run(sql`UPDATE image_job SET provider=${provider}, model=${model},
			expires_at=${expiresAt}, submission_recorded_at=${submittedAt}, poll_deadline=NULL WHERE id=${id}`);
		const job = await imageJobStore(installation).get(id);
		if (!job) throw new Error("Missing fixture job.");
		const end = linksExpireAt(job);
		expect(end).toBe(expected);

		const before = end === null ? now : end - 1;
		expect(await saves.queueMissing(job, set, () => before)).toBe(true);
		expect(await saves.missingRequests(before)).toMatchObject([{ id, retry_expires: end }]);
		if (end === null) {
			expect(await saves.missingRequests(now + 4 * 86_400_000)).toMatchObject([
				{ id, retry_expires: null },
			]);
		} else {
			expect(await saves.missingRequests(end)).toEqual([]);
			expect(await saves.queueMissing(job, set, () => end)).toBe(false);
		}
	},
);

test.each(["queued", "cooldown", "deep contract"])(
	"a marked single loses its %s request before staging",
	async (phase) => {
		const saves = saveIntentStore(installation);
		const revision = await savedSetWithGap("marked");
		const marked = await imageJobStore(installation).get("marked");
		if (!marked) throw new Error("Missing fixture job.");
		expect(await saves.queueMissing(marked, revision, () => now)).toBe(true);
		if (phase !== "queued") {
			expect(
				await saves.claimStaged("marked", "manual", {
					bytes: 1024,
					limit: imageStagingLimit,
					clock: () => now,
					canSchedule: () => true,
					revision,
				}),
			).toMatchObject({ save_attempt: "manual" });
			// JavaScript can read a delivery marker beyond the database JSON depth limit.
			const other = phase === "deep contract" ? deepArray : "0";
			const contract = `{"delivery":null,"other":${other}}`;
			await run(sql`UPDATE image_job SET contract=${contract} WHERE id='marked'`);
			await saves.deferMissing("marked", "manual", revision, now + 60000, now);
			expect(await saves.missingRetryIds()).toEqual([]);
		} else {
			await run(sql`UPDATE image_job SET binding='original-v1:test' WHERE id='marked'`);
			expect(await saves.missingRequests(now)).toEqual([]);
		}
	},
);

test("startup clears a crashed Retry missing positions claim without arming automatic Save", async () => {
	const saves = saveIntentStore(installation);
	const set = await savedSetWithGap("missing");
	const job = await imageJobStore(installation).get("missing");
	if (!job) throw new Error("Missing fixture job.");
	expect(await saves.queueMissing(job, "obsolete", () => now)).toBe(false);
	expect(await saves.queueMissing(job, set, () => now)).toBe(true);
	expect(
		await saves.claimStaged("missing", "manual", {
			bytes: 1024,
			limit: imageStagingLimit,
			clock: () => now,
			canSchedule: () => true,
			revision: set,
		}),
	).toMatchObject({ save_attempt: "manual", save_due: null });
	expect(await saves.missingRetryIds()).toEqual([]);
	await saves.recoverCrashed(now);
	expect(await row("missing")).toEqual({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	// The set stays retryable.
	expect(await saves.claimMissing("missing", "again", now)).toBeTruthy();
	// A Gallery read marks the set unavailable while the claim runs; a crash still counts nothing.
	await run(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id='missing'`);
	await saves.recoverCrashed(now);
	expect(await row("missing")).toEqual({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	// Download again arms automatic Save for the unavailable set; its crashed claim counts a try.
	expect(await saves.retry("missing", now, async () => false)).toBe(true);
	expect(await saves.claim("missing", "automatic", now)).toBeTruthy();
	await saves.recoverCrashed(now);
	expect(await row("missing")).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
});

test("expiry needs both the attempt's token and an expired link", async () => {
	const saves = saveIntentStore(installation);
	await insert(
		"expired",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, expires_at=${now - 1} WHERE id='expired'`,
	);
	await saves.claim("expired", "current", now);
	// A stale token cannot expire a row another attempt holds.
	expect(await saves.expire("expired", "stale", now)).toBe("fenced");
	expect(await row("expired")).toMatchObject({ save_due: now, save_attempt: "current" });
	await insert(
		"live",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, expires_at=${now + 60_000} WHERE id='live'`,
	);
	await saves.claim("live", "token", now);
	// A link that has not expired keeps the intent; only the claim is given back.
	expect(await saves.expire("live", "token", now)).toBe("fenced");
	expect(await row("live")).toMatchObject({ save_due: now, save_attempt: null });
});

test("retry arms each eligible case and refuses the rest", async () => {
	const saves = saveIntentStore(installation);
	const later = now + 9_000;
	const eligible = {
		failed: sql`UPDATE image_job SET save_hold='failed', save_tries=3, next_read_at=${later} WHERE id='failed'`,
		removed: sql`UPDATE image_job SET save_hold='removed' WHERE id='removed'`,
		unavailable: sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('unavailable','unavailable','image/png',1,1,1,'d',1)`,
	};
	for (const [id, setup] of Object.entries(eligible)) {
		await insert(id, "completed", setup);
		expect(await saves.retry(id, now, async (file) => file.job_id === "unavailable"), id).toBe(
			true,
		);
		expect(await row(id), id).toEqual({
			save_due: id === "failed" ? later : now,
			save_hold: null,
			save_attempt: null,
			save_tries: 0,
		});
	}
	expect(
		await installation.use((db) =>
			db.all(sql`SELECT job_id FROM gallery_image WHERE job_id='unavailable'`),
		),
	).toEqual([]);
	const ineligible = {
		running: [undefined, "running"],
		pending: [sql`UPDATE image_job SET save_due=${now} WHERE id='pending'`],
		claimed: [sql`UPDATE image_job SET save_hold='failed', save_attempt='a' WHERE id='claimed'`],
		unsupported: [sql`UPDATE image_job SET save_hold='unsupported' WHERE id='unsupported'`],
		webm: [sql`UPDATE image_job SET save_hold='webm' WHERE id='webm'`],
		expired: [sql`UPDATE image_job SET save_hold='failed', expires_at=${now} WHERE id='expired'`],
		paused: [
			sql`UPDATE image_job SET save_hold='failed', pause_reason='authorization' WHERE id='paused'`,
		],
		key: [sql`UPDATE image_job SET save_hold='failed', revision=2 WHERE id='key'`],
		saved: [
			sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('saved','saved','image/png',1,1,1,'d',1)`,
		],
	} as const;
	for (const [id, [setup, state]] of Object.entries(ineligible)) {
		await insert(id, state ?? "completed", setup);
		const before = await row(id);
		expect(await saves.retry(id, now, async () => false), id).toBe(false);
		expect(await row(id), id).toEqual(before);
	}
	expect(await saves.retry("missing", now, async () => false)).toBe(false);
});

test.each(["failed", "removed", "unavailable"])(
	"Retry without Poyo input proof preserves the %s result",
	async (state) => {
		const hold = state === "unavailable" ? null : state;
		await insert(
			"video",
			"completed",
			sql`UPDATE image_job SET save_hold=${hold},video_terms='[]',
			model='pixverse-v7',operation='first-frame-to-video',save_seconds=60 WHERE id='video'`,
		);
		if (!hold)
			await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity)
				VALUES ('video','unavailable','video/mp4',1,1,1,'d',1,1,'1/2/3')`);
		const before = await row("video");
		const retried = await saveIntentStore(installation).retry("video", now, async () => {
			throw new Error("Retiring a file requires input proof.");
		});
		expect(retried).toBeFalse();
		expect(await row("video")).toEqual(before);
	},
);

test("jobs need the credential while an unexpired completed result is pending or failed", async () => {
	const store = imageJobStore(installation);
	const holds = ["removed", "unsupported", "webm"] as const;
	for (const hold of holds)
		await insert(hold, "completed", sql`UPDATE image_job SET save_hold=${hold} WHERE id=${hold}`);
	await insert("saved", "completed");
	await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
		VALUES ('saved','saved','image/png',1,1,1,'d',1)`);
	await insert("unavailable", "completed");
	await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
		VALUES ('unavailable','unavailable','image/png',1,1,1,'d',1)`);
	await insert("done", "completed");
	expect(await store.needsCredential("poyo", now)).toBe(false);
	for (const setup of [
		sql`UPDATE image_job SET save_due=${now} WHERE id='done'`,
		sql`UPDATE image_job SET save_due=NULL, save_hold='failed' WHERE id='done'`,
	]) {
		await run(setup);
		expect(await store.needsCredential("poyo", now)).toBe(true);
		await run(sql`UPDATE image_job SET expires_at=${now} WHERE id='done'`);
		expect(await store.needsCredential("poyo", now)).toBe(false);
		expect(await store.needsCredential("poyo", now - 1)).toBe(true);
		await run(sql`UPDATE image_job SET expires_at=NULL WHERE id='done'`);
	}
	// Settings uses the same rule when it removes a key or verifies a replacement.
	const providers = providerStore(installation);
	expect(await providers.remove("poyo", true, now)).toBe("job-warning");
	expect(await providers.save("poyo", "replacement", now, true, 1, true)).toBe("job-warning");
	await run(sql`UPDATE image_job SET expires_at=${now} WHERE id='done'`);
	expect(await providers.save("poyo", "replacement", now, true, 1, true)).toBe(true);
	expect(await providers.remove("poyo", true, now)).toBeUndefined();
});

test("a failed set needs the credential only while a position can still download", async () => {
	const store = imageJobStore(installation);
	const providers = providerStore(installation);
	const outcome = (...states: string[]) =>
		JSON.stringify({
			requested: states.length,
			delivered: 0,
			saved: 0,
			members: states.map((state, index) => ({
				position: index + 1,
				state,
				reason:
					state === "failed"
						? "provider"
						: state === "refused"
							? "profile"
							: state === "undelivered"
								? "undelivered"
								: "transfer",
			})),
		});
	// Every position final, as when H3 reports each image failed: Retry download refuses it.
	await insert(
		"final",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_outcome=${outcome("failed", "refused", "undelivered")} WHERE id='final'`,
	);
	expect(await store.needsCredential("poyo", now)).toBe(false);
	// An outcome without members is no final set: it still needs the key until its links expire.
	await insert(
		"memberless",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_outcome='{}' WHERE id='memberless'`,
	);
	expect(await store.needsCredential("poyo", now)).toBe(true);
	await run(sql`UPDATE image_job SET expires_at=${now} WHERE id='memberless'`);
	expect(await store.needsCredential("poyo", now)).toBe(false);
	// An unavailable position may still download, so the guard warns and keeps the key.
	await insert(
		"open",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_outcome=${outcome("failed", "unavailable")} WHERE id='open'`,
	);
	expect(await store.needsCredential("poyo", now)).toBe(true);
	expect(await providers.remove("poyo", true, now)).toBe("job-warning");
	// Once that set's links expire, only the final set is left: removing the key stops nothing.
	await run(sql`UPDATE image_job SET expires_at=${now} WHERE id='open'`);
	expect(await providers.remove("poyo", true, now)).toBeUndefined();
});

test("Download again and a crash that ends in Download failed clear a set's recorded outcome", async () => {
	const saves = saveIntentStore(installation);
	const member = (position: number, state: string, reason: string) => ({ position, state, reason });
	const outcome = JSON.stringify({
		requested: 2,
		delivered: 2,
		saved: 0,
		members: [member(1, "unavailable", "transfer"), member(2, "refused", "profile")],
	});
	const recorded = (id: string) =>
		installation.use((db) =>
			db.get<{ save_outcome: string | null }>(
				sql`SELECT save_outcome FROM image_job WHERE id=${id}`,
			),
		);
	await insert(
		"failed",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_tries=3, save_outcome=${outcome}
			WHERE id='failed'`,
	);
	expect(await saves.retry("failed", now, async () => false)).toBe(true);
	expect(await recorded("failed")).toEqual({ save_outcome: null });
	// With every position final (refused, failed or undelivered) Retry download is refused and
	// the recorded outcome stays.
	const final = JSON.stringify({
		requested: 2,
		delivered: 0,
		saved: 0,
		members: [member(1, "failed", "provider"), member(2, "undelivered", "undelivered")],
	});
	await insert(
		"final",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_tries=3, save_outcome=${final}
			WHERE id='final'`,
	);
	expect(await saves.retry("final", now, async () => false)).toBe(false);
	expect(await recorded("final")).toEqual({ save_outcome: final });
	// Only an outcome whose members are an array counts, as Jobs parses it: anything else is no
	// recorded set, and Retry download stays.
	const unparsed = JSON.stringify({ members: { 1: { state: "failed" } } });
	await insert(
		"unparsed",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_tries=3, save_outcome=${unparsed}
			WHERE id='unparsed'`,
	);
	expect(await saves.retry("unparsed", now, async () => false)).toBe(true);
	// So is an outcome without members: not final, so Retry download runs.
	await insert(
		"memberless",
		"completed",
		sql`UPDATE image_job SET save_hold='failed', save_tries=3, save_outcome='{}' WHERE id='memberless'`,
	);
	expect(await saves.retry("memberless", now, async () => false)).toBe(true);
	await insert(
		"crashed",
		"completed",
		sql`UPDATE image_job SET save_due=${now}, save_tries=2, save_attempt='lost',
			save_outcome=${outcome} WHERE id='crashed'`,
	);
	await saves.recoverCrashed(now);
	expect(await row("crashed")).toMatchObject({ save_hold: "failed", save_tries: saveTryLimit });
	expect(await recorded("crashed")).toEqual({ save_outcome: null });
});

test("a saved set with missing positions needs its legacy key until the links expire", async () => {
	const store = providerStore(installation);
	const time = Date.now();
	await installLegacyToapis(installation, "old-key", time);
	const revision = await savedSetWithGap("partial");
	await run(sql`UPDATE image_job SET provider='toapis', model='doubao-seedream-5-5',
		pause_reason='unknown-status', expires_at=${time + 120_000} WHERE id='partial'`);
	const replace = (count: number) =>
		store.save("toapis", "new-key", time, true, 1, false, ["doubao-seedream-5-5"], count);
	expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 1 });
	const partial = await imageJobStore(installation).get("partial");
	if (!partial) throw new Error("Missing fixture job.");
	const retry = () => saveIntentStore(installation).queueMissing(partial, revision, Date.now);
	expect(await retry()).toBe(false);
	expect(await replace(0)).toBe("job-warning");
	await run(sql`UPDATE image_job SET pause_reason=NULL WHERE id='partial'`);
	expect(await retry()).toBe(true);
	expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 1 });
	await run(sql`UPDATE image_job SET expires_at=${time} WHERE id='partial'`);
	expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 0 });
	expect(await replace(1)).toBe("job-warning");
	expect(await replace(0)).toBe(true);
});

test("Download again still needs the legacy key for removed and missing files", async () => {
	const store = providerStore(installation);
	const time = Date.now();
	await installLegacyToapis(installation, "old-key", time);
	await insert(
		"removed",
		"completed",
		sql`UPDATE image_job SET save_hold='removed' WHERE id='removed'`,
	);
	await insert(
		"lost",
		"completed",
		sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
		VALUES ('lost','unavailable','image/png',1,1,1,'d',1)`,
	);
	await run(
		sql`UPDATE image_job SET provider='toapis', model='doubao-seedream-5-5', expires_at=${time + 120_000}`,
	);
	expect(await store.remove("toapis", true, time)).toBe("job-warning");
	expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 2 });
	for (const marker of ["pairRemoval", "pairRemoved"]) {
		await run(
			sql`UPDATE image_job SET save_outcome=${JSON.stringify({ [marker]: 1 })} WHERE id='removed'`,
		);
		expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 1 });
		await run(sql`UPDATE image_job SET billing='{"status":"pending"}' WHERE id='removed'`);
		expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 2 });
		await run(sql`UPDATE image_job SET billing=NULL WHERE id='removed'`);
	}
	await run(sql`UPDATE image_job SET save_outcome=NULL,expires_at=${time} WHERE id='removed'`);
	expect(
		await store.save("toapis", "new-key", time, true, 1, false, ["doubao-seedream-5-5"], 2),
	).toBe("job-warning");
	expect(await store.toapisConnection()).toEqual({ revision: 1, legacyJobs: 1 });
	expect(await saveIntentStore(installation).retry("lost", time, async () => true)).toBe(true);
});

test("ordinary recovery preserves disputed claims, missing retries and zero-byte reservations", async () => {
	const saves = saveIntentStore(installation);
	const staging = galleryStagingStore(installation);
	await insert(
		"claim",
		"completed",
		sql`UPDATE image_job SET save_attempt='old',save_claimed_at=${now}`,
	);
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES
		('claim',1),('retry',2),('retry',0),('zero',1),('zero',0),('ordinary',0)`);
	await run(sql`INSERT INTO gallery_missing_retry(job_id,revision,due)
		VALUES ('retry','stale',0),('ordinary','stale',0)`);
	await saves.recoverCrashed(now);
	await saves.clearAbandoned([]);
	await saves.release("claim", "old");
	await saves.expire("claim", "old", now);
	await saves.deferMissing("claim", "old", "stale", now, now);
	expect(await saves.missingRequests(now)).toEqual([]);
	await saves.cancelMissing("retry", "stale");
	await staging.prune();
	await staging.queued(["claim"]);
	expect(await row("claim")).toMatchObject({ save_attempt: "old", save_tries: 0 });
	expect(
		await installation.use((db) => db.all(sql`SELECT job_id FROM gallery_missing_retry`)),
	).toEqual([{ job_id: "retry" }]);
	expect((await staging.charges()).map((c) => c.job_id)).toEqual(["retry", "zero"]);
});

test("orphaned pair staging protects originals and pending removals without a parent job", async () => {
	const originals = originalRecords(installation);
	const retired = "c".repeat(32);
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('lost',1)`);
	await run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,
		file_identity,digest,classification,available,candidate)
		VALUES ('lost',2,${"a".repeat(32)},${crypto.randomUUID()},'image',5,'1/2/3',${"b".repeat(64)},'pending',0,0)`);
	await run(sql`INSERT INTO gallery_original_removal(job_id,revision) VALUES ('lost',${retired})`);
	let unlinked = false;
	await originals.finishRemoval(retired, async () => {
		unlinked = true;
	});
	expect(await originals.recover()).toMatchObject([{ job_id: "lost", ordinary: 0 }]);
	expect(unlinked).toBeFalse();
	expect((await originals.pairRemovals()).reservations?.has(retired)).toBeTrue();
});

test("pair staging added after a scan blocks reconciliation without releasing the charge", async () => {
	const staging = galleryStagingStore(installation);
	await insert("job", "completed");
	await run(sql`INSERT INTO gallery_staging(job_id,attempt,bytes) VALUES ('job','old',10)`);
	const [charge] = await staging.reconcilable();
	expect(charge).toMatchObject({ job_id: "job", bytes: 10 });
	await run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES ('job',1)`);
	expect(await staging.reconcilable()).toEqual([]);
	await installation.use((db) =>
		db.transaction(async (tx) => {
			expect(await canReconcileStaging(tx, charge)).toBeUndefined();
			await reconcileStagingCharge(tx, "job", 0);
		}),
	);
	expect(await staging.charged()).toEqual([charge]);
});
