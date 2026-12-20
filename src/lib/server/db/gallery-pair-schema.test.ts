import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "@tursodatabase/database";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import type { StudioDatabase } from "./installation";
import { initializeSchema } from "./installation-schema";

const binding = `original-shared-pair-v1:${"a".repeat(64)}`;
let client: Awaited<ReturnType<typeof connect>>;
let db: StudioDatabase;

beforeEach(async () => {
	client = await connect(":memory:");
	db = drizzle({ client });
	await initializeSchema(db, crypto.randomUUID());
	await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,task_id)
		VALUES ('pair',${binding},'toapis',1,'{}','completed','happywan',0,'task'),
			('other',${binding},'toapis',1,'{}','completed','happywan',0,'another')`);
});

afterEach(async () => {
	await client.close();
});

const member = (position: number, id = "pair") =>
	sql`INSERT INTO gallery_pair_member(job_id,position,generation,due) VALUES (${id},${position},1,0)`;

async function refused(statement: SQL, reason = /CHECK/i) {
	const error = await db
		.run(statement)
		.execute()
		.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(Error);
	expect(String((error as Error).cause ?? error)).toMatch(reason);
}

test("only an acknowledged completed pair can acquire a member, whose job and position are fixed", async () => {
	await db.run(member(1));
	await refused(member(1), /UNIQUE/i);
	for (const position of [0, 1.5, 3]) await refused(member(position));
	await refused(sql`UPDATE gallery_pair_member SET position=2`, /identity/);
	await refused(sql`UPDATE gallery_pair_member SET job_id='other'`, /identity/);
	await db.run(member(2));
	await refused(member(1, "absent"), /completed/);
	for (const changes of [
		sql`state='waiting'`,
		sql`state='completed',task_id=NULL`,
		sql`task_id=''`,
		sql`task_id='invalid task'`,
		sql`task_id=${"task\0suffix"}`,
		sql`task_id='task',binding='original-shared-single-v4:example'`,
		sql`binding='original-shared-pair-damaged'`,
		sql`binding='original-shared-pair-v2:unknown'`,
		sql`binding='original-shared-pair-v1:'`,
		sql`binding=${`original-shared-pair-v1:${"A".repeat(64)}`}`,
		sql`binding=${`${binding}\0suffix`}`,
	]) {
		await db.run(sql`UPDATE image_job SET ${changes} WHERE id='other'`);
		await refused(member(1, "other"), /completed/);
	}
});

const update = (changes: SQL, position = 1) =>
	sql`UPDATE gallery_pair_member SET ${changes} WHERE position=${position}`;

test("each intent has a generation, cause, bounded retries and at most one unique active attempt", async () => {
	await db.run(member(1));
	await db.run(member(2));
	const attempt = crypto.randomUUID();
	for (const changes of [
		sql`generation=0`,
		sql`generation=1.5`,
		sql`generation=9007199254740992`,
		sql`cause='refresh'`,
		sql`due=-1`,
		sql`due=0.5`,
		sql`due=9007199254740992`,
		sql`tries=-1`,
		sql`tries=0.5`,
		sql`tries=3`,
		sql`due=NULL,tries=4`,
		sql`hold='failed'`,
		sql`due=NULL,hold='unexpected'`,
		sql`outcome='unexpected'`,
		sql`attempt=${attempt}`,
		sql`claimed_at=1`,
		sql`attempt='',claimed_at=1`,
		sql`attempt=${`${attempt}\0extra`},claimed_at=1`,
		sql`attempt=${attempt},claimed_at=0.5`,
		sql`attempt=${attempt},claimed_at=-1`,
		sql`attempt=${attempt},claimed_at=1,due=NULL`,
	])
		await refused(update(changes));
	const claim = sql`attempt=${attempt},claimed_at=1,tries=2`;
	await db.run(update(claim));
	await refused(update(claim, 2), /UNIQUE/i);
	const frame = crypto.randomUUID();
	await db.run(update(sql`attempt=${frame},claimed_at=1`, 2));
	await db.run(
		update(sql`attempt=NULL,claimed_at=NULL,due=NULL,tries=3,hold='failed',outcome='failed'`),
	);
	await db.run(update(sql`hold=NULL,tries=0,due=2,generation=2,cause='retry',outcome='pending'`));
	expect(await db.get(sql`SELECT attempt,tries FROM gallery_pair_member WHERE position=2`)).toEqual(
		{ attempt: frame, tries: 0 },
	);
	await db.run(
		update(sql`attempt=NULL,claimed_at=NULL,due=NULL,hold='failed',outcome='missing'`, 2),
	);
	await db.run(
		update(sql`generation=3,cause='download-again',due=3,hold=NULL,outcome='pending'`, 2),
	);
});

test("member details are an optional JSON object with typed retry cutoff and reason", async () => {
	await db.run(member(1));
	await db.run(update(sql`details='{"retryUntil":123,"reason":"disk"}'`));
	for (const json of [
		"not json",
		"{}\0extra",
		JSON.stringify({ reason: "disk\0extra" }),
		'{"reason":"disk","reason":"disk\\u0000extra"}',
		'{"retryUntil":123,"retryUntil":-1}',
		"null",
		"[]",
		'{"retryUntil":"123"}',
		'{"retryUntil":-1}',
		'{"retryUntil":0.5}',
		'{"retryUntil":9007199254740992}',
		'{"reason":2}',
		'{"reason":""}',
	])
		await refused(update(sql`details=${json}`));
});

test("only a settled member can publish a complete revision with position-specific display bounds", async () => {
	await db.run(member(1));
	await db.run(member(2));
	const video = sql`revision=${"b".repeat(32)},width=1920,height=1088,duration_ms=46000,saved_at=1,outcome='saved'`;
	const frame = sql`revision=${"c".repeat(32)},width=5000,height=4000,saved_at=1,outcome='saved'`;
	await refused(update(sql`width=1`));
	await refused(update(sql`duration_ms=1`));
	await refused(update(video));
	await refused(update(sql`due=NULL,hold='failed',${video}`));
	await refused(update(sql`due=NULL,${frame}`));
	await db.run(update(sql`due=NULL,${video}`));
	await db.run(update(sql`due=NULL,${frame}`, 2));
	for (const changes of [
		sql`width=NULL`,
		sql`height=NULL`,
		sql`width=0`,
		sql`height=0.5`,
		sql`saved_at=NULL`,
		sql`saved_at=-1`,
		sql`saved_at=1.5`,
		sql`revision=NULL`,
		sql`revision='short'`,
		sql`revision=${`${"a".repeat(32)}\0extra`}`,
		sql`revision=${"z".repeat(32)}`,
		sql`outcome='failed'`,
	])
		await refused(update(changes));
	for (const changes of [
		sql`width=1921`,
		sql`height=2207,width=1`,
		sql`duration_ms=NULL`,
		sql`duration_ms=0`,
		sql`duration_ms=1.5`,
		sql`duration_ms=46001`,
	])
		await refused(update(changes));
	for (const changes of [sql`height=4001`, sql`height=1,width=16385`, sql`duration_ms=1`]) {
		await refused(update(changes, 2));
	}
	await db.run(update(sql`height=2206,width=1,duration_ms=1`));
	await db.run(update(sql`width=16384,height=1`, 2));
	await db.run(
		sql`UPDATE gallery_pair_member SET revision=NULL,width=NULL,height=NULL,duration_ms=NULL,saved_at=NULL`,
	);
	expect(
		await db.all(sql`SELECT position,outcome FROM gallery_pair_member ORDER BY position`),
	).toEqual([
		{ position: 1, outcome: "saved" },
		{ position: 2, outcome: "saved" },
	]);
});
