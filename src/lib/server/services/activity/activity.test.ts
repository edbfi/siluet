import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { claimFileSlots } from "../../db/file-attempt";
import { type Installation, openInstallation } from "../../db/installation";
import { createUploadProgress } from "../file-edit/upload-progress";
import { createActivity } from "./activity";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});
async function installation() {
	const dir = await createOwnerDirectory();
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const db = await openInstallation(dir);
	cleanup.push(() => db.close());
	return db;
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
	model?: string;
	operation?: string | null;
	state: string;
	created?: number;
	updated?: number | null;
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
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,updated_at,
					poll_deadline,submission_recorded_at,pause_reason,file_owner,file_phase,task_id,read_token,rejection,video_terms,contract,save_attempt,save_hold,save_due)
					VALUES(${row.id},${`{"prompt":"${markers.prompt}","name":"${markers.filename}"}`},${provider},1,
					${`{"url":"${markers.url}"}`},${row.state},${row.model ?? "seedream-5.5"},${row.operation ?? null},
					${row.created ?? now - 1000},${row.updated === undefined ? now - 500 : row.updated},${(row.created ?? now - 1000) + 120000},${row.created ?? now - 1000},${row.pause ?? null},
					${row.phase ? "runtime" : null},${row.phase ?? null},${markers.upload},${markers.key},${markers.url},
					${row.video ? `{"prompt":"${markers.prompt}"}` : null},${`{"file":"${markers.filename}","key":"${markers.key}"}`},
					${row.saveAttempt ? markers.key : null},${row.saveHold ?? null},${row.saveAttempt ? now : null})`);
				if (row.slots) await claimFileSlots(tx, row.id, row.slots, Math.max(...row.slots));
			}
		}),
	);
}

test("active work comes from the jobs and the progress map, with only the listed fields", async () => {
	const db = await installation();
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
			updated: now - 100,
		},
		{ id: "editing", state: "submitting", phase: "editing", slots: [1], created: now - 7000 },
		{ id: "plain", state: "submitting", created: now - 6000, updated: null },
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
	const progress = createUploadProgress();
	const sink = progress.start("uploading", { position: 3, total: 400 });
	sink.onSent(120);
	const activity = createActivity(db, progress, () => now);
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
	await seed(db, [
		...Array.from({ length: 23 }, (_, i) => ({
			id: `a${String(i).padStart(2, "0")}`,
			state: "running",
			created: now - 100_000 + i,
		})),
		...Array.from({ length: 22 }, (_, i) => ({
			id: `r${String(i).padStart(2, "0")}`,
			state: "failed",
			updated: now - 1000 - i,
		})),
	]);
	const read = await createActivity(db, createUploadProgress(), () => now).read();
	expect(read.items.map((item) => item.job)).toEqual(
		Array.from({ length: 20 }, (_, i) => `a${String(i).padStart(2, "0")}`),
	);
	expect(read.overflow).toBe(3);
	expect(read.recent).toHaveLength(20);
	expect(read.recent[0]).toEqual({ job: "r00", phase: "failed", time: now - 1000 });
});

test("recent endings name how each job left active work", async () => {
	const db = await installation();
	await seed(db, [
		{ id: "saved", state: "completed", updated: now - 700_000 },
		// A save hold, including a Gallery removal, has no time of its own: no ending to announce.
		{ id: "held", state: "completed", saveHold: "failed", updated: now - 2000 },
		{ id: "removed", state: "completed", saveHold: "removed", updated: now - 2500 },
		{ id: "unsaved", state: "completed", updated: now - 3000 },
		{ id: "refused", state: "rejected", updated: now - 4000 },
		{ id: "lost", state: "unknown", updated: now - 5000 },
		{ id: "stopped", state: "rejected", phase: "unsent", slots: [1], updated: now - 6000 },
		{ id: "old", state: "failed", updated: now - 600_001 },
	]);
	// A save records its own time, later than the job's last state change.
	await db.use((c) =>
		c.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES('saved','saved','image/png',1,1,1,${"0".repeat(64)},${now - 1000})`),
	);
	const read = await createActivity(db, createUploadProgress(), () => now).read();
	expect(read.items).toEqual([]);
	expect(read.recent).toEqual([
		{ job: "saved", phase: "saved", time: now - 1000 },
		{ job: "unsaved", phase: "completed", time: now - 3000 },
		{ job: "refused", phase: "failed", time: now - 4000 },
		{ job: "lost", phase: "failed", time: now - 5000 },
		{ job: "stopped", phase: "failed", time: now - 6000 },
	]);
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
	const activity = createActivity(db, progress, () => now);
	expect((await activity.read()).items).toMatchObject([
		{ job: "between", phase: "uploading", position: null, confirming: null },
	]);
	await db.use((c) =>
		c.run(sql`UPDATE file_slot SET outcome='stored' WHERE job_id='between' AND position=2`),
	);
	expect((await activity.read()).items).toMatchObject([{ job: "between", phase: "submitting" }]);
	expect((await activity.read()).overflow).toBe(0);
});
