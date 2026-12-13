import { afterEach, expect, test } from "bun:test";
import { rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	claimFileSlots,
	fileAttemptStore,
	startFileUpload,
	undoFileUpload,
} from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { createUploadProgress } from "../file-edit/upload-progress";
import { summarizeJob } from "../jobs/summary";
import { createActivity } from "./activity";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});
async function installation() {
	return (await installationIn()).db;
}
async function installationIn() {
	const dir = await createOwnerDirectory();
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const db = await openInstallation(dir);
	cleanup.push(() => db.close());
	return { db, dir };
}

const now = 1_000_000_000;
const markers = {
	prompt: "PROMPT-MARKER-7f1c",
	filename: "FILENAME-MARKER-a91e.png",
	url: "https://hosted.example.org/URL-MARKER-55d0",
	key: "KEY-MARKER-0b3e",
	upload: "UPLOAD-ID-MARKER-c42a",
};
type Row = {
	id: string;
	provider?: "poyo" | "toapis";
	dispatch?: { id: string; slot: number };
	model?: string;
	operation?: string | null;
	state: string;
	created?: number;
	/** When the job's phase last changed; null leaves it unset. */
	changed?: number | null;
	phase?: string | null;
	slots?: number[];
	video?: boolean;
	saveAttempt?: boolean;
	saveHold?: string | null;
	pause?: string;
};
// Every free-text column carries a planted marker the response must never repeat.
async function seed(db: Installation, rows: Row[]) {
	await db.use((c) =>
		c.transaction(async (tx) => {
			for (const row of rows) {
				const provider = row.provider ?? "poyo";
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,phase_changed_at,
					poll_deadline,submission_recorded_at,pause_reason,file_owner,file_phase,task_id,read_token,rejection,video_terms,contract,save_attempt,save_hold,save_due,batch_id,slot,attempt)
					VALUES(${row.id},${`{"prompt":"${markers.prompt}","name":"${markers.filename}"}`},${provider},1,
					${`{"url":"${markers.url}"}`},${row.state},${row.model ?? "seedream-5.5"},${row.operation ?? null},
					${row.created ?? now - 1000},${row.changed === undefined ? now - 500 : row.changed},${(row.created ?? now - 1000) + 120000},${row.created ?? now - 1000},${row.pause ?? null},
					${row.phase ? "runtime" : null},${row.phase ?? null},${markers.upload},${markers.key},${markers.url},
					${row.video ? `{"prompt":"${markers.prompt}"}` : null},${`{"file":"${markers.filename}","key":"${markers.key}"}`},
					${row.saveAttempt ? markers.key : null},${row.saveHold ?? null},${row.saveAttempt ? now : null},
					${row.dispatch?.id ?? null},${row.dispatch?.slot ?? null},${row.dispatch ? 1 : null})`);
				if (row.slots) await claimFileSlots(tx, row.id, row.slots, Math.max(...row.slots));
			}
		}),
	);
}

test("an explicit Seedream dispatch takes one active slot and keeps member identity in recent", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,
		operation,terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline)
		VALUES('dispatch','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,3,0,${now - 1000},${now + 119000})`),
	);
	await seed(db, [
		{ id: "d1", state: "running", created: now - 1000, dispatch: { id: "dispatch", slot: 1 } },
		{ id: "d2", state: "submitting", created: now - 990, dispatch: { id: "dispatch", slot: 2 } },
		{ id: "d3", state: "failed", dispatch: { id: "dispatch", slot: 3 } },
		...Array.from({ length: 20 }, (_, i) => ({
			id: `single-${i}`,
			state: "submitting",
			created: now - 950 + i,
		})),
	]);
	const read = await createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	).read();
	expect(read.items).toHaveLength(20);
	expect(read.overflow).toBe(1);
	expect(read.items[0]).toMatchObject({
		dispatch: "dispatch",
		requests: 3,
		members: [
			{ job: "d1", position: 1, phase: "tracking" },
			{ job: "d2", position: 2, phase: "submitting" },
		],
	});
	expect(read.recent).toMatchObject([
		{
			job: "d3",
			name: "Seedream 5.5",
			phase: "failed",
			dispatch: "dispatch",
			position: 3,
			attempt: 1,
		},
	]);
});

function explainActivity(db: Installation) {
	const plans: string[] = [];
	const explained: Installation = {
		...db,
		use: (work) =>
			db.use((c) => {
				type Query = Parameters<typeof c.all>[0];
				const explain = async (query: Query) => {
					const plan = await c.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`);
					plans.push(plan.map((step) => step.detail).join("; "));
				};
				const all = (query: Query) => explain(query).then(() => c.all(query));
				const get = (query: Query) => explain(query).then(() => c.get(query));
				return work(
					new Proxy(c, {
						get: (target, key) =>
							key === "all" ? all : key === "get" ? get : Reflect.get(target, key),
					}),
				);
			}),
	};
	return { explained, plans };
}

test("unexpired dispatches with work left count even when no attempt is active", async () => {
	const db = await installation();
	await db.use(async (tx) => {
		await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,operation,
			terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline,closed_reason)
			VALUES('first','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1000},${now + 119000},NULL),
			('between','{}','toapis',1,'{}','doubao-seedream-5-5','generate','terms','v1',0,1,1,${now - 900},${now + 119100},NULL),
			('done','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,1,0,${now - 800},${now + 119200},NULL),
			('expired','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 120000},${now},NULL),
			('closed','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 700},${now + 119300},'interrupted')`);
	});
	await seed(db, [
		{ id: "retry", provider: "toapis", state: "failed", dispatch: { id: "between", slot: 1 } },
		{ id: "done-job", state: "failed", dispatch: { id: "done", slot: 1 } },
		...Array.from({ length: 19 }, (_, i) => ({
			id: `single-${i}`,
			state: "submitting",
			created: now - 600 + i,
		})),
	]);
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET retry_state='ready',retry_at=${now + 1000} WHERE id='retry'`),
	);
	const { explained, plans } = explainActivity(db);
	const { items, overflow } = await createActivity(
		explained,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	).read();
	expect(items).toHaveLength(20);
	expect(overflow).toBe(1);
	expect(items.slice(0, 2)).toEqual([
		{
			dispatch: "first",
			provider: "poyo",
			name: "Seedream 5.5",
			requests: 2,
			since: now - 1000,
			members: [],
		},
		{
			dispatch: "between",
			provider: "toapis",
			name: "Seedream 5.5",
			requests: 1,
			since: now - 900,
			members: [],
		},
	]);
	const pending = plans.find((plan) => plan.includes("SCAN work"));
	expect(pending).toContain("SEARCH batch USING INDEX image_batch_activity (deadline>?)");
	expect(pending).not.toMatch(
		/SCAN (image_batch|batch|first|job|newer|image_job USING COVERING INDEX image_attempt)\b/,
	);
	expect(pending).toContain(
		"SEARCH first USING COVERING INDEX image_attempt (batch_id=? AND slot=? AND attempt=?)",
	);
	expect(pending).toContain("SEARCH job USING INDEX image_attempt (batch_id=?)");
	expect(pending).toContain(
		"SEARCH newer USING COVERING INDEX image_attempt (batch_id=? AND slot=? AND attempt>?)",
	);
});

test("a recently stopped dispatch can appear in history before it ever reserves an attempt", async () => {
	const db = await installation();
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,operation,
		terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline,closed_reason,closed_at)
		VALUES('cooldown','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1000},${now + 119000},'cooldown',${now - 900}),
		('terms','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1100},${now + 118900},'terms',${now - 1000}),
		('sent','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1200},${now + 118800},'rejection',${now - 800}),
		('finished','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1300},${now + 118700},'finished',${now - 700}),
		('old','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 700_000},${now - 580_000},'interrupted',${now - 600_000})`),
	);
	await seed(db, [
		{ id: "rejected", state: "rejected", changed: now - 800, dispatch: { id: "sent", slot: 1 } },
	]);
	const { explained, plans } = explainActivity(db);
	const activity = createActivity(
		explained,
		createUploadProgress(),
		async () => () => true,
		() => now,
	);
	expect(await activity.read()).toEqual({
		items: [],
		overflow: 0,
		recent: [
			{
				job: "rejected",
				dispatch: "sent",
				name: "Seedream 5.5",
				phase: "failed",
				time: now - 800,
				position: 1,
				attempt: 1,
			},
			{ dispatch: "cooldown", name: "Seedream 5.5", phase: "stopped", time: now - 900 },
			{ dispatch: "terms", name: "Seedream 5.5", phase: "stopped", time: now - 1000 },
		],
	});
	const recent = plans.find((plan) => plan.includes("image_batch_recent"));
	expect(recent).toContain("SEARCH batch USING INDEX image_batch_recent (closed_at>?)");
	expect(recent).toContain(
		"SEARCH image_job USING INDEX image_job_phase_changed (phase_changed_at>?)",
	);
	expect(recent).toMatch(
		/SEARCH image_job USING (?:COVERING )?INDEX image_attempt \(batch_id=\?\)/,
	);
	expect(recent).toMatch(/SEARCH g USING INDEX \S+ \(job_id=\?\)/);
});

test("active work comes from the jobs and the progress map, with only the listed fields", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
	await seed(db, [
		{
			id: "queued",
			provider: "toapis",
			model: "doubao-seedream-5-5",
			state: "submitting",
			phase: "claimed",
			slots: [1, 2],
			created: now - 9000,
		},
		{
			id: "uploading",
			state: "submitting",
			phase: "uploading",
			slots: [1, 3],
			created: now - 8000,
			changed: now - 100,
		},
		{ id: "editing", state: "submitting", phase: "editing", slots: [1], created: now - 7000 },
		{ id: "plain", state: "submitting", created: now - 6000, changed: null },
		{ id: "tracked", state: "running", model: "unlisted-model", created: now - 5000 },
		{
			id: "clip",
			provider: "toapis",
			state: "waiting",
			model: "seedance-2-5",
			video: true,
			created: now - 4000,
		},
		{ id: "saving", state: "completed", saveAttempt: true, created: now - 3000 },
	]);
	await db.use((c) => c.run(sql`UPDATE image_job SET video_progress=43 WHERE id='clip'`));
	// The first file is stored; the second is in flight.
	await db.use((c) =>
		c.run(sql`UPDATE file_slot SET outcome=CASE position WHEN 1 THEN 'stored' ELSE 'uploading' END
			WHERE job_id='uploading'`),
	);
	const progress = createUploadProgress();
	const sink = progress.start("uploading", { position: 3, total: 400 });
	sink.onSent(120);
	const activity = createActivity(db, progress, providerStore(db).jobReadability, () => now);
	const read = await activity.read();
	const upload = { files: 2, ahead: null } as const;
	const idle = {
		position: null,
		sent: null,
		total: null,
		attempt: null,
		wait: null,
		waitUntil: null,
		confirming: null,
	};
	expect(read).toEqual({
		items: [
			{
				job: "queued",
				provider: "toapis",
				kind: "image",
				name: "Seedream 5.5",
				phase: "queued",
				since: now - 500,
				...upload,
				...idle,
			},
			{
				job: "uploading",
				provider: "poyo",
				kind: "image",
				name: "Seedream 5.5",
				phase: "uploading",
				since: now - 100,
				...upload,
				position: 3,
				sent: 120,
				total: 400,
				attempt: 1,
				wait: null,
				waitUntil: null,
				confirming: false,
			},
			{
				job: "editing",
				provider: "poyo",
				kind: "image",
				name: "Seedream 5.5",
				phase: "submitting",
				since: now - 500,
				files: 1,
				ahead: null,
				...idle,
			},
			{
				job: "plain",
				provider: "poyo",
				kind: "image",
				name: "Seedream 5.5",
				phase: "submitting",
				since: now - 6000,
			},
			{
				job: "tracked",
				provider: "poyo",
				kind: "image",
				name: "unlisted-model",
				phase: "tracking",
				since: now - 500,
			},
			{
				job: "clip",
				provider: "toapis",
				kind: "video",
				name: "Seedance 2.5",
				phase: "tracking",
				progress: 43,
				since: now - 500,
			},
			{
				job: "saving",
				provider: "poyo",
				kind: "image",
				name: "Seedream 5.5",
				phase: "saving",
				since: now - 500,
			},
		],
		overflow: 0,
		recent: [],
	});
	// The body produced, the figure gives way to confirming.
	sink.onSent(400);
	sink.onProduced();
	expect((await activity.read()).items[1]).toMatchObject({ sent: 400, confirming: true });
	const text = JSON.stringify(await activity.read());
	for (const marker of Object.values(markers)) expect(text).not.toContain(marker);
	expect(text).not.toContain("hosted.example.org");
});

test("at most 20 active items with an overflow count, and 20 recent endings from the last 10 minutes", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await seed(db, [
		...Array.from({ length: 22 }, (_, i) => ({
			id: `a${String(i).padStart(2, "0")}`,
			state: "running",
			created: now - 100_000 + i,
		})),
		{ id: "latest", state: "submitting", phase: "claimed", slots: [1] },
		...Array.from({ length: 22 }, (_, i) => ({
			id: `r${String(i).padStart(2, "0")}`,
			state: "failed",
			changed: now - 1000 - i,
		})),
	]);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,operation,
		terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline,closed_reason,closed_at)
		VALUES('stopped','{}','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,${now - 1100},${now + 118900},'cooldown',${now - 900})`),
	);
	const progress = createUploadProgress();
	progress.wait("latest", {
		position: 1,
		total: 1024,
		attempt: 1,
		wait: "window",
		until: now + 5000,
	});
	const activity = createActivity(db, progress, providerStore(db).jobReadability, () => now);
	const read = await activity.read();
	const latest = await imageJobStore(db).get("latest");
	if (!latest) throw new Error("Missing file job.");
	const job = summarizeJob(latest, true, now, null, [
		{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 },
	]);
	expect(activity.uploadFor(job)).toMatchObject({
		job: "latest",
		wait: "window",
		waitUntil: now + 5000,
	});
	expect(read.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual(
		Array.from({ length: 20 }, (_, i) => `a${String(i).padStart(2, "0")}`),
	);
	expect(read.overflow).toBe(3);
	expect(read.recent).toHaveLength(20);
	expect(read.recent[0]).toEqual({
		dispatch: "stopped",
		name: "Seedream 5.5",
		phase: "stopped",
		time: now - 900,
	});
	expect(read.recent[1]).toEqual({
		job: "r00",
		name: "Seedream 5.5",
		phase: "failed",
		time: now - 1000,
	});
	expect(read.recent.at(-1)?.job).toBe("r18");
});

test("recent endings name how each job left active work, at its phase change", async () => {
	const db = await installation();
	await seed(db, [
		// Save published at its phase change; the job completed long before.
		{ id: "saved", state: "completed", created: now - 900_000, changed: now - 1000 },
		// Save's failure is an ending; a Gallery removal is not.
		{ id: "held", state: "completed", saveHold: "failed", changed: now - 2000 },
		{ id: "unsupported", state: "completed", saveHold: "unsupported", changed: now - 2100 },
		{ id: "webm", state: "completed", video: true, saveHold: "webm", changed: now - 2200 },
		{ id: "removed", state: "completed", saveHold: "removed", changed: now - 2500 },
		{ id: "unsaved", state: "completed", changed: now - 3000 },
		{ id: "refused", state: "rejected", changed: now - 4000 },
		{ id: "lost", state: "unknown", changed: now - 5000 },
		{ id: "stopped", state: "rejected", phase: "unsent", slots: [1], changed: now - 6000 },
		{ id: "old", state: "failed", changed: now - 600_001 },
	]);
	await db.use((c) =>
		c.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES('saved','saved','image/png',1,1,1,${"0".repeat(64)},${now - 1000})`),
	);
	const read = await createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	).read();
	expect(read.items).toEqual([]);
	expect(read.recent).toEqual([
		{ job: "saved", name: "Seedream 5.5", phase: "saved", time: now - 1000 },
		{
			job: "held",
			name: "Seedream 5.5",
			phase: "failed",
			saveFailure: "download-failed",
			time: now - 2000,
		},
		{
			job: "unsupported",
			name: "Seedream 5.5",
			phase: "failed",
			saveFailure: "unsupported",
			time: now - 2100,
		},
		{ job: "webm", name: "Seedream 5.5", phase: "failed", saveFailure: "webm", time: now - 2200 },
		{ job: "unsaved", name: "Seedream 5.5", phase: "completed", time: now - 3000 },
		{ job: "refused", name: "Seedream 5.5", phase: "failed", time: now - 4000 },
		{ job: "lost", name: "Seedream 5.5", phase: "uncertain", time: now - 5000 },
		{ job: "stopped", name: "Seedream 5.5", phase: "failed", time: now - 6000 },
	]);
	const jobs = imageJobStore(db);
	for (const ending of read.recent) {
		if (ending.phase === "stopped") continue;
		const job = await jobs.get(ending.job);
		if (!job) throw new Error(`Missing fixture job ${ending.job}`);
		const summary = summarizeJob(job, true, now, ending.phase === "saved" ? "saved" : null);
		if (ending.job === "webm") expect(summary.library).toBe("webm");
		expect(summary.activityEnding).toBe(`${ending.saveFailure ?? ending.phase}:${ending.time}`);
	}
});

test("a completed job is saving while its Save is due, claimed or in backoff, and fails when Save does", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await seed(db, [{ id: "job", state: "completed", created: now - 60_000, changed: now - 30_000 }]);
	const saves = saveIntentStore(db);
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	);
	const saving = { items: [{ job: "job", phase: "saving", since: now - 30_000 }], recent: [] };
	// Due with no claim yet.
	await db.use((c) => c.run(sql`UPDATE image_job SET save_due=${now - 30_000} WHERE id='job'`));
	expect(await activity.read()).toMatchObject(saving);
	// Claimed, then deferred to its backoff after a failed try.
	expect(await saves.claim("job", "first", now - 20_000)).toBeTruthy();
	expect(await activity.read()).toMatchObject(saving);
	expect(await saves.defer("job", "first", now + 30_000, 1)).toBe("done");
	expect(await activity.read()).toMatchObject(saving);
	// The last try fails: Save's hold is the ending, at the time it was recorded.
	await db.use((c) => c.run(sql`UPDATE image_job SET save_due=${now - 10_000} WHERE id='job'`));
	expect(await saves.claim("job", "last", now - 10_000)).toBeTruthy();
	expect(await saves.hold("job", "last", "failed", now - 5000, 3)).toBe("done");
	expect(await activity.read()).toEqual({
		items: [],
		overflow: 0,
		recent: [
			{
				job: "job",
				name: "Seedream 5.5",
				phase: "failed",
				saveFailure: "download-failed",
				time: now - 5000,
			},
		],
	});
});

test("a due Save that AutoSave would skip is not active: paused reads or a replaced key", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await seed(db, [
		{ id: "due", state: "completed", created: now - 9000 },
		{ id: "paused", state: "completed", pause: "authorization", created: now - 8000 },
		// Its links expired: AutoSave claims it to expire or publish what it kept, paused or not.
		{ id: "expiring", state: "completed", pause: "authorization", created: now - 7000 },
		{ id: "backoff", state: "completed", created: now - 6000 },
		{ id: "pausedBackoff", state: "completed", pause: "authorization", created: now - 5000 },
		{
			id: "claimed",
			state: "completed",
			pause: "authorization",
			saveAttempt: true,
			created: now - 4000,
		},
	]);
	await db.use(async (c) => {
		await c.run(
			sql`UPDATE image_job SET save_due=${now - 1000} WHERE state='completed' AND save_attempt IS NULL`,
		);
		await c.run(sql`UPDATE image_job SET expires_at=${now} WHERE id='expiring'`);
		await c.run(
			sql`UPDATE image_job SET save_due=${now + 30_000} WHERE id IN ('backoff','pausedBackoff')`,
		);
	});
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	);
	const jobs = async () =>
		(await activity.read()).items.map((item) => ("dispatch" in item ? item.dispatch : item.job));
	expect(await jobs()).toEqual(["due", "expiring", "backoff", "claimed"]);
	// A replaced key parks every unexpired intent it covered; a live claim stays.
	await providerStore(db).save("poyo", "replacement-key", now, true, 1);
	expect(await jobs()).toEqual(["expiring", "claimed"]);
	expect((await activity.read()).overflow).toBe(0);
});

test("a Save whose key file is missing is not active, nor counted in the overflow", async () => {
	const { db, dir } = await installationIn();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	const due = Array.from({ length: 21 }, (_, i) => ({
		id: `due${String(i).padStart(2, "0")}`,
		state: "completed",
		created: now - 9000 + i,
	}));
	await seed(db, [
		...due,
		// Its links expired: AutoSave claims it to expire or publish what it kept, key or not.
		{ id: "expiring", state: "completed", created: now - 8000 },
		{ id: "claimed", state: "completed", saveAttempt: true, created: now - 7000 },
	]);
	await db.use(async (c) => {
		await c.run(
			sql`UPDATE image_job SET save_due=${now - 1000} WHERE state='completed' AND save_attempt IS NULL`,
		);
		await c.run(sql`UPDATE image_job SET expires_at=${now} WHERE id='expiring'`);
	});
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	);
	const before = await activity.read();
	expect(before.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual(
		due.slice(0, 20).map((row) => row.id),
	);
	expect(before.overflow).toBe(3);
	// The credential row still matches, but AutoSave cannot read the key and skips these intents.
	await unlink(join(dir, providerKeyFilename));
	const after = await activity.read();
	expect(after.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual([
		"expiring",
		"claimed",
	]);
	expect(after.overflow).toBe(0);
});

test("Retry missing positions that publishes nothing leaves an old saved set out of recent", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	// Saved 11 minutes ago, with one position unavailable.
	await seed(db, [
		{ id: "set", state: "completed", created: now - 900_000, changed: now - 660_000 },
	]);
	const set = "set-attempt";
	await db.use(async (c) => {
		await c.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at,
			set_attempt,requested,delivered,profile)
			VALUES('set','saved','image/png',8,8,1,${"a".repeat(64)},${now - 660_000},${set},2,2,'standard')`);
		await c.run(sql`INSERT INTO gallery_member
			(job_id,set_attempt,writing_attempt,position,state,reason,mime,width,height,size,digest)
			VALUES ('set',${set},${set},1,'saved',NULL,'image/png',8,8,1,${"a".repeat(64)}),
				('set',${set},NULL,2,'unavailable','transfer',NULL,NULL,NULL,NULL,NULL)`);
	});
	const saves = saveIntentStore(db);
	let clock = now;
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => clock,
	);
	// The claim is active work from the time it was taken, poll after poll; it never rewrites the
	// set's ending.
	expect(await saves.claimMissing("set", "manual", now - 1000)).toBeTruthy();
	const claimed = { items: [{ job: "set", phase: "saving", since: now - 1000 }], recent: [] };
	expect(await activity.read()).toMatchObject(claimed);
	clock = now + 5000;
	expect(await activity.read()).toMatchObject(claimed);
	clock = now;
	// A cooldown, a paused or failed read, expired links or nothing recovered: no publication.
	expect(await saves.release("set", "manual")).toBe("done");
	expect(await activity.read()).toEqual({ items: [], overflow: 0, recent: [] });
	// A crash cleared at startup publishes nothing either.
	expect(await saves.claimMissing("set", "crashed", now - 500)).toBeTruthy();
	await saves.recoverCrashed(now - 400);
	expect(await activity.read()).toEqual({ items: [], overflow: 0, recent: [] });
});

test("a file job uploads until no file is left, and paused or resting tracking is not active", async () => {
	const db = await installation();
	await seed(db, [
		{ id: "between", state: "submitting", phase: "uploading", slots: [1, 2], created: now - 9000 },
		{ id: "paused", state: "running", pause: "authorization", created: now - 8000 },
		// Its first read span ended 10 s ago: it rests until the next span opens.
		{ id: "resting", state: "running", created: now - 130_000 },
	]);
	// The first file's receipt is in; the second is still to upload.
	await db.use((c) =>
		c.transaction(async (tx) => {
			await tx.run(sql`UPDATE image_job SET file_phase='uploaded' WHERE id='between'`);
			await tx.run(
				sql`UPDATE file_slot SET outcome='stored' WHERE job_id='between' AND position=1`,
			);
		}),
	);
	// The map still holds the first file, its body produced.
	const progress = createUploadProgress();
	progress.start("between", { position: 1, total: 10 }).onProduced();
	const activity = createActivity(db, progress, providerStore(db).jobReadability, () => now);
	expect((await activity.read()).items).toMatchObject([
		{ job: "between", phase: "uploading", position: null, confirming: null },
	]);
	await db.use((c) =>
		c.run(sql`UPDATE file_slot SET outcome='stored' WHERE job_id='between' AND position=2`),
	);
	expect((await activity.read()).items).toMatchObject([{ job: "between", phase: "submitting" }]);
	expect((await activity.read()).overflow).toBe(0);
});

test("a tracked job whose next read falls past its span rests, as Jobs shows it", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	// Each first span closes at created + 120 s, so at `now` 119 s remain.
	await seed(db, [
		{ id: "due", state: "running", created: now - 1000 },
		{ id: "held", state: "running", created: now - 900 },
		{ id: "deferred", state: "running", created: now - 800 },
		{ id: "edge", state: "running", created: now - 700 },
	]);
	// A provider Retry-After holds the next read: within the span, past its close, or right at it.
	await db.use(async (c) => {
		await c.run(sql`UPDATE image_job SET next_read_at=${now + 60_000} WHERE id='held'`);
		await c.run(sql`UPDATE image_job SET next_read_at=${now + 200_000} WHERE id='deferred'`);
		await c.run(sql`UPDATE image_job SET next_read_at=${now - 700 + 120_000} WHERE id='edge'`);
	});
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	);
	const read = await activity.read();
	expect(read.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual([
		"due",
		"held",
	]);
	expect(read.overflow).toBe(0);
	const jobs = imageJobStore(db);
	for (const id of ["due", "held", "deferred", "edge"]) {
		const job = await jobs.get(id);
		if (!job) throw new Error(id);
		expect({ id, tracking: summarizeJob(job, true, now).tracking }).toEqual({
			id,
			tracking: read.items.some((item) => "job" in item && item.job === id)
				? "automatic"
				: "resting",
		});
	}
});

test("a tracked job whose key was replaced is paused, as Jobs shows it, and not counted", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	const tracked = Array.from({ length: 21 }, (_, i) => ({
		id: `tracked${String(i).padStart(2, "0")}`,
		state: "running",
		created: now - 9000 + i,
	}));
	await seed(db, [...tracked, { id: "claimed", state: "completed", saveAttempt: true }]);
	let readability = 0;
	const activity = createActivity(
		db,
		createUploadProgress(),
		() => {
			readability += 1;
			return providerStore(db).jobReadability();
		},
		() => now,
	);
	const before = await activity.read();
	expect(before.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual(
		tracked.slice(0, 20).map((row) => row.id),
	);
	expect(before.overflow).toBe(2);
	expect(readability).toBe(1);
	// The worker records the pause on its next read; Jobs and /activity see it at once.
	await providerStore(db).save("poyo", "replacement-key", now, true, 1);
	const after = await activity.read();
	expect(after.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual([
		"claimed",
	]);
	expect(after.overflow).toBe(0);
	expect(readability).toBe(2);
	const job = await imageJobStore(db).get("tracked00");
	if (!job) throw new Error("tracked00");
	const readable = (await providerStore(db).jobReadability())(job);
	expect(summarizeJob(job, readable, now).tracking).toBe("paused");
});

test("tracked work ends at each provider's retention, and a poll seeks past jobs beyond it", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
	const day = 86_400_000;
	// One millisecond inside retention a read span is open at `now`; at retention reads end.
	const rows = [
		["poyoIn", "poyo", now - 3 * day + 1],
		["poyoOut", "poyo", now - 3 * day],
		["toapisIn", "toapis", now - 30 * day + 1],
		["toapisOut", "toapis", now - 30 * day],
	] as const;
	for (const [id, provider, acknowledged] of rows)
		await db.use((c) =>
			c.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,
				phase_changed_at,poll_deadline,submission_recorded_at,task_id)
				VALUES(${id},'{}',${provider},1,'{}','running','seedream-5.5',${acknowledged},${acknowledged},
				${acknowledged + 120_000},${acknowledged},'task')`),
		);
	const { explained, plans } = explainActivity(db);
	const read = await createActivity(
		explained,
		createUploadProgress(),
		providerStore(explained).jobReadability,
		() => now,
	).read();
	expect(read.items.map((item) => ("dispatch" in item ? item.dispatch : item.job))).toEqual([
		"toapisIn",
		"poyoIn",
	]);
	// Tracked candidates are read per provider from their retention bound, never scanned.
	const tracking = plans.filter((plan) => plan.includes("image_job_tracking"));
	expect(tracking.length).toBeGreaterThan(0);
	for (const plan of tracking)
		expect(
			plan.match(
				/SEARCH image_job USING INDEX image_job_tracking \(provider=\? AND submission_recorded_at>\?\)/g,
			),
		).toHaveLength(2);
	for (const plan of plans)
		expect(plan).not.toMatch(/SCAN image_job USING INDEX image_job_tracking/);
});

test("since and recent times come from phase changes, not from status reads", async () => {
	const db = await installation();
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await seed(db, [
		{ id: "tracked", state: "running", created: now - 90_000, changed: now - 60_000 },
		{ id: "old", state: "failed", created: now - 900_000, changed: now - 700_000 },
		{ id: "ending", state: "running", created: now - 80_000, changed: now - 50_000 },
	]);
	const jobs = imageJobStore(db);
	const read = async (id: string, state: "running" | "failed") => {
		const job = await jobs.get(id);
		if (!job) throw new Error(id);
		await jobs.recordStatus(job, markers.key, now - 10, {
			state,
			completedObservation: false,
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
		});
		await db.use((c) => c.run(sql`UPDATE image_job SET read_token=${markers.key} WHERE id=${id}`));
	};
	// A read that finds the same state changes no phase; a Refresh of an old failure stays old.
	await read("tracked", "running");
	await read("old", "failed");
	await read("ending", "failed");
	const activity = await createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	).read();
	expect(activity.items).toMatchObject([
		{ job: "tracked", phase: "tracking", since: now - 60_000 },
	]);
	expect(activity.recent).toEqual([
		{ job: "ending", name: "Seedream 5.5", phase: "failed", time: now - 10 },
	]);
});

test("an upload's phase starts at its first file and submission at its last receipt", async () => {
	const db = await installation();
	await seed(db, [
		{
			id: "job",
			state: "submitting",
			phase: "claimed",
			slots: [1, 2],
			created: now - 9000,
			changed: null,
		},
	]);
	const start = (position: number, time: number) =>
		db.use((c) => c.transaction((tx) => startFileUpload(tx, "job", "runtime", position, time)));
	const files = fileAttemptStore(db, "runtime");
	const activity = createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	);
	const since = async () => (await activity.read()).items[0];
	expect(await since()).toMatchObject({ phase: "queued", since: now - 9000 });
	// A send that never left undoes its start.
	expect(await start(1, now - 8000)).toBe(true);
	await db.use((c) => c.transaction((tx) => undoFileUpload(tx, "job", "runtime", 1, now - 8000)));
	expect(await since()).toMatchObject({ phase: "queued", since: now - 9000 });
	expect(await start(1, now - 7000)).toBe(true);
	expect(await files.stored("job", 1, now - 6000)).toBe(true);
	expect(await start(2, now - 5000)).toBe(true);
	expect(await since()).toMatchObject({ phase: "uploading", since: now - 7000 });
	expect(await files.stored("job", 2, now - 4000)).toBe(true);
	expect(await since()).toMatchObject({ phase: "submitting", since: now - 4000 });
});

test("the next file never shows the previous file's progress", async () => {
	const db = await installation();
	await seed(db, [{ id: "job", state: "submitting", phase: "claimed", slots: [1, 2] }]);
	const files = fileAttemptStore(db, "runtime");
	const progress = createUploadProgress();
	const activity = createActivity(db, progress, providerStore(db).jobReadability, () => now);
	const start = (position: number) =>
		db.use((c) => c.transaction((tx) => startFileUpload(tx, "job", "runtime", position, now)));
	progress.wait("job", { position: 1, total: 10, attempt: 1, wait: "backoff", until: now + 2000 });
	expect((await activity.read()).items).toMatchObject([
		{ phase: "queued", position: 1, wait: "backoff", waitUntil: now + 2000 },
	]);
	expect(await start(1)).toBe(true);
	const first = progress.start("job", { position: 1, total: 10 });
	first.onSent(10);
	first.onProduced();
	expect(await files.stored("job", 1, now)).toBe(true);
	expect((await activity.read()).items).toMatchObject([
		{ phase: "uploading", position: null, sent: null, confirming: null, wait: null },
	]);
	progress.wait("job", { position: 2, total: 20, attempt: 1, wait: "hold", until: now + 1000 });
	expect((await activity.read()).items).toMatchObject([
		{ phase: "uploading", position: 2, wait: "hold", waitUntil: now + 1000, confirming: false },
	]);
	// The second file's marker commits before its transfer reports.
	progress.clear("job");
	expect(await start(2)).toBe(true);
	expect((await activity.read()).items).toMatchObject([
		{ phase: "uploading", position: null, sent: null, confirming: null },
	]);
	progress.start("job", { position: 2, total: 20 }).onSent(5);
	expect((await activity.read()).items).toMatchObject([
		{ phase: "uploading", position: 2, sent: 5, total: 20, confirming: false },
	]);
});
