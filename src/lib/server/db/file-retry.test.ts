import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { claimFileSlots, fileAttemptStore, startFileUpload, undoFileUpload } from "./file-attempt";
import { imageJobStore } from "./image-job-store";
import { type Installation, type InstallationTransaction, openInstallation } from "./installation";
import { recordPoyoUploadStart } from "./poyo-upload-window";
import { readUploadHold, recordUploadHold } from "./provider-gate";

// SPEC-upload-activity §5 "Count and recovery" and the one terminal rule.
async function withJob(positions: readonly number[], run: (db: Installation) => Promise<void>) {
	const root = await createOwnerDirectory();
	const db = await openInstallation(root);
	try {
		await db.use((c) =>
			c.transaction(async (tx) => {
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,wallet_open)
					VALUES('job','binding','poyo',1,'{}','submitting','seedream-5.5',0,120000,'first','claimed',1)`);
				await claimFileSlots(tx, "job", positions, 4);
			}),
		);
		await run(db);
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
}
const inTx = <T>(db: Installation, work: (t: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(work, { behavior: "immediate" }));
const slots = (db: Installation) =>
	db.use((c) =>
		c.all<{ position: number; outcome: string; attempts: number; uncertain: number }>(
			sql`SELECT position,outcome,attempts,uncertain FROM file_slot WHERE job_id='job' ORDER BY position`,
		),
	);
const windowStarts = (db: Installation) =>
	db.use((c) => c.all<{ started: number }>(sql`SELECT started FROM poyo_upload_start`));
const job = async (db: Installation) => {
	const row = await imageJobStore(db).get("job");
	if (!row) throw new Error("missing job");
	return row;
};

/** One attempt through the send boundary: the marker, and on Poyo.ai the window start. */
async function start(db: Installation, position: number, time: number) {
	return inTx(db, async (t) => {
		if (!(await startFileUpload(t, "job", "first", position, time))) return null;
		return recordPoyoUploadStart(t, time);
	});
}

test("each sent attempt counts, a retry restarts from retrying, and a sixth retry never starts", async () => {
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		for (let n = 1; n <= 6; n++) {
			expect(await start(db, 1, n * 10)).not.toBeNull();
			expect(
				await store.retrying("job", 1, { uncertain: true, start: n * 10, end: n * 10 + 5 }),
			).toBeTrue();
			expect((await slots(db))[0]).toEqual({
				position: 1,
				outcome: "retrying",
				attempts: n,
				uncertain: n,
			});
		}
		expect(await start(db, 1, 100)).toBeNull();
		expect((await job(db)).file_phase).toBe("uploading");
		// The uncertain window spans the first uncertain start to 10 minutes after the last end.
		expect(await job(db)).toMatchObject({ uncertain_from: 10, uncertain_until: 65 + 600_000 });
	});
});

test("restart in DNS backoff settles the file unsent without a window or an uncertain attempt", async () => {
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		expect(await store.dnsBackoff("job", 1, 10)).toBeTrue();
		await fileAttemptStore(db, "next").recover(20);
		expect(await slots(db)).toEqual([
			{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 },
		]);
		expect(await windowStarts(db)).toEqual([]);
		expect(await job(db)).toMatchObject({
			file_phase: "unsent",
			file_stop: "interrupted",
			uncertain_from: null,
		});
	});
});

test("a proven-unsent attempt is corrected with its window start in the same transaction", async () => {
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		const first = await start(db, 1, 10);
		expect(await store.retrying("job", 1, { uncertain: true, start: 10, end: 20 })).toBeTrue();
		const second = await start(db, 1, 30);
		expect(first).not.toBeNull();
		expect(await windowStarts(db)).toEqual([{ started: 10 }, { started: 30 }]);
		expect(
			await store.retrying("job", 1, { uncertain: false, start: 30, end: 31, windowStart: second }),
		).toBeTrue();
		expect(await slots(db)).toEqual([
			{ position: 1, outcome: "retrying", attempts: 1, uncertain: 1 },
		]);
		expect(await windowStarts(db)).toEqual([{ started: 10 }]);
		// A later runtime's nonce cannot correct anything.
		await start(db, 1, 40);
		expect(
			await fileAttemptStore(db, "next").retrying("job", 1, {
				uncertain: false,
				start: 40,
				end: 41,
			}),
		).toBeFalse();
		expect((await slots(db))[0]).toMatchObject({ outcome: "uploading", attempts: 2 });
	});
});

test("an undone retry marker returns the slot to retrying and the job stays uploading", async () => {
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		await inTx(db, (t) => startFileUpload(t, "job", "first", 1, 20));
		await inTx(db, (t) => undoFileUpload(t, "job", "first", 1, 20));
		expect(await slots(db)).toEqual([
			{ position: 1, outcome: "retrying", attempts: 1, uncertain: 1 },
		]);
		expect((await job(db)).file_phase).toBe("uploading");
		// A first marker undone leaves nothing sent.
		await withJob([1], async (fresh) => {
			await inTx(fresh, (t) => startFileUpload(t, "job", "first", 1, 5));
			await inTx(fresh, (t) => undoFileUpload(t, "job", "first", 1, 5));
			expect(await slots(fresh)).toEqual([
				{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 },
			]);
			expect((await job(fresh)).file_phase).toBe("claimed");
		});
	});
});

test("the one terminal rule, live", async () => {
	// Retries stop in backoff after an uncertain attempt: unknown.
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		expect(await store.stop("job", { stop: "expired-link", slot: 1 }, 50)).toMatchObject({
			file_phase: "upload-unknown",
			state: "unknown",
		});
		expect((await slots(db))[0]).toMatchObject({ outcome: "unknown", uncertain: 1 });
	});
	// Only proven-unsent attempts: unsent, nothing sent.
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		const window = await start(db, 1, 10);
		const ended = await store.stop(
			"job",
			{
				outcome: "unknown",
				unsent: true,
				windowStart: window,
				attemptStart: 10,
				stop: "destination",
			},
			20,
		);
		expect(ended).toMatchObject({
			file_phase: "unsent",
			state: "rejected",
			file_stop: "destination",
		});
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "unsent",
			attempts: 0,
			uncertain: 0,
		});
		expect(await windowStarts(db)).toEqual([]);
	});
	// An uncertain attempt followed by a proven-unsent one still ends unknown.
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		await start(db, 1, 20);
		expect(
			await store.stop("job", { outcome: "unknown", unsent: true, attemptStart: 20 }, 30),
		).toMatchObject({ file_phase: "upload-unknown" });
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "unknown",
			attempts: 1,
			uncertain: 1,
		});
	});
	// A slot that ends unknown never keeps a stop that says it was not sent, as in recovery.
	for (const stop of ["destination", "interrupted"] as const)
		await withJob([1], async (db) => {
			const store = fileAttemptStore(db, "first");
			await start(db, 1, 10);
			await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
			await start(db, 1, 20);
			const end = { outcome: "unknown", unsent: stop === "destination", attemptStart: 20 } as const;
			expect(await store.stop("job", { ...end, stop, slot: 1 }, 30)).toMatchObject({
				file_phase: "upload-unknown",
				file_stop: null,
				file_stop_slot: null,
			});
		});
	// Confirmed unusable storage after an uncertain attempt keeps the uncertain count.
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		await start(db, 1, 20);
		expect(
			await store.stop("job", { outcome: "unusable", stop: "unusable", slot: 1 }, 30),
		).toMatchObject({
			file_phase: "stored",
		});
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "unusable",
			attempts: 2,
			uncertain: 1,
		});
	});
	// A success after an uncertain attempt stores the slot and keeps uncertain = 1.
	await withJob([1], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		await start(db, 1, 20);
		expect(await store.stored("job", 1, 30)).toBeTrue();
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "stored",
			attempts: 2,
			uncertain: 1,
		});
	});
});

test("recovery: an active retry is unknown, a restart in backoff follows the terminal rule", async () => {
	const recover = async (db: Installation) => fileAttemptStore(db, "second").recover(1_000);
	// A crash during an active attempt counts it as uncertain.
	await withJob([1], async (db) => {
		await start(db, 1, 10);
		await recover(db);
		expect(await job(db)).toMatchObject({
			file_phase: "upload-unknown",
			state: "unknown",
			uncertain_from: 10,
			uncertain_until: 1_000 + 600_000,
		});
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "unknown",
			attempts: 1,
			uncertain: 1,
		});
	});
	// A restart in backoff after an uncertain attempt: unknown.
	await withJob([1], async (db) => {
		await start(db, 1, 10);
		await fileAttemptStore(db, "first").retrying("job", 1, { uncertain: true, start: 10, end: 11 });
		await recover(db);
		expect(await job(db)).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
		expect((await slots(db))[0]).toMatchObject({ outcome: "unknown", uncertain: 1 });
	});
	// A restart in backoff after only proven-unsent attempts: unsent.
	await withJob([1], async (db) => {
		const window = await start(db, 1, 10);
		await fileAttemptStore(db, "first").retrying("job", 1, {
			uncertain: false,
			start: 10,
			end: 11,
			windowStart: window,
		});
		await recover(db);
		expect(await job(db)).toMatchObject({
			file_phase: "unsent",
			state: "rejected",
			file_stop: "interrupted",
			wallet_open: 0,
		});
		expect((await slots(db))[0]).toEqual({
			position: 1,
			outcome: "unsent",
			attempts: 0,
			uncertain: 0,
		});
	});
	// An earlier stored slot: stored and interrupted.
	await withJob([1, 2], async (db) => {
		const store = fileAttemptStore(db, "first");
		await start(db, 1, 10);
		await store.stored("job", 1, 11);
		const window = await start(db, 2, 20);
		await store.retrying("job", 2, { uncertain: false, start: 20, end: 21, windowStart: window });
		await recover(db);
		expect(await job(db)).toMatchObject({ file_phase: "stored", file_stop: "interrupted" });
		expect((await slots(db)).map((slot) => slot.outcome)).toEqual(["stored", "unsent"]);
	});
});

test("recovery: a marker with no slot in flight or backoff is unknown with its uncertain window", async () => {
	await withJob([1], async (db) => {
		await db.use((c) =>
			c.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,wallet_open)
				VALUES('open','open','poyo',7,'{}','waiting','seedream-5.5',0,120000,1)`),
		);
		// The job's own marker is the only evidence of a POST.
		await db.use((c) =>
			c.run(sql`UPDATE image_job SET file_phase='uploading',updated_at=10 WHERE id='job'`),
		);
		await fileAttemptStore(db, "second").recover(1_000);
		expect(await job(db)).toMatchObject({
			file_phase: "upload-unknown",
			state: "unknown",
			uncertain_from: 10,
			uncertain_until: 1_000 + 600_000,
		});
		const open = await db.use((c) =>
			c.get<{ wallet_overlap: number }>(sql`SELECT wallet_overlap FROM image_job WHERE id='open'`),
		);
		expect(open?.wallet_overlap).toBe(1);
	});
});

test("recovery after the clock stepped back keeps uncertain_from <= now < uncertain_until", async () => {
	// An attempt in flight, and a marker alone.
	for (const flight of [true, false])
		await withJob([1], async (db) => {
			await start(db, 1, 5_000);
			if (!flight)
				await db.use((c) => c.run(sql`UPDATE file_slot SET outcome='unsent' WHERE job_id='job'`));
			await fileAttemptStore(db, "second").recover(1_000);
			const { uncertain_from, uncertain_until } = await job(db);
			expect(uncertain_from).not.toBeNull();
			expect(uncertain_from as number).toBeLessThanOrEqual(1_000);
			expect(uncertain_until as number).toBeGreaterThan(1_000);
		});
});

test("upload holds merge to the later deadline and never touch submit_after", async () => {
	await withJob([1], async (db) => {
		await inTx(db, (t) => recordUploadHold(t, "poyo", 5_000));
		await inTx(db, (t) => recordUploadHold(t, "poyo", 3_000));
		expect(await db.use((t) => readUploadHold(t, "poyo"))).toBe(5_000);
		await inTx(db, (t) => recordUploadHold(t, "poyo", 9_000));
		expect(await db.use((t) => readUploadHold(t, "poyo"))).toBe(9_000);
		expect(await db.use((t) => readUploadHold(t, "toapis"))).toBe(0);
		const gate = await db.use((c) =>
			c.all(sql`SELECT provider,submit_after,query_after FROM provider_gate ORDER BY provider`),
		);
		expect(gate).toEqual([
			{ provider: "poyo", submit_after: 0, query_after: 0 },
			{ provider: "toapis", submit_after: 0, query_after: 0 },
		]);
	});
});

test("an uncertain attempt withholds every wallet interval open at that time, across key revisions", async () => {
	await withJob([1], async (db) => {
		await db.use((c) =>
			c.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,wallet_open)
				VALUES('open','open','poyo',7,'{}','waiting','seedream-5.5',0,120000,1),
				('closed','closed','poyo',7,'{}','completed','seedream-5.5',0,120000,0)`),
		);
		await start(db, 1, 10);
		await fileAttemptStore(db, "first").retrying("job", 1, { uncertain: true, start: 10, end: 20 });
		const overlaps = await db.use((c) =>
			c.all(sql`SELECT id,wallet_overlap FROM image_job WHERE id<>'job' ORDER BY id`),
		);
		expect(overlaps).toEqual([
			{ id: "closed", wallet_overlap: 0 },
			{ id: "open", wallet_overlap: 1 },
		]);
	});
});

test("an upload hold survives a restart", async () => {
	const root = await createOwnerDirectory();
	try {
		let db = await openInstallation(root);
		await inTx(db, (t) => recordUploadHold(t, "toapis", 7_000));
		await db.close();
		db = await openInstallation(root);
		expect(await db.use((t) => readUploadHold(t, "toapis"))).toBe(7_000);
		await db.close();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
