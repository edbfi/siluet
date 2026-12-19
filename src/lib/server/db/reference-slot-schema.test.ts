import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { claimFileSlots, fileAttemptStore } from "./file-attempt";
import { imageJobStore } from "./image-job-store";
import { type Installation, openInstallation } from "./installation";

async function seeded(directory: string) {
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			await db.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
				terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
				VALUES ('batch','batch-binding','poyo',1,'{}',0,'seedream-5.5','generate','terms','batch-terms-v1',2,1,5,120005)`);
			// Batch rows: one completed attempt, one still submitting.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,batch_id,slot,attempt,task_id,submission_recorded_at)
				VALUES ('batch-1','batch-1-binding','poyo',1,'{}','completed','seedream-5.5',5,120006,'batch',1,1,'batch-task',6),
				('batch-2','batch-2-binding','poyo',1,'{}','submitting','seedream-5.5',5,120005,'batch',2,1,NULL,NULL)`);
			// A URL-only derived job with a contract, and a shipped URL job.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,task_id,submission_recorded_at,contract)
				VALUES ('url-derived','url-derived-binding','poyo',1,'{}','waiting','flux-dev','text-to-image',7,120008,'url-task',8,'{"v":1}'),
				('url-shipped','url-shipped-binding','toapis',2,'{}','completed','doubao-seedream-5-5','v2-edit',9,120010,'url-task-2',10,NULL)`);
			// Video rows on both providers.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,task_id,submission_recorded_at,business_id,video_terms,save_seconds)
				VALUES ('video-toapis','video-toapis-binding','toapis',2,'{}','running','seedance-2-5','text-to-video',11,120012,'video-task',12,'siluet-1',NULL,30),
				('video-poyo','video-poyo-binding','poyo',1,'{}','completed','h3-max','text-to-video',13,120014,'video-task-2',14,NULL,'[]',15)`);
			// In-flight file jobs: one claimed at ten references, one uploading, and one stopped with
			// both stop and other slots set.
			const file = (id: string, phase: string, state: string, references: number) =>
				db.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,file_owner,file_phase,wallet_open,file_references,contract)
					VALUES (${id},${`${id}-binding`},'poyo',1,'{}',${state},'minimax-h3-image','reference-image-edit',15,120015,'old',${phase},1,${references},'{"v":1}')`);
			await file("file-claimed", "claimed", "submitting", 10);
			await file("file-uploading", "uploading", "submitting", 3);
			await file("file-stopped", "stored", "rejected", 4);
			await db.run(sql`UPDATE image_job SET file_stop='duplicate', file_stop_slot=4, file_other_slot=2,
				wallet_open=0 WHERE id='file-stopped'`);
			const slot = (id: string, position: number, outcome: string) =>
				db.run(
					sql`INSERT INTO file_slot(job_id,position,outcome) VALUES (${id},${position},${outcome})`,
				);
			for (const position of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
				await slot("file-claimed", position, "unsent");
			await slot("file-uploading", 1, "stored");
			await slot("file-uploading", 3, "uploading");
			await slot("file-stopped", 2, "stored");
			await slot("file-stopped", 4, "stored");
		});
	} finally {
		await installation.close();
	}
}

test("after reopening every seeded job replays, with ordinary file claims through 16", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const installation: Installation = await openInstallation(directory);
		try {
			// In-flight file jobs recover by their stored phase and slots.
			await fileAttemptStore(installation, "next").recover(20);
			const recovered = await installation.use((db) =>
				db.all(sql`SELECT id, file_phase, state, file_stop, file_stop_slot, file_other_slot, file_references
					FROM image_job WHERE file_phase IS NOT NULL ORDER BY id`),
			);
			expect(recovered).toEqual([
				{
					id: "file-claimed",
					file_phase: "unsent",
					state: "rejected",
					file_stop: "interrupted",
					// Interrupted before its first upload.
					file_stop_slot: 1,
					file_other_slot: null,
					file_references: 10,
				},
				{
					id: "file-stopped",
					file_phase: "stored",
					state: "rejected",
					file_stop: "duplicate",
					file_stop_slot: 4,
					file_other_slot: 2,
					file_references: 4,
				},
				{
					id: "file-uploading",
					file_phase: "upload-unknown",
					state: "unknown",
					file_stop: null,
					file_stop_slot: null,
					file_other_slot: null,
					file_references: 3,
				},
			]);
			expect(
				await installation.use((db) =>
					db.get(sql`SELECT outcome FROM file_slot WHERE job_id='file-uploading' AND position=3`),
				),
			).toEqual({ outcome: "unknown" });
			// URL, video and batch rows read back through the job store as they were stored.
			const { jobs, slots } = await imageJobStore(installation).snapshot();
			const byId = Object.fromEntries(jobs.map((job) => [job.id, job]));
			expect(byId["url-derived"]).toMatchObject({ state: "waiting", contract: '{"v":1}' });
			expect(byId["url-shipped"]).toMatchObject({ state: "completed", file_references: null });
			expect(byId["video-toapis"]).toMatchObject({ business_id: "siluet-1", save_seconds: 30 });
			expect(byId["video-poyo"]).toMatchObject({ video_terms: "[]", save_seconds: 15 });
			expect(byId["batch-1"]).toMatchObject({ batch_id: "batch", slot: 1, state: "completed" });
			expect(byId["batch-2"]).toMatchObject({ batch_id: "batch", slot: 2, state: "submitting" });
			expect(slots.filter((slot) => slot.job_id === "file-claimed")).toHaveLength(10);
			// A new job stores 16 positions, at most 10 of them files.
			await installation.use((db) =>
				db.transaction(async (tx) => {
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,wallet_open)
						VALUES('sixteen','sixteen-binding','poyo',1,'{}','submitting','minimax-h3-image',30,120030,'next','claimed',1)`);
					await claimFileSlots(tx, "sixteen", [7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 16);
				}),
			);
			await installation.use((db) =>
				db.run(sql`UPDATE image_job SET file_stop='duplicate', file_stop_slot=16, file_other_slot=11
					WHERE id='sixteen'`),
			);
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("v14 enforces all six integer bounds and retains the draft copy relationship", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		await installation.use(async (db) => {
			// Exercise the declared composite key on this isolated connection as well as the claim tests.
			await db.run(sql`PRAGMA foreign_keys=ON`);
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
				VALUES('edit','edit','poyo',1,'{}','submitting','kling-4.0-image',1)`);
			await db.run(
				sql`INSERT INTO draft_member(job_id,batch_id,position,owner) VALUES('edit','draft',1,'next')`,
			);
			const statements = (n: number) => [
				sql`UPDATE image_job SET file_references=${n} WHERE id='edit'`,
				sql`UPDATE image_job SET file_stop_slot=${n} WHERE id='edit'`,
				sql`UPDATE image_job SET file_other_slot=${n} WHERE id='edit'`,
				sql`INSERT INTO file_slot(job_id,position,outcome) VALUES('edit',${n},'unsent')`,
				sql`INSERT INTO draft_copy(batch_id,file,copy,reserved_by) VALUES ('draft',${n},1,'edit')`,
				sql`INSERT INTO draft_slot VALUES ('draft',1,${n},16,1,1)`,
			];
			for (const n of [16, 17, 31]) for (const statement of statements(n)) await db.run(statement);
			for (const n of [0, 16.5, 32])
				for (const statement of statements(n))
					await expect(db.run(statement).execute()).rejects.toThrow();
			await expect(
				db.run(sql`UPDATE draft_slot SET file=31 WHERE position=17`).execute(),
			).rejects.toThrow();

			await expect(
				db.run(sql`UPDATE draft_slot SET copy=2 WHERE position=31`).execute(),
			).rejects.toMatchObject({ cause: { message: expect.stringContaining("FOREIGN KEY") } });
			await db.run(
				sql`UPDATE image_job SET file_references=NULL,file_stop_slot=NULL,file_other_slot=NULL WHERE id='edit'`,
			);
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
