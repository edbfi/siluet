import { expect, spyOn, test } from "bun:test";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { initializeSchema } from "./installation-schema";
import { historyState, memberAmounts, overviewPage } from "./job-overview";

test("overview seeks into a long tie and then older groups without sorting history", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await initializeSchema(db, crypto.randomUUID());
		const ids = Array.from({ length: 1024 }, (_, i) => String(i).padStart(4, "0"));
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			SELECT value,'private','poyo',1,'{}',CASE WHEN key%2=0 THEN 'failed' ELSE 'submitting' END,
			'fixture',CASE WHEN key<1000 THEN 20 ELSE 10 END FROM json_each(${JSON.stringify(ids)})`);
		const state = await historyState(db, () => true, 1000);
		const after = { started: 20, id: "0990" };
		for (const filter of ["all", "attention", "active"] as const) {
			using counts = spyOn(db, "get");
			using reads = spyOn(db, "all");
			const page = await overviewPage(db, { filter, after }, state);
			const queries = [...counts.mock.calls, ...reads.mock.calls];
			const matching = ids.filter(
				(_, i) => filter === "all" || i % 2 === Number(filter === "active"),
			);
			expect(page.total).toBe(matching.length);
			const tail = matching.filter((id) => id > after.id);
			expect(page.items.map(({ id }) => id)).toEqual(tail.slice(0, 20));
			expect(page.next).toEqual(tail.length > 20 ? { started: 10, id: tail[19] } : null);
			const plans = [];
			for (const [query] of queries) {
				const steps = await db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`);
				plans.push(...steps.map(({ detail }) => detail));
			}
			const plan = plans.join("\n");
			const index = `draft_overview_${filter === "all" ? "order" : filter}`;
			expect(plan).toContain(`${index} (started=? AND id>?)`);
			// Turso reports the descending range in index order.
			expect(plan).toContain(`${index} (started>?)`);
			if (filter !== "all") {
				expect(plan).toContain("draft_overview_refresh");
				expect(plan).toContain("SEARCH draft_totals");
			}
			expect(plan).not.toMatch(
				/SORTER|TEMP B-TREE|SCAN (image_job|draft_member|image_batch|m|b)\b/,
			);
		}
		expect(await overviewPage(db, { after: { started: 10, id: "1023" } }, state)).toEqual({
			items: [],
			total: ids.length,
			next: null,
		});
	} finally {
		await client.close();
	}
});

test("credential rotation needs attention only while tracking or Save is outstanding", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await initializeSchema(db, crypto.randomUUID());
		await db.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=1 WHERE provider='poyo'`,
		);
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id,save_due,save_hold)
			VALUES ('a','private','poyo',1,'{}','completed','fixture',10,'one',NULL,NULL),
			('b','private','poyo',1,'{}','completed','fixture',10,'two',NULL,NULL),
			('removed','private','poyo',1,'{}','completed','fixture',10,'three',NULL,'removed'),
			('tracking','private','poyo',1,'{}','running','fixture',10,'four',NULL,NULL),
			('saving','private','poyo',1,'{}','completed','fixture',10,'five',20,NULL)`);
		await db.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live)
			VALUES ('a','batch',1,'runtime',0),('b','batch',2,'runtime',0)`);
		await db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('a','saved','image/png',1,1,1,'private',20),('b','saved','image/png',1,1,1,'private',20)`);
		const groups = async (filter: "attention" | "saved") => {
			const state = await historyState(db, () => true, 1000);
			return (await overviewPage(db, { filter }, state)).items.map(({ id }) => id);
		};
		expect(await groups("attention")).toEqual([]);
		await db.run(sql`UPDATE provider_credential SET revision=2 WHERE provider='poyo'`);
		expect(await groups("saved")).toEqual(["batch"]);
		expect(await groups("attention")).toEqual(["saving", "tracking"]);
		await db.run(sql`UPDATE image_job SET pause_reason='credential-changed' WHERE id='a'`);
		expect(await groups("attention")).toEqual(["saving", "tracking"]);
	} finally {
		await client.close();
	}
});

test("filtered refresh reads stable results from the overview, including after a member changes", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await initializeSchema(db, crypto.randomUUID());
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			VALUES ('a','private','poyo',1,'{}','failed','fixture',10),
			('b','private','poyo',1,'{}','failed','fixture',20)`);
		await db.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live)
			VALUES ('a','batch',1,'runtime',0),('b','batch',2,'runtime',0)`);
		const page = async (now: number) =>
			overviewPage(db, { filter: "attention" }, await historyState(db, () => true, now));
		expect((await page(1000)).total).toBe(1);
		{
			using counts = spyOn(db, "get");
			using reads = spyOn(db, "all");
			using writes = spyOn(db, "run");
			expect((await page(3000)).total).toBe(1);
			expect(writes).not.toHaveBeenCalled();
			for (const [query] of [...counts.mock.calls, ...reads.mock.calls]) {
				const steps = await db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`);
				expect(steps.map(({ detail }) => detail).join("\n")).not.toMatch(
					/image_job|draft_member|image_batch/,
				);
			}
		}
		await db.run(sql`UPDATE image_job SET state='completed' WHERE id='a'`);
		expect((await page(5000)).total).toBe(1);
		await db.run(sql`UPDATE image_job SET state='completed',expires_at=10000 WHERE id='b'`);
		expect((await page(7000)).total).toBe(0);
		expect((await page(10000)).total).toBe(1);
		await db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('b','saved','image/png',1,1,1,'private',20)`);
		expect((await page(11000)).total).toBe(0);
	} finally {
		await client.close();
	}
});

test.each(["saved", "attention"] as const)(
	"originals update %s for jobs, drafts and dispatches",
	async (filter) => {
		const client = await connect(":memory:");
		try {
			const db = drizzle({ client });
			await initializeSchema(db, crypto.randomUUID());
			await db.run(sql`INSERT INTO image_batch(id,binding,provider,revision,model,operation,terms_digest,disclosure_version,quote,accepted_unknown,request_count,retry_limit,created_at,deadline)
			VALUES ('dispatch','binding','poyo',1,'seedream','generate','terms','1','{}',0,1,0,10,120010)`);
			await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,batch_id,slot,attempt)
			VALUES ('job','a','poyo',1,'{}','completed','fixture',10,NULL,NULL,NULL),
			('member','b','poyo',1,'{}','completed','fixture',10,NULL,NULL,NULL),
			('attempt','c','poyo',1,'{}','completed','seedream',10,'dispatch',1,1)`);
			await db.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live)
			VALUES ('member','draft',1,'runtime',0)`);
			await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
			SELECT id,1,lower(hex(randomblob(16))),${crypto.randomUUID()},'image',1,'1/2/3',${"b".repeat(64)},'pending',1,0 FROM image_job`);
			const state = await historyState(db, () => true, 1000);
			const groups = async () =>
				(await overviewPage(db, { filter }, state)).items.map(({ id }) => id);
			const all = ["dispatch", "draft", "job"];
			if (filter === "saved") {
				expect(await groups()).toEqual(all);
				await db.run(
					sql`UPDATE image_job SET binding='original-shared-pair-v1:damaged' WHERE id='job'`,
				);
				expect(await groups()).toEqual(["dispatch", "draft"]);
				await db.run(sql`UPDATE image_job SET binding='a',save_hold='unsupported' WHERE id='job'`);
				await db.run(sql`UPDATE image_job SET expires_at=100 WHERE id='member'`);
				const page = await overviewPage(db, { filter }, state);
				for (const group of page.items) {
					const members = await Array.fromAsync(memberAmounts(db, group, state));
					expect(members.map(({ phase }) => phase)).toEqual(["saved"]);
				}
				const attention = async () =>
					(await overviewPage(db, { filter: "attention" }, state)).items.map(({ id }) => id);
				expect(await attention()).toEqual(["job"]);
				await db.run(sql`UPDATE gallery_original SET available=0`);
				expect(await attention()).toEqual(["draft", "job"]);
				expect(await groups()).toEqual([]);
				await db.run(sql`UPDATE gallery_original SET candidate=1,available=1`);
				expect(await groups()).toEqual([]);
			} else {
				await db.run(
					sql`INSERT INTO gallery_original_removal SELECT job_id,revision FROM gallery_original`,
				);
				await db.run(sql`DELETE FROM gallery_original`);
				expect(await groups()).toEqual([]);
				await db.run(sql`UPDATE image_job SET save_hold='removed'`);
				expect(await groups()).toEqual(all);
				await db.run(sql`DELETE FROM gallery_original_removal`);
				expect(await groups()).toEqual([]);
			}
		} finally {
			await client.close();
		}
	},
);

test("an expired job leaves Active when offline verification settles without a Gallery preview", async () => {
	const client = await connect(":memory:");
	try {
		const db = drizzle({ client });
		await initializeSchema(db, crypto.randomUUID());
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,expires_at)
			VALUES ('a','private','poyo',1,'{}','completed','fixture',10,20)`);
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,
			file_identity,digest,classification,available,candidate)
			VALUES ('a',1,${"a".repeat(32)},${crypto.randomUUID()},'image',1,'1/2/3',${"b".repeat(64)},'pending',1,0)`);
		const state = await historyState(db, () => true, 1000);
		const total = async (filter: "active" | "saved" | "attention") =>
			(await overviewPage(db, { filter }, state)).total;
		expect(await total("active")).toBe(1);
		expect(await total("attention")).toBe(0);
		await db.run(sql`UPDATE gallery_original SET classification='verified' WHERE job_id='a'`);
		await db.run(
			sql`UPDATE image_job SET save_outcome=json_object('captureSet',${crypto.randomUUID()}) WHERE id='a'`,
		);
		expect(await total("active")).toBe(1);
		await db.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id='a'`);
		expect(await total("active")).toBe(0);
		expect(await total("saved")).toBe(1);
		expect(await total("attention")).toBe(0);
		await db.run(sql`UPDATE gallery_original SET available=0 WHERE job_id='a'`);
		expect(await total("saved")).toBe(0);
		expect(await total("attention")).toBe(1);
	} finally {
		await client.close();
	}
});
