// Upgrade replay for status-check cycles (G13e). G13e adds no migration, so an installation at
// `currentSchema` holds every job kind exactly as the release before it recorded them, legacy
// 120 s image deadlines included. After a restart, `resume()` recomputes each job's cycle from its
// stored values with no rewrite. Every provider response is an offline fixture.
import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { fileAttemptStore } from "../../db/file-attempt";
import { cycleSpan, type ImageJob, imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { currentSchema, schemaFingerprint } from "../../db/recovery-schema";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { cycleAt } from "../../db/status-cycle";
import type { CheckFetch } from "../../providers/connection-check";
import { createJobTracking } from "./tracking";

const acknowledged = 1_800_000_000_000;
const claimed = acknowledged - 2_000;
const day = 86_400_000;
const legacy = 120_000;

/** Every job kind an installation holds before G13e, each image on its legacy 120 s window. */
async function seed(run: (statement: ReturnType<typeof sql>) => Promise<unknown>) {
	const image = (id: string, provider: string, model: string, state: string, ack: number) =>
		run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,dispatch_started_at,
				submission_recorded_at,task_id,next_read_at,poll_deadline)
			VALUES (${id},${`${id}-binding`},${provider},1,'{}',${state},${model},'text-to-image',${ack - 2_000},${ack - 2_000},
				${ack},${`${id}-task`},${ack + 5_000},${ack + legacy})`);
	await image("poyo-waiting", "poyo", "flux-dev", "waiting", acknowledged);
	await image("toapis-waiting", "toapis", "doubao-seedream-5-5", "waiting", acknowledged);
	await image("toapis-2-days", "toapis", "doubao-seedream-5-5", "running", acknowledged - 2 * day);
	await image("poyo-4-days", "poyo", "flux-dev", "running", acknowledged - 4 * day);
	await image("completed", "poyo", "seedream-5.5", "completed", acknowledged);
	await image("failed", "toapis", "doubao-seedream-5-5", "failed", acknowledged);
	await image("null-deadline", "toapis", "doubao-seedream-5-5", "waiting", acknowledged);
	await run(sql`UPDATE image_job SET poll_deadline=NULL WHERE id='null-deadline'`);
	// A file edit stopped mid-upload, with its slots.
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,file_owner,file_phase,wallet_open,file_references,contract)
		VALUES ('file-uploading','file-binding','poyo',1,'{}','submitting','minimax-h3-image','reference-image-edit',
			${claimed},${claimed + legacy},'old','uploading',1,3,'{"v":1}')`);
	await run(
		sql`INSERT INTO file_slot(job_id,position,outcome) VALUES ('file-uploading',1,'stored'),('file-uploading',3,'uploading')`,
	);
	// A ToAPIs video with its own deadline, an acknowledged Poyo.ai video without one, and a
	// local-frame Poyo.ai video (G8c) recorded through its file phase.
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,submission_recorded_at,task_id,next_read_at,
			poll_deadline,business_id,video_poll_deadline,save_seconds,video_terms)
		VALUES ('video-toapis','video-toapis-binding','toapis',1,'{}','running','seedance-2-5','text-to-video',${claimed},
			${acknowledged},'video-toapis-task',${acknowledged + 5_000},${acknowledged + legacy},'siluet-1',${acknowledged + 600_000},30,'[]')`);
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,submission_recorded_at,task_id,next_read_at,
			poll_deadline,video_terms,save_seconds)
		VALUES ('video-poyo','video-poyo-binding','poyo',1,'{}','waiting','h3-max','text-to-video',${claimed},
			${acknowledged},'video-poyo-task',${acknowledged + 5_000},${acknowledged + legacy},'[]',15)`);
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,dispatch_started_at,submission_recorded_at,task_id,
			next_read_at,poll_deadline,video_terms,save_seconds,file_owner,file_phase,file_references)
		VALUES ('video-frames','video-frames-binding','poyo',1,'{}','waiting','h3-max','first-and-last-frame-to-video',${claimed},
			${claimed},${acknowledged},'video-frames-task',${acknowledged + 5_000},${acknowledged + legacy},'[]',15,'old','edit-recorded',2)`);
	await run(
		sql`INSERT INTO file_slot(job_id,position,outcome) VALUES ('video-frames',1,'stored'),('video-frames',2,'stored')`,
	);
	// An uncertain ToAPIs video claim: no task ID, only its correlation ID.
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,dispatch_started_at,poll_deadline,business_id,video_terms,save_seconds)
		VALUES ('video-unknown','video-unknown-binding','toapis',1,'{}','unknown','seedance-2-5','text-to-video',${claimed},
			${claimed},${claimed + legacy},'siluet-2','[]',30)`);
	// A two-request batch: one completed attempt, one still submitting.
	await run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
		terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
		VALUES ('batch','batch-binding','poyo',1,'{}',0,'seedream-5.5','generate','terms','batch-terms-v1',2,1,${claimed},${claimed + legacy})`);
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,batch_id,slot,attempt,task_id,submission_recorded_at)
		VALUES ('batch-1','batch-1-binding','poyo',1,'{}','completed','seedream-5.5',${claimed},${acknowledged + legacy},'batch',1,1,'batch-1-task',${acknowledged}),
		('batch-2','batch-2-binding','poyo',1,'{}','submitting','seedream-5.5',${claimed},${claimed + legacy},'batch',2,1,NULL,NULL)`);
}

/** A running status for each reader, naming the task the URL asks for. */
const running: CheckFetch = async (url) => {
	const task = decodeURIComponent(url.split("/").at(-1) ?? "");
	if (url.startsWith("https://api.poyo.ai/"))
		return Response.json({ code: 200, data: { task_id: task, status: "running" } });
	if (url.includes("/videos/"))
		return Response.json({
			id: task,
			object: "generation.task",
			model: "seedance-2-5",
			status: "in_progress",
		});
	return Response.json({ id: task, status: "in_progress" });
};

test("after an upgrade, legacy and in-flight jobs read only in open spans; ended, terminal and uncertain jobs make no automatic read", async () => {
	const directory = await createOwnerDirectory();
	try {
		const before = await openRuntimeInstallation(directory);
		try {
			expect(await before.use((db) => schemaFingerprint(db))).toBe(currentSchema);
			await before.use((db) => seed((statement) => db.run(statement)));
		} finally {
			await before.close();
		}
		const installation = await openRuntimeInstallation(directory);
		let now = acknowledged + 130_000;
		const reads: { task: string; at: number }[] = [];
		let posts = 0;
		const timers: { read: () => Promise<void>; at: number; live: boolean }[] = [];
		const tracker = createJobTracking(installation, providerStore(installation), {
			fetch: async (url, init) => {
				if (init.method === "POST") posts++;
				else reads.push({ task: decodeURIComponent(url.split("/").at(-1) ?? ""), at: now });
				return running(url, init);
			},
			now: () => now,
			random: () => 0,
			scheduleRead: (read, delay) => {
				const timer = { read, at: now + delay, live: true };
				timers.push(timer);
				return () => {
					timer.live = false;
				};
			},
		});
		/** Fire each live timer in time order until `end`, as a running server would. */
		async function runUntil(end: number) {
			for (let fired = 0; fired < 20_000; fired++) {
				const next = timers.filter((timer) => timer.live).sort((a, b) => a.at - b.at)[0];
				if (!next || next.at > end) {
					now = end;
					return;
				}
				next.live = false;
				now = Math.max(now, next.at);
				await next.read();
			}
			throw new Error("The replay did not settle.");
		}
		try {
			const credentials = providerStore(installation);
			await credentials.save("poyo", "fixture-key", now, true, 0);
			await credentials.save("toapis", "fixture-key", now, true, 0, false, ["doubao-seedream-5-5"]);
			const seeded = await installation.use((db) =>
				db.all<ImageJob>(sql`SELECT * FROM image_job ORDER BY id`),
			);
			const byTask = new Map(seeded.map((job) => [job.task_id, job]));
			await fileAttemptStore(installation, "next").recover(now);
			await tracker.resume();
			const summary = async (id: string) => (await tracker.list()).find((job) => job.id === id);

			// Legacy images rest in their first pause; in-flight videos are in their first span.
			for (const id of ["poyo-waiting", "toapis-waiting"])
				expect(await summary(id)).toMatchObject({
					tracking: "resting",
					checksResumeAt: acknowledged + legacy + 300_000,
					canRefresh: true,
				});
			expect(["automatic", "resting"]).toContain(
				(await summary("toapis-2-days"))?.tracking ?? "missing",
			);
			for (const id of ["video-toapis", "video-poyo", "video-frames"])
				expect(await summary(id)).toMatchObject({ tracking: "automatic" });
			expect(await summary("poyo-4-days")).toMatchObject({
				tracking: "manual",
				trackingEnd: "retention",
				canRefresh: true,
			});
			expect(await summary("null-deadline")).toMatchObject({
				tracking: "manual",
				trackingEnd: null,
				canRefresh: true,
			});
			expect(await summary("video-unknown")).toMatchObject({ state: "unknown", canLookup: true });

			// Twenty-three minutes of replay.
			await runUntil(acknowledged + 1_500_000);
			for (const { task, at } of reads) {
				const job = byTask.get(task);
				if (!job) throw new Error(`Unexpected read of ${task}`);
				expect({ id: job.id, at, open: cycleAt(cycleSpan(job), at)?.open }).toEqual({
					id: job.id,
					at,
					open: true,
				});
			}
			const readIds = new Set(reads.map(({ task }) => byTask.get(task)?.id));
			for (const id of [
				"poyo-waiting",
				"toapis-waiting",
				"toapis-2-days",
				"video-toapis",
				"video-poyo",
				"video-frames",
			])
				expect(readIds).toContain(id);
			for (const id of [
				"poyo-4-days",
				"null-deadline",
				"completed",
				"failed",
				"file-uploading",
				"video-unknown",
				"batch-1",
				"batch-2",
			])
				expect(readIds).not.toContain(id);
			// The legacy images' first read waits for their second span.
			expect(reads.find(({ task }) => task === "poyo-waiting-task")?.at).toBe(
				acknowledged + legacy + 300_000,
			);
			expect(posts).toBe(0);

			// The file edit keeps its slots, the uncertain claim keeps lookup, and the batch reads back.
			expect(
				await installation.use((db) =>
					db.all(
						sql`SELECT position, outcome FROM file_slot WHERE job_id='file-uploading' ORDER BY position`,
					),
				),
			).toEqual([
				{ position: 1, outcome: "stored" },
				{ position: 3, outcome: "unknown" },
			]);
			expect(await summary("video-unknown")).toMatchObject({ state: "unknown", canLookup: true });
			const { jobs } = await imageJobStore(installation).snapshot();
			expect(
				jobs
					.filter((job) => job.batch_id === "batch")
					.map(({ id, slot, state }) => ({ id, slot, state }))
					.sort((a, b) => a.id.localeCompare(b.id)),
			).toEqual([
				{ id: "batch-1", slot: 1, state: "completed" },
				{ id: "batch-2", slot: 2, state: "unknown" },
			]);
		} finally {
			tracker.close();
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 60_000);
