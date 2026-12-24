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

test.each(["checking", "sending"] as const)(
	"a verified send observes a throttle while %s",
	async (phase) => {
		await using f = await openDelivery();
		const until = now + 90_000;
		const posts: number[] = [];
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
				blocked: async () => {},
				offlineHandoff: {
					async verified(db, maySend) {
						if (phase === "checking") void f.db.recordSubmitCooldown("poyo", until);
						await db.get(sql`SELECT 1`);
						if (!maySend(now)) return null;
						posts.push(now);
						void f.db.recordSubmitCooldown("poyo", until);
						return { time: now, receipt: Promise.resolve({ kind: "unknown" }) };
					},
					finish: (time) => time,
				},
			},
		);
		const sent = phase === "sending";
		expect(outcome).toEqual(
			sent
				? { result: { kind: "unknown" }, retryAt: 0, finished: now }
				: { blocked: "cooldown", until },
		);
		expect(posts).toHaveLength(Number(sent));
		expect(
			await f.db.use((db) => db.all(sql`SELECT started FROM provider_start WHERE kind='submit'`)),
		).toEqual(sent ? [{ started: now }] : []);
	},
);
