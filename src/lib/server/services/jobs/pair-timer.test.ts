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
	const initial = h.tick(now + 5000);
	c.time += 2000;
	await initial();
	const stale = h.tick(now + 5000);
	c.time = now + 600000;
	await h.restart();
	await stale();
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
		c.time += 100;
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
	c.credential = async () => {
		c.credential = async () => {};
		throw Error("unavailable");
	};
	const reading = h.tick(c.time)();
	const manual = h.jobs.refresh(h.id, "status");
	await Promise.all([manual, reading]);
	expect(c.reads).toBe(1);
	h.tick(c.time + 5000);
});

test("a reply that settles before its handoff time stops the timer", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	c.time += 5000;
	const wake = h.tick(c.time);
	c.credential = async () => {
		c.time += 1000;
		c.credential = async () => {};
	};
	c.beforeReply = async () => {
		c.time -= 1;
	};
	await wake();
	expect(c.reads).toBe(1);
	expect(h.timers.size).toBe(0);
});

test.each(["earlier clock", "frozen clock", "removed key", "failed check"])(
	"a wake with %s stops without a request",
	async (change) => {
		await using f = await openDelivery();
		await using h = await pendingPair(f);
		const { c } = h;
		const wake = h.tick(now + 5000);
		if (change === "removed key") {
			c.time += 5000;
			await providerStore(f.db).remove("toapis", false, c.time);
		} else if (change === "failed check") {
			c.time += 5000;
			c.credential = async () => {
				c.credential = async () => {};
				throw Error("unavailable");
			};
		} else if (change === "earlier clock") c.time -= 1;
		await wake();
		expect(c.reads).toBe(0);
		expect(h.timers.size).toBe(0);
	},
);

test("Refresh sees the failure of the timer read it joined", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	c.time += 5000;
	const wake = h.tick(c.time);
	const sent = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	c.beforeReply = async () => {
		sent.resolve();
		await finish.promise;
		await f.db.use((db) =>
			db.run(
				sql`CREATE TRIGGER refuse_status BEFORE UPDATE ON image_job BEGIN SELECT RAISE(ABORT,'refused'); END`,
			),
		);
	};
	const reading = wake();
	await sent.promise;
	const joined = h.jobs.refresh(h.id, "status").then(
		() => "settled",
		() => "failed",
	);
	finish.resolve();
	expect(await joined).toBe("failed");
	await reading;
	expect(c.reads).toBe(1);
	await f.db.use((db) => db.run(sql`DROP TRIGGER refuse_status`));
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

test("Jobs detail shows only eligible checks while the overview points to detail", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const detail = async () => (await h.jobs.detail(h.id))?.job;
	const wake = h.tick(now + 5000);
	expect(await detail()).toMatchObject({
		tracking: "automatic",
		canRefresh: true,
		nextReadAt: now + 5000,
		message: "Automatic status checks are on.",
	});
	expect((await h.jobs.overview()).items[0]).toMatchObject({
		anchor: {
			tracking: "detail",
			canRefresh: false,
			message: "Open the job for status check details.",
		},
	});
	const later = now + 900000;
	await f.db.use((db) => recordQueryHold(db, "toapis", now + 600000));
	expect(await detail()).toMatchObject({
		tracking: "resting",
		checksResumeAt: later,
		canRefresh: true,
		nextReadAt: now + 600000,
	});
	await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${later - 86400000}`));
	expect(await detail()).toMatchObject({
		tracking: "unscheduled",
		checksResumeAt: null,
		canRefresh: true,
		message: "Check the ToAPIs model list again to keep automatic checks running.",
	});
	await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${now - 86400000}`));
	expect(await detail()).toMatchObject({
		tracking: "unscheduled",
		canRefresh: false,
		nextReadAt: null,
		message: "Check the ToAPIs model list again before refreshing this task.",
	});
	expect(h.tick(now + 5000)).toBe(wake);
	expect(h.c.reads).toBe(0);
});

test("Jobs detail follows a check in progress, a failed key lookup and the end of polling", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const detail = async () => (await h.jobs.detail(h.id))?.job;
	c.credential = async () => {
		throw Error("unavailable");
	};
	expect(await detail()).toMatchObject({
		tracking: "unscheduled",
		canRefresh: false,
		nextReadAt: null,
		message: "Refresh status is unavailable for this task.",
	});
	c.credential = async () => {};
	c.time = now + 5000;
	const sent = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<void>();
	c.beforeReply = () => {
		sent.resolve();
		return reply.promise;
	};
	const reading = h.tick(c.time)();
	await sent.promise;
	try {
		expect(await detail()).toMatchObject({
			tracking: "automatic",
			checksResumeAt: null,
			message: "Checking status now.",
		});
	} finally {
		reply.resolve();
		await reading;
	}
	await f.db.use((db) => db.run(sql`UPDATE image_job SET expires_at=${c.time} WHERE id=${h.id}`));
	expect(await detail()).toMatchObject({
		tracking: "manual",
		checksResumeAt: null,
		trackingEnd: expect.any(String),
	});
});

test.each([
	[
		"rollback",
		now + 500,
		"No automatic check is scheduled. Use Refresh status to check this task manually.",
	],
	[
		"stale model list",
		now + 5001,
		"Check the ToAPIs model list again to keep automatic checks running.",
	],
])("Jobs promises no check after a %s during the key lookup", async (_, later, message) => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	await f.db.use((db) =>
		db.run(sql`UPDATE provider_inventory SET checked_at=${now + 5001 - 86400000}`),
	);
	c.time = now + 1000;
	await h.restart();
	const wake = h.tick(now + 5000);
	c.credential = async () => {
		c.credential = async () => {};
		c.time = later;
	};
	expect((await h.jobs.detail(h.id))?.job).toMatchObject({
		tracking: "unscheduled",
		checksResumeAt: null,
		canRefresh: true,
		message,
	});
	await wake();
	expect(c.reads).toBe(0);
});

test("a missing key takes precedence over a pause only on authenticated pair detail", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const detail = async () => (await h.jobs.detail(h.id))?.job;
	const pause = (reason: string) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET pause_reason=${reason} WHERE id=${h.id}`));
	for (const reason of ["held-contract", "credential-changed"]) {
		await pause(reason);
		expect(await detail()).toMatchObject({
			tracking: "unscheduled",
			canRefresh: true,
			nextReadAt: now + 5000,
			message: "No automatic check is scheduled. Use Refresh status to check this task manually.",
		});
	}
	await pause("authorization");
	expect(await detail()).toMatchObject({
		tracking: "paused",
		canRefresh: true,
		nextReadAt: now + 5000,
		message: expect.stringMatching(
			/denied access.*Use Refresh status to check this task manually\.$/,
		),
	});
	await providerStore(f.db).save("toapis", "replacement", now + 1, false, 1);
	h.c.time = now + 1;
	expect(await detail()).toMatchObject({
		tracking: "paused",
		canRefresh: false,
		nextReadAt: null,
		message: "Status and downloads of unsaved results require the original API key for this job.",
	});
	await pause("private-task-id");
	const hidden = await detail();
	expect(hidden).toMatchObject({
		tracking: "paused",
		canRefresh: false,
		nextReadAt: null,
		message: expect.stringContaining("Refresh status is unavailable for this task."),
	});
	expect(hidden?.message).not.toContain("original API key");
	expect(h.c.reads).toBe(0);
});
