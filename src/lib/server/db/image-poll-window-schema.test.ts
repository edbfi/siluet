import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { createInstallation37 } from "../../../../tests/fixtures/db/installation-37";
import { structure } from "../../../../tests/fixtures/db/schema-structure";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import type { CheckFetch } from "../providers/connection-check";
import { createJobTracking } from "../services/jobs/tracking";
import { fileAttemptStore } from "./file-attempt";
import { imageJobStore } from "./image-job-store";
import {
	imagePollWindowMigration,
	imagePollWindowMigrationName,
	imagePollWindowMs,
} from "./image-poll-window-schema";
import { openInstallation } from "./installation";
import { installationMigrations, migrateInstallation } from "./migrations";
import { providerStore } from "./provider-store";
import { currentSchema, schemaFingerprint } from "./recovery-schema";
import { referenceSlotMigrationName } from "./reference-slot-schema";
import { openRuntimeInstallation } from "./runtime-installation";

type Database = ReturnType<typeof drizzle>;
// Only the migrations released before this one, so it cannot run early.
const released = Object.fromEntries(
	Object.entries(installationMigrations).filter(([key]) => key < imagePollWindowMigrationName),
);
const through = Object.fromEntries(
	Object.entries(installationMigrations).filter(([key]) => key <= imagePollWindowMigrationName),
);
// Each seeded job's durable acknowledgement; replay is measured from here.
const acknowledged = 1_800_000_000_000;
const claimed = acknowledged - 2_000;
const oldCheck =
	"poll_deadline=(CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END) + 120000";
const newCheck =
	"poll_deadline IN ((CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END)+120000,(CASE WHEN task_id IS NULL THEN created_at ELSE submission_recorded_at END)+300000)";

/** Every job kind an installation can hold when it upgrades, each on the 120 s window. */
async function seeded(directory: string) {
	await createInstallation37(
		directory,
		async (db) => {
			const window = 120_000;
			// A legacy waiting image per provider, acknowledged with a task.
			const waiting = (id: string, provider: string, model: string) =>
				db.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,operation,created_at,dispatch_started_at,
						submission_recorded_at,task_id,next_read_at,poll_deadline)
					VALUES (${id},${`${id}-binding`},${provider},1,'{}','waiting',${model},'text-to-image',${claimed},${claimed},
						${acknowledged},${`${id}-task`},${acknowledged + 5_000},${acknowledged + window})`);
			await waiting("poyo-waiting", "poyo", "flux-dev");
			await waiting("toapis-waiting", "toapis", "doubao-seedream-5-5");
			// A ToAPIs image dispatched without an acknowledgement: uncertain, timed from its claim.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,dispatch_started_at,poll_deadline)
				VALUES ('toapis-unknown','toapis-unknown-binding','toapis',1,'{}','unknown','doubao-seedream-5-5',
					${claimed},${claimed},${claimed + window})`);
			// Settled images.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,poll_deadline)
				VALUES ('completed','completed-binding','poyo',1,'{}','completed','seedream-5.5',${claimed},${acknowledged},'completed-task',${acknowledged + window}),
				('failed','failed-binding','toapis',1,'{}','failed','doubao-seedream-5-5',${claimed},${acknowledged},'failed-task',${acknowledged + window})`);
			// A file edit stopped mid-upload, with its slots.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,file_owner,file_phase,wallet_open,file_references,contract)
				VALUES ('file-uploading','file-binding','poyo',1,'{}','submitting','minimax-h3-image','reference-image-edit',
					${claimed},${claimed + window},'old','uploading',1,3,'{"v":1}')`);
			await db.run(
				sql`INSERT INTO file_slot VALUES ('file-uploading',1,'stored'),('file-uploading',3,'uploading')`,
			);
			// A ToAPIs video with its own deadline, and an acknowledged Poyo.ai video without one.
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,submission_recorded_at,task_id,next_read_at,
					poll_deadline,business_id,video_poll_deadline,save_seconds)
				VALUES ('video-toapis','video-toapis-binding','toapis',1,'{}','running','seedance-2-5','text-to-video',${claimed},
					${acknowledged},'video-toapis-task',${acknowledged + 5_000},${acknowledged + window},'siluet-1',${acknowledged + 600_000},30)`);
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,submission_recorded_at,task_id,next_read_at,
					poll_deadline,video_terms,save_seconds)
				VALUES ('video-poyo','video-poyo-binding','poyo',1,'{}','waiting','h3-max','text-to-video',${claimed},
					${acknowledged},'video-poyo-task',${acknowledged + 5_000},${acknowledged + window},'[]',15)`);
			// A two-request batch: one completed attempt, one still submitting.
			await db.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
				terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
				VALUES ('batch','batch-binding','poyo',1,'{}',0,'seedream-5.5','generate','terms','batch-terms-v1',2,1,${claimed},${claimed + window})`);
			await db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,batch_id,slot,attempt,task_id,submission_recorded_at)
				VALUES ('batch-1','batch-1-binding','poyo',1,'{}','completed','seedream-5.5',${claimed},${acknowledged + window},'batch',1,1,'batch-task',${acknowledged}),
				('batch-2','batch-2-binding','poyo',1,'{}','submitting','seedream-5.5',${claimed},${claimed + window},'batch',2,1,NULL,NULL)`);
		},
		undefined,
		released,
	);
}

const kept: Record<string, SQL> = {
	image_job: sql`SELECT * FROM image_job ORDER BY id`,
	file_slot: sql`SELECT * FROM file_slot ORDER BY job_id, position`,
	image_batch: sql`SELECT * FROM image_batch ORDER BY id`,
	__drizzle_migrations: sql`SELECT * FROM __drizzle_migrations ORDER BY id`,
};

async function snapshot(db: Database) {
	const rows = Object.fromEntries(
		await Promise.all(
			Object.entries(kept).map(async ([name, query]) => [name, await db.all(query)] as const),
		),
	);
	return { rows, structure: await structure(db) };
}

async function withDatabase<T>(directory: string, run: (db: Database) => Promise<T>) {
	const client = await connect(join(directory, "studio.db"));
	try {
		return await run(drizzle({ client }));
	} finally {
		await client.close();
	}
}

const absent = (db: Database) =>
	db.all(sql`SELECT name FROM sqlite_schema WHERE name='poll_bounds'`);

test("the rebuild replaces only poll_deadline's CHECK and keeps every row, key and index", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const old = await withDatabase(directory, snapshot);
		await withDatabase(directory, async (db) => {
			await migrateInstallation(db, false, through);
			const now = await structure(db);
			const others = (shape: typeof now) =>
				Object.fromEntries(Object.entries(shape).filter(([name]) => name !== "image_job"));
			expect(others(now)).toEqual(others(old.structure));
			// image_job: poll_deadline moves last, becomes nullable and takes the two-value CHECK.
			const job = now.image_job;
			const previous = old.structure.image_job;
			expect(job.order).toEqual([
				...previous.order.filter((column) => column !== "poll_deadline"),
				"poll_deadline",
			]);
			expect(previous.columns.poll_deadline).toMatchObject({ notnull: 1 });
			expect(job.columns).toEqual({
				...previous.columns,
				poll_deadline: { ...(previous.columns.poll_deadline as object), notnull: 0 },
			});
			expect(job.foreignKeys).toEqual(previous.foreignKeys);
			expect(job.indexes).toEqual(previous.indexes);
			expect(previous.checks).toContain(oldCheck);
			expect(job.checks).toEqual(
				previous.checks.map((check) => (check === oldCheck ? newCheck : check)).sort(),
			);
			expect(await db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: "ok" }]);
			expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
			expect(await absent(db)).toEqual([]);
			// Every row keeps every value, compared by column name: poll_deadline changed place.
			const { __drizzle_migrations: _, ...rows } = old.rows;
			for (const [name, value] of Object.entries(rows))
				expect(await db.all(kept[name])).toEqual(value as never);
		});
		const upgraded = await openInstallation(directory);
		try {
			expect(await upgraded.use((db) => schemaFingerprint(db))).toBe(currentSchema);
		} finally {
			await upgraded.close();
		}
		const recovery = await openInstallation(directory, "recovery");
		await recovery.close();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("after the upgrade the CHECK accepts exactly 120 s or 300 s from the job's base, or NULL", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const upgraded = await openInstallation(directory);
		try {
			const run = (statement: SQL) => upgraded.use((db) => db.run(statement).execute());
			const deadline = (id: string) =>
				upgraded.use((db) =>
					db.get<{ poll_deadline: number | null }>(
						sql`SELECT poll_deadline FROM image_job WHERE id=${id}`,
					),
				);
			for (const offset of [300_000, 120_000])
				await run(
					sql`UPDATE image_job SET poll_deadline=submission_recorded_at+${offset} WHERE id='toapis-waiting'`,
				);
			await expect(
				run(
					sql`UPDATE image_job SET poll_deadline=submission_recorded_at+200000 WHERE id='toapis-waiting'`,
				),
			).rejects.toThrow();
			// A numeric prefix in text is refused, not coerced.
			await expect(
				run(
					sql`UPDATE image_job SET poll_deadline=${`${acknowledged + 120_000}abc`} WHERE id='toapis-waiting'`,
				),
			).rejects.toThrow();
			await run(sql`UPDATE image_job SET poll_deadline=NULL WHERE id='completed'`);
			expect(await deadline("completed")).toEqual({ poll_deadline: null });
			// An acknowledgement that keeps the claim's base is refused.
			await expect(
				run(
					sql`UPDATE image_job SET task_id='late-task',submission_recorded_at=${acknowledged + 9_000}
						WHERE id='toapis-unknown'`,
				),
			).rejects.toThrow();
			// The legacy uncertain row is acknowledged on its provider's window, and either value fits.
			const later = acknowledged + 9_000;
			const recorded = await imageJobStore(upgraded).recordSubmission(
				"toapis-unknown",
				{ kind: "accepted", taskId: "late-task" },
				later,
				5_000,
			);
			expect(recorded).toMatchObject({
				state: "waiting",
				task_id: "late-task",
				submission_recorded_at: later,
				poll_deadline: later + 300_000,
			});
			await run(
				sql`UPDATE image_job SET poll_deadline=submission_recorded_at+120000 WHERE id='toapis-unknown'`,
			);
			expect(await deadline("toapis-unknown")).toEqual({ poll_deadline: later + 120_000 });
		} finally {
			await upgraded.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("a failure after the rebuild rolls back the schema, the rows and the history, then the rebuild succeeds", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const old = await withDatabase(directory, snapshot);
		await withDatabase(directory, async (db) => {
			await expect(
				migrateInstallation(db, false, {
					...released,
					[imagePollWindowMigrationName]: `${imagePollWindowMigration}\n--> statement-breakpoint\nUPDATE image_job SET poll_deadline=poll_deadline+1`,
				}),
			).rejects.toThrow();
			expect(await snapshot(db)).toEqual(old);
			expect(await absent(db)).toEqual([]);
			await migrateInstallation(db, false, installationMigrations);
			expect(await schemaFingerprint(db)).toBe(currentSchema);
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);

test("after the upgrade jobs in flight keep their recorded deadline and every seeded job replays", async () => {
	const directory = await createOwnerDirectory();
	try {
		await seeded(directory);
		const installation = await openRuntimeInstallation(directory);
		let now = acknowledged + 60_000;
		const reads: string[] = [];
		const due: (() => Promise<void>)[] = [];
		const fetch: CheckFetch = async (url) => {
			reads.push(url);
			return Response.json({ code: 200, data: { status: "running" } });
		};
		const tracker = createJobTracking(installation, providerStore(installation), {
			fetch,
			now: () => now,
			random: () => 0,
			scheduleRead: (read) => {
				due.push(read);
				return () => {};
			},
		});
		try {
			// The first Connect of each provider: revision 1, as every seeded job records.
			for (const provider of ["poyo", "toapis"] as const)
				await providerStore(installation).save(provider, "fixture-key", now, true, 0);
			// Recorded deadlines read back unchanged.
			const stored = await installation.use((db) =>
				db.all<{ id: string; poll_deadline: number }>(
					sql`SELECT id, poll_deadline FROM image_job WHERE id IN ('poyo-waiting','toapis-waiting') ORDER BY id`,
				),
			);
			expect(stored).toEqual([
				{ id: "poyo-waiting", poll_deadline: acknowledged + 120_000 },
				{ id: "toapis-waiting", poll_deadline: acknowledged + 120_000 },
			]);
			await fileAttemptStore(installation, "next").recover(now);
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
			await tracker.resume();
			const summary = async (id: string) => (await tracker.list()).find((job) => job.id === id);
			// Inside the recorded window the legacy images track automatically.
			for (const id of ["poyo-waiting", "toapis-waiting"])
				expect(await summary(id)).toMatchObject({ tracking: "automatic" });
			// Past it, they rest until their next span, offer Refresh, and no automatic read reaches them.
			now = acknowledged + 121_000;
			for (const id of ["poyo-waiting", "toapis-waiting"])
				expect(await summary(id)).toMatchObject({
					tracking: "resting",
					checksResumeAt: acknowledged + 420_000,
					canRefresh: true,
				});
			// Both videos keep the 600 s video window.
			for (const id of ["video-toapis", "video-poyo"])
				expect(await summary(id)).toMatchObject({ tracking: "automatic", checksResumeAt: null });
			for (const read of due.splice(0)) await read().catch(() => {});
			const imageReads = () => reads.filter((url) => /(poyo|toapis)-waiting-task/.test(url));
			expect(imageReads()).toEqual([]);
			await tracker.refresh("poyo-waiting");
			expect(imageReads()).toHaveLength(1);
			// The batch reads back with both attempts.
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
}, 30_000);

test("the chain on an empty database produces the recorded schema with the poll window last", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await migrateInstallation(db, true, installationMigrations);
		expect(await schemaFingerprint(db)).toBe(currentSchema);
		const names = Object.keys(installationMigrations).sort();
		expect(names.at(-1)).toBe(imagePollWindowMigrationName);
		expect(names.at(-2)).toBe(referenceSlotMigrationName);
	} finally {
		await client.close();
	}
});

test("each provider's image window is one the CHECK accepts", () => {
	for (const window of Object.values(imagePollWindowMs))
		expect([120_000, 300_000]).toContain(window);
});
