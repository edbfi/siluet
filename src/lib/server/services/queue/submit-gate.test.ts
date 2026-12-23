import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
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
				verified: async () =>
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
