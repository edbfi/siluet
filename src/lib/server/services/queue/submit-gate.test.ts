import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { createSubmitGate } from "./submit-gate";

test.each([true, false])("a direct handoff keeps its start only when sent: %p", async (sent) => {
	await using f = await openDelivery();
	const blocked: unknown[] = [];
	const outcome = await createSubmitGate(
		f.db,
		() => now,
		() => 0,
	)(
		"poyo",
		Infinity,
		1,
		() => {
			throw Error("ordinary send");
		},
		{
			allowed: async () => true,
			blocked: async (_, reason, until) => {
				blocked.push([reason, until]);
			},
			offlineHandoff: {
				pro: async () =>
					sent ? { time: now + 700, receipt: Promise.resolve({ kind: "unknown" }) } : null,
				finish: (time) => time + 900,
			},
		},
	);
	expect(outcome).toEqual(
		sent
			? { result: { kind: "unknown" }, retryAt: 0, finished: now + 900 }
			: { blocked: "interrupted" },
	);
	expect(blocked).toEqual(sent ? [] : [["interrupted", null]]);
	expect(
		await f.db.use((db) => db.all(sql`SELECT started FROM provider_start WHERE kind='submit'`)),
	).toEqual(sent ? [{ started: now + 700 }] : []);
});

test("a refused dispatch check records its latest safe time", async () => {
	await using f = await openDelivery();
	const id = crypto.randomUUID();
	await f.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			VALUES(${id},${"a".repeat(64)},'poyo',1,'{"status":"unknown"}','submitting','gpt-image-2',${now})`),
	);
	const store = imageJobStore(f.db);
	expect(await store.beginDispatch(id, "poyo", now + 10, async () => true)).toBeDefined();
	const refuse = async () => ({ interruptedAt: now + 40 });
	expect(await store.recordBefore(id, "20", now + 20, refuse)).toBeFalse();
	expect(await store.get(id)).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		submission_recorded_at: now + 40,
		wallet_before: null,
		wallet_open: 0,
	});
});
