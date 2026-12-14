import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { claimDraftMember, stopDraftMember } from "../../db/draft-batch";
import {
	endDraftUpload,
	grantDraftCopy,
	startDraftHandoff,
	startDraftUpload,
} from "../../db/draft-copy";
import {
	type Installation,
	type InstallationTransaction,
	openInstallation,
} from "../../db/installation";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { setCaptureStore } from "../../db/set-capture";
import { createActivity } from "../activity/activity";
import { createUploadProgress } from "../file-edit/upload-progress";
import { createJobTracking } from "./tracking";

let db: Installation;
beforeEach(async () => {
	db = await openInstallation(await createOwnerDirectory());
});
afterEach(async () => {
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});
const write = <T>(fn: (tx: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(fn));
const now = 1000;
const jobs = () => createJobTracking(db, providerStore(db), { now: () => now });
const key = { batch: "batch", file: 2, copy: 1 };
async function claim(job: string, batch = "batch", share = false, provider = "poyo") {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
 VALUES (${job},'private',${provider},1,'{"status":"known","perRequest":"3.1"}','submitting','fixture',10,'waiting','runtime',4)`);
		await claimDraftMember(
			tx,
			"runtime",
			job,
			batch,
			[2, 4].map((position) => ({ position, file: 2, copy: 1, transfer: share ? null : "first" })),
			() => 10,
		);
	});
}

test("the line counts outstanding copies per provider, once across repeated positions and sharers", async () => {
	await claim("a");
	await claim("b", "batch", true);
	await claim("c", "other");
	await claim("d", "separate", false, "toapis");
	const waiting = async () =>
		Object.fromEntries((await jobs().history()).jobs.map((j) => [j.id, j.ahead]));
	expect(await waiting()).toEqual({ a: 0, b: 0, c: 1, d: 0 });
	await write((tx) => grantDraftCopy(tx, "runtime", key, 20));
	expect(await waiting()).toEqual({ a: undefined, b: undefined, c: 1, d: 0 });
	const strip = await createActivity(
		db,
		createUploadProgress(),
		providerStore(db).jobReadability,
		() => now,
	).read();
	expect(strip.items.find((item) => "batch" in item && item.batch === "other")).toMatchObject({
		ahead: 1,
		phase: "queued",
		file: 2,
		copy: 1,
	});
	expect(strip.items.find((item) => "batch" in item && item.batch === "separate")).toMatchObject({
		ahead: 0,
	});
});

test("shared progress follows the grant, keeping a stopped member's own outcome and wallet", async () => {
	await claim("a");
	await claim("b");
	await claim("c", "batch", true);
	await write((tx) => stopDraftMember(tx, "runtime", "a", "cancelled", 15));
	expect(await write((tx) => grantDraftCopy(tx, "runtime", key, 20))).toBe("b");
	const attempt = await write((tx) => startDraftUpload(tx, "runtime", key, 25));
	if (!attempt) throw Error("missing attempt");
	const progress = createUploadProgress();
	progress.start("b", { position: 2, total: 100 }).onSent(39);
	const activity = createActivity(db, progress, providerStore(db).jobReadability, () => now);
	const history = await jobs().history();
	const waiter = history.jobs.find((j) => j.id === "c");
	if (!waiter) throw Error("missing waiter");
	expect(waiter.file?.slots).toMatchObject([
		{
			position: 2,
			outcome: "uploading",
			assignment: { positions: [2, 4], copy: 1, grantedTo: "b", used: false },
		},
	]);
	expect(activity.uploadFor(waiter)).toMatchObject({
		job: "c",
		phase: "uploading",
		position: 2,
		files: 1,
		sent: 39,
		copy: 1,
	});
	await write((tx) => endDraftUpload(tx, "runtime", attempt, "retry", 30));
	const retry = await write((tx) => startDraftUpload(tx, "runtime", key, 35));
	if (!retry) throw Error("missing retry");
	await write((tx) => endDraftUpload(tx, "runtime", retry, "stored", 40));
	await write((tx) => startDraftHandoff(tx, "runtime", "c", 45));
	const settled = (await jobs().history()).jobs;
	expect(settled.find((j) => j.id === "a")).toMatchObject({ filePhase: "unsent", wallet: null });
	expect(settled.find((j) => j.id === "c")).toMatchObject({
		filePhase: "editing",
		wallet: { reason: "upload-uncertain" },
		file: {
			slots: [
				{
					position: 2,
					outcome: "stored",
					attempts: 2,
					uncertain: 1,
					assignment: { copy: 1, retriesUsed: 1, used: true },
				},
			],
		},
	});
});

test("Activity limits groups before member figures and never reads the stopped grant owner as a live job", async () => {
	await claim("a");
	await claim("b", "batch", true);
	await write((tx) => grantDraftCopy(tx, "runtime", key, 20));
	await write((tx) => startDraftUpload(tx, "runtime", key, 25));
	await write((tx) => stopDraftMember(tx, "runtime", "a", "interrupted", 30));
	const progress = createUploadProgress();
	progress.start("a", { position: 2, total: 100 }).onSent(51);
	await write(async (tx) => {
		for (let i = 1; i <= 45; i++) {
			const id = `video${i}`;
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,video_terms,video_progress,submission_recorded_at)
 VALUES(${id},'private','poyo',1,'{}','running','fixture',${i + 10},'private','private',${i},100)`);
			if (i <= 23)
				await tx.run(
					sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live,handoff_at) VALUES(${id},'videos',${i},'private',0,10)`,
				);
		}
	});
	const activity = createActivity(
		db,
		progress,
		async () => () => true,
		() => now,
	);
	const result = await activity.read();
	expect(result.items).toHaveLength(20);
	expect(result.overflow).toBe(4);
	expect(result.items[0]).toMatchObject({
		job: "b",
		batch: "batch",
		href: "/jobs/batch/batch",
		files: 1,
		copy: 1,
		sent: 51,
		phase: "uploading",
		members: [{ job: "b", position: 2, phase: "queued" }],
	});
	expect(result.items[1]).toMatchObject({ batch: "videos", counts: { tracking: 23 } });
	if (!("batch" in result.items[1])) throw Error("missing group");
	expect(result.items[1]?.members).toHaveLength(20);
	expect(result.items[1]?.members?.at(-1)).toMatchObject({
		position: 20,
		job: "video20",
		progress: 20,
	});
	expect(JSON.stringify(result)).not.toContain("private");
});

test("job navigation and copy-use pages follow claim order with full totals", async () => {
	await claim("first");
	await write(async (tx) => {
		for (let position = 2; position <= 23; position++) {
			const id = `member${position}`;
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
 VALUES (${id},'private','poyo',1,'{}','rejected','fixture',10,'unsent','runtime',4)`);
			await tx.run(
				sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live) VALUES(${id},'batch',${position},'runtime',0)`,
			);
			for (const slot of [2, 4])
				await tx.run(
					sql`INSERT INTO draft_slot(batch_id,member,position,file,copy,authorized) VALUES('batch',${position},${slot},2,1,0)`,
				);
		}
	});
	const reader = jobs();
	const first = await reader.batch("batch");
	expect(first?.members).toHaveLength(20);
	expect(first?.nextMember).toBe(20);
	expect(first?.total).toBe(23);
	expect(first?.copies).toMatchObject([
		{ file: 2, copy: 1, outcome: "reserved", positions: [2, 4], assigned: 23, used: 0 },
	]);
	expect((await reader.batch("batch", { membersAfter: 20 }))?.members.map((m) => m.job.id)).toEqual(
		["member21", "member22", "member23"],
	);
	const uses = await reader.copyUses(key);
	expect(uses?.members).toHaveLength(20);
	expect(uses?.assigned).toBe(23);
	expect((await reader.copyUses(key, 20))?.members.map((m) => m.position)).toEqual([21, 22, 23]);
	const job = await reader.detail("member20");
	expect(job?.draft).toEqual({
		batch: "batch",
		total: 23,
		position: 20,
		previous: "member19",
		next: "member21",
	});
	expect(job?.job.file?.slots).toHaveLength(1);
	expect(await reader.detail("absent")).toBeNull();
	expect(await reader.batch("absent")).toBeNull();
	expect(await reader.copyUses({ ...key, copy: 10 })).toBeNull();
});

test("overview filters before paging tied starts and separates Seedream requests from drafts", async () => {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,operation,terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline)
 VALUES('dispatch','private','poyo',1,'{}','seedream-5.5','generate','terms','v1',0,2,0,10,120010)`);
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,batch_id,slot,attempt,task_id)
 VALUES('attempt','private','poyo',1,'{}','failed','seedream-5.5',10,'dispatch',1,1,'task')`);
		for (let i = 1; i <= 21; i++) {
			const id = `single${String(i).padStart(2, "0")}`;
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
 VALUES(${id},'private','poyo',1,'{}',${i === 21 ? "failed" : "submitting"},'fixture',10)`);
		}
		for (let i = 1; i <= 24; i++) {
			const id = `m${i}`;
			const state = i === 24 ? "failed" : "completed";
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,billing)
 VALUES(${id},'private','poyo',1,'{"status":"known","perRequest":"3.1"}',${state},'fixture',${i === 1 ? 10 : 50},${id},${i === 1 ? '{"status":"reported","credits":"0.123456789"}' : null})`);
			await tx.run(
				sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live,handoff_at) VALUES(${id},'batch',${i},'runtime',0,10)`,
			);
			if (i <= 23)
				await tx.run(
					sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES(${id},'saved','image/png',1,1,1,'private',10)`,
				);
		}
	});
	const reader = jobs();
	const first = await reader.overview();
	expect(first.total).toBe(23);
	expect(first.items).toHaveLength(20);
	const second = await reader.overview({ after: first.next });
	expect(second.items).toHaveLength(3);
	expect(second.total).toBe(23);
	expect(second.next).toBeNull();
	const all = [...first.items, ...second.items];
	expect(new Set(all.map((item) => item.id)).size).toBe(23);
	expect(all.map((item) => item.id)).toEqual(all.map((item) => item.id).sort());
	expect(all.find((item) => item.id === "dispatch")).toMatchObject({
		type: "dispatch",
		href: "/jobs#job-dispatch",
		dispatch: { counts: { failed: 1, pending: 1 } },
	});
	const batch = all.find((item) => item.id === "batch");
	expect(batch).toMatchObject({
		type: "draft",
		total: 24,
		href: "/jobs/batch/batch",
		counts: { saved: 23, failed: 1 },
		cost: {
			reported: "0.123456789",
			estimate: "71.3",
			credits: "71.423456789",
			basis: "part-estimate",
		},
	});
	expect(batch?.thumbnails).toHaveLength(4);
	expect(JSON.stringify(all)).not.toContain("private");
	expect((await reader.overview({ filter: "attention" })).items.map((item) => item.id)).toEqual([
		"batch",
		"dispatch",
		"single21",
	]);
	const active = await reader.overview({ filter: "active" });
	expect(active.total).toBe(21);
	expect((await reader.overview({ filter: "active", after: active.next })).items).toHaveLength(1);
	expect((await reader.overview({ filter: "saved" })).items.map((item) => item.id)).toEqual([
		"batch",
	]);
	// Bury the dispatch beyond the first page, among starts tied to the millisecond.
	await write((tx) =>
		tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			SELECT 'newer-' || id,'private','poyo',1,'{}','failed','fixture',11
			FROM image_job WHERE id LIKE 'single%'`),
	);
	expect((await reader.overview()).items.some((item) => item.id === "dispatch")).toBe(false);
	const at = await reader.dispatchAnchor("attempt");
	expect(at).toEqual({ started: 10, id: "dispatch" });
	expect(await reader.dispatchAnchor("dispatch")).toEqual(at);
	expect(await reader.dispatchAnchor("m24")).toBeUndefined();
	if (!at) throw Error("Missing dispatch anchor.");
	const anchored = await reader.overview({ at });
	expect(anchored.items[0]).toMatchObject({
		id: "dispatch",
		dispatch: { requests: [{ attempts: [{ id: "attempt" }] }, { attempts: [] }] },
	});
	expect(anchored.items).toHaveLength(20);
	expect(anchored.next).toEqual({ started: 10, id: "single19" });
});

test("numbered replacements page independently, and an earlier stop never adopts the replacement's progress", async () => {
	await claim("a", "batch", false, "toapis");
	await claim("b", "batch", true, "toapis");
	await write(async (tx) => {
		await grantDraftCopy(tx, "runtime", key, 20);
		const attempt = await startDraftUpload(tx, "runtime", key, 21);
		if (!attempt) throw Error("missing attempt");
		await endDraftUpload(tx, "runtime", attempt, "unknown", 30);
		for (const job of ["a", "b"])
			await stopDraftMember(
				tx,
				"runtime",
				job,
				{ reason: "interrupted", phase: "upload-unknown", file: 2 },
				30,
			);
		for (let copy = 2; copy <= 21; copy++) {
			const job = `replacement${copy}`;
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
 VALUES (${job},'private','toapis',1,'{}','submitting','fixture',40,'waiting','runtime',4)`);
			await claimDraftMember(
				tx,
				"runtime",
				job,
				"batch",
				[2, 4].map((position) => ({
					position,
					file: 2,
					copy,
					transfer: copy === 2 ? "failed" : "cancelled",
				})),
				() => 40,
			);
			if (copy !== 21) {
				await stopDraftMember(tx, "runtime", job, "cancelled", 45);
				await tx.run(
					sql`UPDATE draft_copy SET outcome='cancelled',settled_at=45 WHERE batch_id='batch' AND file=2 AND copy=${copy}`,
				);
				await tx.run(sql`UPDATE draft_member SET live=0 WHERE job_id=${job}`);
			}
		}
		const next = { ...key, copy: 21 };
		await grantDraftCopy(tx, "runtime", next, 50);
		await startDraftUpload(tx, "runtime", next, 51);
	});
	const progress = createUploadProgress();
	progress.start("replacement21", { position: 2, total: 100 }).onSent(62);
	const reader = jobs();
	const activity = createActivity(
		db,
		progress,
		async () => () => true,
		() => now,
	);
	const old = await reader.detail("a");
	if (!old) throw Error("missing history");
	expect(old.job.file?.slots).toMatchObject([
		{ outcome: "unknown", uncertain: 1, assignment: { copy: 1 } },
	]);
	expect(activity.uploadFor(old.job)).toBeUndefined();
	const current = await activity.read();
	expect(current.items).toMatchObject([{ batch: "batch", copy: 21, sent: 62 }]);
	expect(current.recentUploads?.filter((c) => c.copy === 1)).toMatchObject([
		{ batch: "batch", file: 2, copy: 1, outcome: "unknown", time: 30 },
	]);
	const first = await reader.batch("batch");
	expect(first?.copies).toHaveLength(20);
	expect(first?.totalCopies).toBe(21);
	expect(first?.nextCopy).toEqual({ file: 2, copy: 20 });
	expect(first?.cost).toMatchObject({ unknownUploads: 2, subtotal: true });
	expect(
		(await reader.batch("batch", { copiesAfter: { file: 2, copy: 20 } }))?.copies,
	).toMatchObject([{ file: 2, copy: 21, replacement: "cancelled" }]);
});

test("history reports settled video credits without USD and keeps incomplete image amounts unknown", async () => {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,video_terms,billing)
			VALUES ('clip','private','toapis',1,'{"status":"known","perRequest":"3"}','completed','happywan',10,'task','["private terms"]','{"status":"settled","credits":"5.001","usd":null}'),
			('image','private','toapis',1,'{"status":"unknown"}','completed','fixture',10,'other',NULL,'{"status":"settled","credits":"7","usd":null}')`);
	});
	const reader = jobs();
	expect((await reader.detail("clip"))?.job.billing).toEqual({
		status: "settled",
		credits: "5.001",
		usd: null,
	});
	const { items } = await reader.overview();
	expect(JSON.stringify(items)).not.toContain("private terms");
	expect(items.find(({ id }) => id === "clip")?.cost).toMatchObject({
		credits: "5.001",
		reported: "5.001",
		estimate: null,
		basis: "reported",
		unknown: 0,
		subtotal: false,
	});
	expect(items.find(({ id }) => id === "image")?.cost).toMatchObject({
		credits: null,
		reported: null,
		unknown: 1,
		subtotal: true,
	});
});

test("a draft keeps credits after a USD-only update and leaves incomplete refunds unknown", async () => {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,video_terms,billing)
			VALUES ('a','private','toapis',1,'{}','completed','happywan',10,'same','[]','{"status":"settled","credits":"5","usd":null}'),
			('b','private','toapis',1,'{}','completed','happywan',11,'same','[]','{"status":"settled","credits":null,"usd":"0.025"}'),
			('c','private','toapis',1,'{}','failed','happywan',12,'other','[]','{"status":"refunded","credits":"0","usd":null}')`);
		await tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live)
			VALUES ('a','batch',1,'runtime',0),('b','batch',2,'runtime',0),('c','batch',3,'runtime',0)`);
	});
	const reader = jobs();
	const [item] = (await reader.overview()).items;
	expect(item.cost).toMatchObject({
		credits: "5",
		reported: "5",
		estimate: null,
		unknown: 1,
		subtotal: true,
	});
	expect((await reader.batch("batch"))?.cost).toEqual(item.cost);
});

test("cost keeps unknown totals and exact evidence separate from wallet movements and duplicate tasks", async () => {
	await write(async (tx) => {
		for (const [index, billing] of [
			'{"status":"settled","credits":"1.45000000003","usd":"0.02"}',
			'{"status":"pending"}',
			null,
			null,
		].entries()) {
			const id = `member${index}`;
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,billing,wallet_before,wallet_after)
 VALUES(${id},'private','toapis',1,'{"status":"unknown"}',${index === 3 ? "unknown" : "completed"},'fixture',15,${index === 3 ? null : index === 2 ? "other" : "same"},${billing},'100','0')`);
			await tx.run(
				sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live,handoff_at) VALUES(${id},'batch',${index + 1},'runtime',0,10)`,
			);
		}
	});
	const reader = jobs();
	const batch = await reader.batch("batch");
	expect(batch?.cost).toMatchObject({
		credits: "1.45000000003",
		estimate: null,
		reported: "1.45000000003",
		unknown: 2,
		subtotal: true,
	});
	if (!batch) throw Error("Missing batch.");
	expect((await reader.overview()).items[0]?.cost).toEqual(batch.cost);
});

test("a single member links to its job and leaves no stale figure after the retry marker changes", async () => {
	await claim("first");
	await write((tx) => grantDraftCopy(tx, "runtime", key, 20));
	const attempt = await write((tx) => startDraftUpload(tx, "runtime", key, 25));
	if (!attempt) throw Error("missing attempt");
	const progress = createUploadProgress();
	progress.start("first", { position: 2, total: 100 }).onSent(51);
	await write((tx) => endDraftUpload(tx, "runtime", attempt, "retry", 30));
	await write((tx) => startDraftUpload(tx, "runtime", key, 35));
	const activity = createActivity(
		db,
		progress,
		async () => () => true,
		() => now,
	);
	const reader = jobs();
	const detail = await reader.detail("first");
	if (!detail) throw Error("missing job");
	expect(activity.uploadFor(detail.job)).toBeUndefined();
	expect(detail.job.file?.slots[0]?.label).toBe("references 2 and 4");
	expect((await activity.read()).items[0]).toMatchObject({
		href: "/jobs/first",
		sent: null,
		copy: 1,
	});
	expect((await reader.overview()).items[0]).toMatchObject({
		href: "/jobs/first",
		anchor: detail.job,
	});
});

test("a waiting Save with an unreadable current revision needs attention in both the group and detail", async () => {
	await write(async (tx) => {
		await tx.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=0 WHERE provider='toapis'`,
		);
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,save_due)
 VALUES('save','fixture','toapis',1,'{}','completed','fixture',10,'task',20)`);
	});
	const reader = jobs();
	expect((await reader.detail("save"))?.job.library).toBe("needs-key");
	expect((await reader.overview({ filter: "active" })).total).toBe(0);
	expect((await reader.overview({ filter: "attention" })).items[0]?.counts.paused).toBe(1);
});

test("a rejected ToAPIs submission leaves a subtotal but an unsent job adds no charge", async () => {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,billing,skipped)
			VALUES ('paid','private','toapis',1,'{}','completed','fixture',10,'task','{"status":"settled","credits":"1.45","usd":"0.02"}',NULL),
			('refused','private','toapis',1,'{"status":"known","perRequest":"3"}','rejected','fixture',20,NULL,NULL,NULL),
			('stopped','private','toapis',1,'{}','rejected','fixture',30,NULL,NULL,'cooldown')`);
		await tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live)
			VALUES ('paid','batch',1,'runtime',0),('refused','batch',2,'runtime',0),('stopped','batch',3,'runtime',0)`);
	});
	const reader = jobs();
	const [item] = (await reader.overview()).items;
	expect(item).toMatchObject({
		total: 3,
		counts: { completed: 1, rejected: 1, unsent: 1 },
		cost: { reported: "1.45", estimate: null, unknown: 1, subtotal: true },
	});
	expect((await reader.batch("batch"))?.cost).toEqual(item.cost);
});

test("grouped history rests until the first automatic read and stops polling manual jobs", async () => {
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,submission_recorded_at,poll_deadline)
			VALUES('rest','private','poyo',1,'{}','waiting','fixture',10,'rest',20,300020),
			('manual','private','poyo',1,'{}','running','fixture',10,'manual',20,NULL)`);
		await tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live,handoff_at)
			VALUES('rest','group',1,'runtime',0,10),('manual','group',2,'runtime',0,10)`);
	});
	const at = (time: number) => createJobTracking(db, providerStore(db), { now: () => time });
	const resting = { counts: { tracking: 0, resting: 1, manual: 1 }, checksResumeAt: 600020 };
	expect((await at(400000).overview()).items[0]).toMatchObject(resting);
	expect(await at(400000).batch("group")).toMatchObject(resting);
	expect((await at(600020).overview({ filter: "active" })).items[0]).toMatchObject({
		counts: { tracking: 1, resting: 0, manual: 1 },
		checksResumeAt: null,
	});
	expect((await at(4 * 86_400_000).overview()).items[0]).toMatchObject({
		counts: { tracking: 0, resting: 0, manual: 2 },
		checksResumeAt: null,
	});
});

test("an expired result still under local verification stays active without a key", async () => {
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,expires_at)
		 VALUES('capture','local','poyo',1,'{}','completed','fixture',10,'task',20)`);
		await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
		 VALUES('capture',1,${"a".repeat(32)},${crypto.randomUUID()},'image',100,'0/0/0',${"b".repeat(64)},'pending',1,0)`);
	});
	const reader = jobs();
	expect((await reader.detail("capture"))?.job.library).toBe("saving");
	const active = await reader.overview({ filter: "active" });
	expect(active.items[0]).toMatchObject({ verifying: true, counts: { saved: 1 } });
	expect((await reader.overview({ filter: "attention" })).total).toBe(0);
});

test.each(["expiry", "key removal", "local key loss", "retry cancellation"])(
	"a set awaiting retry switches to local verification on %s",
	async (reason) => {
		const keys = providerStore(db);
		await keys.save("poyo", "fixture-key", now, false, 0);
		const expires = reason === "expiry" ? now + 1 : null;
		const work = JSON.stringify({
			captureSet: crypto.randomUUID(),
			reasons: ["transfer", "transfer"],
		});
		await write((tx) =>
			tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,expires_at,save_due,save_outcome)
			 VALUES('capture','local','poyo',1,'{}','completed','fixture',10,'task',${expires},${now + 5000},${work})`),
		);
		const worker = setCaptureStore(db);
		expect(await worker.pending(now, await keys.jobReadability())).toHaveLength(0);
		expect((await jobs().overview({ filter: "active" })).items[0]?.verifying).toBeUndefined();
		expect((await jobs().detail("capture"))?.job.library).toBe("waiting");

		if (reason === "key removal") await keys.remove("poyo");
		if (reason === "local key loss") await rm(join(db.directory, providerKeyFilename));
		if (reason === "retry cancellation")
			await write((tx) => tx.run(sql`UPDATE image_job SET save_due=NULL WHERE id='capture'`));
		const at = reason === "expiry" ? now + 1 : now;
		expect((await worker.pending(at, await keys.jobReadability())).map((job) => job.id)).toEqual([
			"capture",
		]);
		const reader = createJobTracking(db, keys, { now: () => at });
		const active = await reader.overview({ filter: "active" });
		expect(active.items[0]).toMatchObject({ verifying: true, counts: { saving: 1 } });
		expect((await reader.detail("capture"))?.job.library).toBe("saving");
		expect((await reader.overview({ filter: "attention" })).total).toBe(0);
	},
);
