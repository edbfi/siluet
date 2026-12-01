import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { createInstallation37 } from "../../../../tests/fixtures/db/installation-37";
import { structure } from "../../../../tests/fixtures/db/schema-structure";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { claimFileSlots, fileAttemptStore } from "./file-attempt";
import { imageJobStore } from "./image-job-store";
import { type Installation, openInstallation } from "./installation";
import { inventoryMigrationName } from "./inventory-schema";
import { installationMigrations, migrateInstallation } from "./migrations";
import { currentSchema, schemaFingerprint } from "./recovery-schema";
import { referenceSlotMigrationName } from "./reference-slot-schema";

// Only the migrations released before this one, so it cannot run early.
const released = Object.fromEntries(
	Object.entries(installationMigrations).filter(([key]) => key < referenceSlotMigrationName),
);
const throughReferenceSlots = Object.fromEntries(
	Object.entries(installationMigrations).filter(([key]) => key <= referenceSlotMigrationName),
);
const bounded = ["file_references", "file_stop_slot", "file_other_slot"];

async function seeded(directory: string) {
	await createInstallation37(
		directory,
		async (db) => {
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
				db.run(sql`INSERT INTO file_slot VALUES (${id},${position},${outcome})`);
			for (const position of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
				await slot("file-claimed", position, "unsent");
			await slot("file-uploading", 1, "stored");
			await slot("file-uploading", 3, "uploading");
			await slot("file-stopped", 2, "stored");
			await slot("file-stopped", 4, "stored");
		},
		undefined,
		released,
	);
}

const kept: Record<string, SQL> = {
	image_job: sql`SELECT * FROM image_job ORDER BY id`,
	file_slot: sql`SELECT * FROM file_slot ORDER BY job_id, position`,
	image_batch: sql`SELECT * FROM image_batch ORDER BY id`,
};

async function before(directory: string) {
	const client = await connect(join(directory, "studio.db"));
	try {
		const db = drizzle({ client });
		const rows = Object.fromEntries(
			await Promise.all(
				Object.entries(kept).map(async ([name, query]) => [name, await db.all(query)] as const),
			),
		);
		return { rows, structure: await structure(db) };
	} finally {
		await client.close();
	}
}

test("the rebuild widens only the four reference bounds and keeps every row, key and index", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const old = await before(directory);
		// G6b's exact structure, migrated only through its own migration.
		const client = await connect(join(directory, "studio.db"));
		try {
			const db = drizzle({ client });
			await migrateInstallation(db, false, throughReferenceSlots);
			const now = await structure(db);
			// Every table but the two keeps its structure exactly.
			const others = (shape: typeof now) =>
				Object.fromEntries(
					Object.entries(shape).filter(([name]) => name !== "image_job" && name !== "file_slot"),
				);
			expect(others(now)).toEqual(others(old.structure));
			expect(now.file_slot).toEqual({
				...old.structure.file_slot,
				checks: old.structure.file_slot.checks.map((check) =>
					check.replace("position BETWEEN 1 AND 10", "position BETWEEN 1 AND 16"),
				),
			});
			// image_job: the three columns move to the end, each with its wider CHECK, and nothing else.
			const job = now.image_job;
			const previous = old.structure.image_job;
			expect(job.order).toEqual([
				...previous.order.filter((column) => !bounded.includes(column)),
				...bounded,
			]);
			expect(job.columns).toEqual(previous.columns);
			expect(job.foreignKeys).toEqual(previous.foreignKeys);
			expect(job.indexes).toEqual(previous.indexes);
			expect(job.checks).toEqual(
				previous.checks
					.map((check) =>
						bounded.reduce(
							(text, column) =>
								text.replace(`${column} BETWEEN 1 AND 10`, `${column} BETWEEN 1 AND 16`),
							check,
						),
					)
					.sort(),
			);
			expect(job.checks.filter((check) => check.includes("BETWEEN 1 AND 16"))).toHaveLength(3);
			expect(await db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: "ok" }]);
			expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
			for (const temporary of ["old_file_slot", "file_bounds"])
				expect(await db.all(sql`SELECT name FROM sqlite_schema WHERE name=${temporary}`)).toEqual(
					[],
				);
		} finally {
			await client.close();
		}
		// The current build then opens it on the recorded schema with every row's values.
		const upgraded = await openInstallation(directory);
		try {
			expect(await upgraded.use((db) => schemaFingerprint(db))).toBe(currentSchema);
			// Every row keeps every value, compared as objects: the rebuilt columns changed place.
			for (const [name, query] of Object.entries(kept))
				expect(await upgraded.use((db) => db.all(query))).toEqual(old.rows[name] as never);
		} finally {
			await upgraded.close();
		}
		const recovery = await openInstallation(directory, "recovery");
		await recovery.close();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("after the upgrade every seeded job replays, and file jobs take 16 positions", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const upgraded: Installation = await openInstallation(directory);
		try {
			// In-flight file jobs recover by their stored phase and slots.
			await fileAttemptStore(upgraded, "next").recover(20);
			const recovered = await upgraded.use((db) =>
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
				await upgraded.use((db) =>
					db.get(sql`SELECT outcome FROM file_slot WHERE job_id='file-uploading' AND position=3`),
				),
			).toEqual({ outcome: "unknown" });
			// URL, video and batch rows read back through the job store as they were stored.
			const { jobs, slots } = await imageJobStore(upgraded).snapshot();
			const byId = Object.fromEntries(jobs.map((job) => [job.id, job]));
			expect(byId["url-derived"]).toMatchObject({ state: "waiting", contract: '{"v":1}' });
			expect(byId["url-shipped"]).toMatchObject({ state: "completed", file_references: null });
			expect(byId["video-toapis"]).toMatchObject({ business_id: "siluet-1", save_seconds: 30 });
			expect(byId["video-poyo"]).toMatchObject({ video_terms: "[]", save_seconds: 15 });
			expect(byId["batch-1"]).toMatchObject({ batch_id: "batch", slot: 1, state: "completed" });
			expect(byId["batch-2"]).toMatchObject({ batch_id: "batch", slot: 2, state: "submitting" });
			expect(slots.filter((slot) => slot.job_id === "file-claimed")).toHaveLength(10);
			// A new job stores 16 positions, at most 10 of them files; 17 is refused.
			await upgraded.use((db) =>
				db.transaction(async (tx) => {
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,wallet_open)
						VALUES('sixteen','sixteen-binding','poyo',1,'{}','submitting','minimax-h3-image',30,120030,'next','claimed',1)`);
					await claimFileSlots(tx, "sixteen", [7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 16);
				}),
			);
			await upgraded.use((db) =>
				db.run(sql`UPDATE image_job SET file_stop='duplicate', file_stop_slot=16, file_other_slot=11
					WHERE id='sixteen'`),
			);
			for (const statement of [
				sql`UPDATE image_job SET file_references=17 WHERE id='sixteen'`,
				sql`UPDATE image_job SET file_stop_slot=17 WHERE id='sixteen'`,
				sql`UPDATE image_job SET file_other_slot=0 WHERE id='sixteen'`,
				sql`INSERT INTO file_slot VALUES('sixteen',17,'unsent')`,
			])
				await expect(upgraded.use((db) => db.run(statement).execute())).rejects.toThrow();
		} finally {
			await upgraded.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("the chain on an empty database produces the recorded schema with the rebuild after the inventory", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await migrateInstallation(db, true, installationMigrations);
		expect(await schemaFingerprint(db)).toBe(currentSchema);
		const names = Object.keys(installationMigrations).sort();
		expect(names.indexOf(referenceSlotMigrationName)).toBe(
			names.indexOf(inventoryMigrationName) + 1,
		);
	} finally {
		await client.close();
	}
});
