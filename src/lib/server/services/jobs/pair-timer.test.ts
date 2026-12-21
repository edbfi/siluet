import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { recordQueryHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { pairFixture } from "../queue/happywan-pair.fixture";
import { createJobTracking } from "./tracking";

async function pendingPair(f: DeliveryFixture) {
	const { job, dispatch } = await pairFixture(f.db);
	const store = providerStore(f.db);
	await store.save("toapis", dispatch.key, now, false, 0);
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		);
		await db.run(sql`UPDATE image_job SET contract=${job.contract} WHERE id=${job.id}`);
	});
	const timers = new Map<() => Promise<void>, number>();
	const c = { time: now, reads: 0, beforeReply: async () => {}, credential: async () => {} };
	const task = { object: "generation.task", model: "happywan", id: "pair_ack" };
	const track = () =>
		createJobTracking(
			f.db,
			{
				...store,
				credential: async (...args) => {
					await c.credential();
					return store.credential(...args);
				},
			},
			{
				now: () => c.time,
				random: () => 0,
				scheduleRead: () => {
					throw Error("ordinary poll");
				},
				offlinePair: {
					enabled: () => true,
					respond: () =>
						Response.json({ ...task, status: "queued", client_business_id: "assigned" }),
					status: async (id) => {
						c.reads++;
						await c.beforeReply();
						return Response.json({ ...task, id, status: "in_progress" });
					},
					statusTimer: (run, delay) => {
						timers.set(run, c.time + delay);
						return () => timers.delete(run);
					},
				},
			},
		);
	let jobs = track();
	try {
		await jobs.dispatchVideo(job.id, dispatch.key, dispatch.target, dispatch.proof);
	} catch (e) {
		await jobs.close();
		throw e;
	}
	return {
		id: job.id,
		c,
		timers,
		get jobs() {
			return jobs;
		},
		job: () => imageJobStore(f.db).get(job.id),
		async restart() {
			await jobs.close();
			jobs = track();
			await jobs.resume();
		},
		tick(at: number) {
			expect([...timers.values()]).toEqual([at]);
			const run = timers.keys().next().value;
			if (!run) throw Error("missing wake");
			return run;
		},
		async [Symbol.asyncDispose]() {
			await jobs.close();
		},
	};
}

test("a paired receipt schedules the next window across restart, stale wakes and shared holds", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const stale = h.tick(now + 5000);
	c.time += 2000;
	await stale();
	const early = h.tick(now + 5000);
	c.time = now + 600000;
	await h.restart();
	await early();
	expect(c.reads).toBe(0);
	const wake = h.tick(now + 900000);
	c.time = now + 900000;
	await f.db.use((db) => recordQueryHold(db, "toapis", c.time + 5000));
	await wake();
	expect(c.reads).toBe(0);
	expect((await h.job())?.next_read_at).toBe(now + 5000);
	const retry = h.tick(c.time + 5000);
	c.time += 5000;
	await retry();
	expect(c.reads).toBe(1);
	await h.tick(c.time + 5000)();
	expect(h.timers.size).toBe(0);
	expect(c.reads).toBe(1);
});

test("a stale Retry cannot consume the only wake of a waiting pair", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	h.c.time += 5000;
	const wake = h.tick(h.c.time);
	const retry = h.jobs.retryPair?.(
		{ id: h.id, digest: "stale", signature: "old", position: 2 },
		new AbortController().signal,
	);
	await wake();
	expect(await retry).toBeFalse();
	await h.tick(h.c.time)();
	expect(h.c.reads).toBe(1);
});

test.each(["timer", "Refresh"])(
	"the %s read and its overlapping caller share one paired request",
	async (first) => {
		await using f = await openDelivery();
		await using h = await pendingPair(f);
		const { c } = h;
		c.time += 5000;
		const wake = h.tick(c.time);
		const sent = Promise.withResolvers<void>(),
			finish = Promise.withResolvers<void>();
		c.beforeReply = () => {
			sent.resolve();
			return finish.promise;
		};
		const manual = () => h.jobs.refresh(h.id, "status");
		const reading = first === "timer" ? wake() : manual();
		await sent.promise;
		const overlap = first === "timer" ? manual() : wake();
		finish.resolve();
		await Promise.all([reading, overlap]);
		expect(c.reads).toBe(1);
		h.tick(c.time + 5000);
	},
);

test("Refresh still runs when an automatic credential check throws before sending", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	c.time += 5000;
	const check = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	c.credential = async () => {
		c.credential = async () => {};
		check.resolve();
		await finish.promise;
		throw Error("unavailable");
	};
	const reading = h.tick(c.time)();
	await check.promise;
	const manual = h.jobs.refresh(h.id, "status");
	finish.resolve();
	await Promise.all([manual, reading]);
	expect(c.reads).toBe(1);
	h.tick(c.time + 5000);
});

test("close drains an arming lookup and invalidates the outstanding callback", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const old = h.tick(now + 5000);
	const check = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	c.credential = () => {
		check.resolve();
		return finish.promise;
	};
	const restarting = h.restart();
	await check.promise;
	let released = false;
	const closing = h.jobs.close().then(() => expect(released).toBeTrue());
	await Bun.sleep(0);
	released = true;
	finish.resolve();
	await Promise.all([restarting, closing]);
	c.time += 5000;
	await old();
	expect(h.timers.size).toBe(0);
	expect(c.reads).toBe(0);
});
