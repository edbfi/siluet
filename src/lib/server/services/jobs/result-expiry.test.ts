import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { openInstallation } from "../../db/installation";
import { providerKeyFilename } from "../../db/provider-key";
import { holdWanRedirects } from "../../db/wan-disclosures";
import { createResultExpiry } from "./result-expiry";

async function fixture() {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	let now = 100;
	const timers = new Map<number, () => Promise<void>>();
	const expiry = createResultExpiry(
		installation,
		() => now,
		(run, delay) => {
			const at = now + delay;
			timers.set(at, run);
			return () => timers.delete(at);
		},
	);
	const run = (query: SQL) => installation.use((db) => db.run(query));
	await run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,save_due)
		VALUES ('job','binding','poyo',1,'{}','completed','model',1,20)`);
	await run(sql`INSERT INTO job_result_window(job_id,origin,end_at,kind,cutoff,history,heads)
		VALUES ('job','https://api.poyo.ai',700,'retention',400,'[]','{}')`);
	await run(sql`INSERT INTO job_result_link(job_id,position,role,observed_at,deadline,kind,ciphertext,seal)
		VALUES ('job',1,'primary',10,100,'expiry','a','seal'),
		('job',2,'primary',20,200,'expiry','b','seal'),
		('job',3,'primary',30,500,'expiry','c','seal')`);
	return {
		expiry,
		installation,
		run,
		timers,
		remaining: () =>
			installation.use((db) =>
				db.get(sql`SELECT
			(SELECT count(ciphertext) FROM job_result_link) AS live,
			(SELECT count(*) FROM job_result_window) AS windows,
			(SELECT count(*) FROM job_result_cutoff) AS cutoffs,
			(SELECT save_due FROM image_job) AS save`),
			),
		async fire(at: number) {
			expect([...timers.keys()]).toEqual([at]);
			const work = timers.get(at);
			if (!work) throw new Error("Missing deadline");
			timers.delete(at);
			now = at;
			await work();
		},
		async [Symbol.asyncDispose]() {
			await expiry.close();
			await installation.close();
			expect(await Bun.file(join(directory, providerKeyFilename)).exists()).toBe(false);
			await rm(directory, { recursive: true, force: true });
		},
	};
}

test("keyless cleanup follows link, cutoff and history deadlines and leaves Save alone", async () => {
	await using f = await fixture();
	await f.expiry.start();
	expect(await f.remaining()).toEqual({ live: 2, windows: 1, cutoffs: 0, save: 20 });
	await f.fire(200);
	expect(await f.remaining()).toMatchObject({ live: 1 });
	await f.fire(400);
	expect(await f.remaining()).toEqual({ live: 0, windows: 1, cutoffs: 0, save: 20 });
	await f.fire(700);
	expect(await f.remaining()).toEqual({ live: 0, windows: 0, cutoffs: 0, save: 20 });
	expect(f.timers.size).toBe(0);
});

test("a failed exclusion uses an earlier expiry timer and wakes an idle service", async () => {
	await using f = await fixture();
	await f.expiry.start();
	// One unwritable cutoff must not stall other jobs or their next deadline.
	holdWanRedirects(f.installation, "missing")(700);
	holdWanRedirects(f.installation, "job")(700);
	await f.fire(200);
	expect(await f.remaining()).toMatchObject({ live: 0, cutoffs: 1 });
	await f.fire(700);
	expect(f.timers.size).toBe(0);

	holdWanRedirects(f.installation, "job")(60_000);
	await f.expiry.changed();
	await f.fire(30_700);
	expect(await f.remaining()).toMatchObject({ cutoffs: 1 });
	await f.fire(60_000);
	expect(f.timers.size).toBe(0);
});

test("closing an older expiry service preserves the replacement’s exclusion timer", async () => {
	await using f = await fixture();
	let retry: number | undefined;
	const next = createResultExpiry(
		f.installation,
		() => 100,
		(_, delay) => {
			retry = delay;
			return () => {
				retry = undefined;
			};
		},
	);
	try {
		await f.expiry.close();
		holdWanRedirects(f.installation, "job")(60_000);
		expect(retry).toBe(30_000);
	} finally {
		await next.close();
	}
});

test("a failed write's independent cutoff shortens cleanup even during a reschedule", async () => {
	await using f = await fixture();
	await f.expiry.start();
	// Commit between selecting the deadline and arming the timer from that answer.
	const use = f.installation.use;
	f.installation.use = async (work) => {
		f.installation.use = use;
		const stale = await use(work);
		await f.run(sql`INSERT INTO job_result_cutoff(job_id,covers_first,deadline,end_at)
			VALUES ('job',0,150,600)`);
		void f.expiry.changed();
		return stale;
	};
	await f.expiry.changed();
	await f.fire(150);
	expect(await f.remaining()).toEqual({ live: 0, windows: 1, cutoffs: 1, save: 20 });
	await f.fire(600);
	expect(await f.remaining()).toEqual({ live: 0, windows: 0, cutoffs: 0, save: 20 });
	expect(f.timers.size).toBe(0);
});

test("failed startup cleanup retries with a delay, even without another job", async () => {
	await using f = await fixture();
	await f.run(sql`CREATE TRIGGER blocked BEFORE UPDATE ON job_result_link
		BEGIN SELECT RAISE(ABORT,'disk full'); END`);
	await f.expiry.start();
	const [retry] = f.timers.keys();
	expect(retry).toBeGreaterThanOrEqual(1100);
	await f.expiry.changed();
	expect(await f.remaining()).toMatchObject({ live: 3 });
	await f.run(sql`DROP TRIGGER blocked`);
	await f.fire(retry);
	expect(await f.remaining()).toEqual({ live: 0, windows: 0, cutoffs: 0, save: 20 });
	expect(f.timers.size).toBe(0);
});

test("close cancels the next timer and ignores a callback already queued", async () => {
	await using f = await fixture();
	await f.expiry.start();
	const [late] = f.timers.values();
	await f.expiry.close();
	await late();
	await f.expiry.changed();
	expect(f.timers.size).toBe(0);
});

test("close drains an in-flight deadline sweep without rearming", async () => {
	await using f = await fixture();
	await f.expiry.start();
	const release = Promise.withResolvers<void>();
	const blocked = f.installation.use(() => release.promise);
	const pending = f.fire(200);
	let closed = false;
	const closing = f.expiry.close().then(() => {
		closed = true;
	});
	await Promise.resolve();
	release.resolve();
	expect(closed).toBe(false);
	await Promise.all([blocked, pending, closing]);
	expect(await f.remaining()).toMatchObject({ live: 1 });
	expect(f.timers.size).toBe(0);
});

test("a sweep that makes no progress cannot spin on an overdue deadline", async () => {
	await using f = await fixture();
	await f.expiry.start();
	await f.run(sql`CREATE TRIGGER blocked BEFORE UPDATE ON job_result_link
		BEGIN SELECT RAISE(IGNORE); END`);
	await f.fire(200);
	expect(await f.remaining()).toMatchObject({ live: 2 });
	const [retry] = f.timers.keys();
	expect(retry).toBeGreaterThanOrEqual(1200);
	await f.run(sql`DROP TRIGGER blocked`);
	await f.fire(retry);
	expect(await f.remaining()).toMatchObject({ live: 0 });
});

test("an independent window with no link still schedules its end after another job expires", async () => {
	await using f = await fixture();
	await f.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
		VALUES ('other','binding','toapis',1,'{}','completed','model',1)`);
	await f.run(sql`INSERT INTO job_result_cutoff(job_id,covers_first,deadline,end_at)
		VALUES ('other',1,50,900)`);
	await f.expiry.start();
	await f.fire(200);
	await f.fire(400);
	await f.fire(700);
	expect(await f.remaining()).toMatchObject({ windows: 0, cutoffs: 1 });
	await f.fire(900);
	expect(await f.remaining()).toMatchObject({ cutoffs: 0 });
	expect(f.timers.size).toBe(0);
});

test("a history that waits for the installation key sets no timer", async () => {
	await using f = await fixture();
	await f.run(sql`UPDATE image_job SET provider='toapis', model='wan2.6',
		operation='first-frame-to-video', video_terms='{}'`);
	await f.expiry.start();
	await f.fire(200);
	await f.fire(400);
	await f.fire(700);
	expect(await f.remaining()).toMatchObject({ live: 0, windows: 1 });
	expect(f.timers.size).toBe(0);
	// Neither a status write nor another job's deadline starts a loop.
	await f.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
		VALUES ('other','binding','toapis',1,'{}','completed','model',1)`);
	await f.run(sql`INSERT INTO job_result_cutoff(job_id,covers_first,deadline,end_at)
		VALUES ('other',1,50,900)`);
	await f.expiry.changed();
	await f.fire(900);
	expect(await f.remaining()).toMatchObject({ windows: 1, cutoffs: 0 });
	expect(f.timers.size).toBe(0);
});
