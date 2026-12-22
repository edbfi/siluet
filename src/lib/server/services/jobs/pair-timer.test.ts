import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { recordQueryHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { pairFixture } from "../queue/happywan-pair.fixture";
import { pairPolling } from "./pair-polling";
import { createJobTracking } from "./tracking";

async function pendingPair(f: DeliveryFixture, count = 1) {
	const pairs = [await pairFixture(f.db)];
	while (pairs.length < count) pairs.push(await pairFixture(f.db));
	const [{ job, dispatch }] = pairs as [(typeof pairs)[number]];
	const store = providerStore(f.db);
	await store.save("toapis", dispatch.key, now, false, 0);
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		);
		for (const { job } of pairs)
			await db.run(sql`UPDATE image_job SET contract=${job.contract} WHERE id=${job.id}`);
	});
	const timers = new Map<() => Promise<void>, number>();
	const c = {
		time: now,
		reads: 0,
		sent: [] as { id: string; at: number }[],
		enabled: true,
		beforeReply: async () => {},
		credential: async () => {},
	};
	const task = { object: "generation.task", model: "happywan" };
	let accepted = 0;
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
					enabled: () => c.enabled,
					respond: () =>
						Response.json({
							...task,
							id: `pair_ack_${++accepted}`,
							status: "queued",
							client_business_id: "assigned",
						}),
					status: async (id) => {
						c.reads++;
						c.sent.push({ id, at: c.time });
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
		for (const { job, dispatch } of pairs)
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

test("a pair refused just before the shared limit frees keeps its timer", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	c.time += 5000;
	await f.db.use((db) => recordQueryHold(db, "toapis", c.time + 1));
	// The hold ends during the key lookup that follows the refusal.
	c.credential = async () => {
		c.credential = async () => {};
		c.time += 1;
	};
	await h.tick(now + 5000)();
	expect(c.reads).toBe(0);
	const retry = h.tick(c.time + 1000);
	c.time += 1000;
	await retry();
	expect(c.reads).toBe(1);
});

test.each(["instant", "slow"])(
	"overdue pairs with %s lookups share the query limit and keep their timers",
	async (lookup) => {
		await using f = await openDelivery();
		const count = 5;
		await using h = await pendingPair(f, count);
		const { c } = h;
		c.time += 60000;
		await h.restart();
		expect([...h.timers.values()]).toEqual(Array(count).fill(c.time));
		// A slow key lookup lasts until a full query window frees, the worst case for a refused pair.
		c.credential = async () => {
			if (lookup === "instant") return;
			const full = c.sent.filter(({ at }) => at > c.time - 1000);
			if (full.length >= 2) c.time = (full.at(-2)?.at ?? 0) + 1000;
		};
		const handled: string[] = [];
		while (c.reads < 3 * count) {
			expect(h.timers.size).toBe(count);
			c.time = Math.max(c.time, Math.min(...h.timers.values()));
			const due = new Map(
				(
					await f.db.use((db) =>
						db.all<{ task_id: string; next_read_at: number }>(
							sql`SELECT task_id,next_read_at FROM image_job`,
						),
					)
				).map((job) => [job.task_id, job.next_read_at]),
			);
			const before = c.sent.length;
			await Promise.all([...h.timers].filter(([, at]) => at <= c.time).map(([wake]) => wake()));
			handled.push(...c.sent.slice(before).map(({ id }) => `${id} due ${due.get(id)}`));
		}
		expect(new Set(handled).size).toBe(handled.length);
		expect(new Set(c.sent.map(({ id }) => id)).size).toBe(count);
		for (const [i, { at }] of c.sent.entries())
			expect(at - (c.sent[i - 2]?.at ?? 0)).toBeGreaterThanOrEqual(1000);
		expect(h.timers.size).toBe(count);
	},
);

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

async function failOnce(h: Awaited<ReturnType<typeof pendingPair>>) {
	const { c } = h;
	c.time = now + 5000;
	const wake = h.tick(c.time);
	// Fail the reader, which reports a refusal, and then the timer's own check.
	c.credential = async () => {
		throw Error("unavailable");
	};
	await wake();
	c.credential = async () => {};
	expect(c.reads).toBe(0);
	return h.tick(c.time + 1000);
}

test.each(["retry", "Refresh"])(
	"a check that throws once is replaced by the next %s",
	async (next) => {
		await using f = await openDelivery();
		await using h = await pendingPair(f);
		const { c } = h;
		const retry = await failOnce(h);
		expect((await h.jobs.detail(h.id))?.job).toMatchObject({
			tracking: "automatic",
			canRefresh: true,
			message: "Automatic status checks are on.",
		});
		c.time += 1000;
		if (next === "Refresh") await h.jobs.refresh(h.id, "status");
		await retry();
		expect(c.reads).toBe(1);
		h.tick(c.time + 5000);
	},
);

test("repeated failures slow to the ordinary interval, rest between spans and end with the cycle", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const close = now + 600000;
	const failed = async () => {
		throw Error("unavailable");
	};
	c.credential = failed;
	const step = async (at: number) => {
		const wake = h.tick(at);
		c.time = at;
		await wake();
	};
	await step(now + 5000);
	for (const wait of [1000, 2000, 4000, 5000]) await step(c.time + wait);
	const last = h.tick(c.time + 5000);
	c.time = close - 1;
	await last();
	h.tick(close + 300000);
	c.credential = async () => {};
	expect((await h.jobs.detail(h.id))?.job).toMatchObject({
		tracking: "resting",
		checksResumeAt: close + 300000,
	});
	c.credential = failed;
	await step(close + 300000);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET expires_at=${c.time + 9000}`));
	await step(c.time + 5000);
	expect(h.timers.size).toBe(0);
	expect(c.reads).toBe(0);
	expect((await h.jobs.detail(h.id))?.job?.tracking).not.toBe("automatic");
});

test("an early retry callback waits out the remaining delay", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const early = await failOnce(h);
	const at = c.time + 1000;
	c.time += 1;
	await early();
	expect(c.reads).toBe(0);
	const wake = h.tick(at);
	c.time = at;
	c.credential = async () => {
		throw Error("unavailable");
	};
	await wake();
	expect(c.reads).toBe(0);
	// Waking early does not restart the backoff.
	c.credential = async () => {};
	const next = h.tick(at + 2000);
	c.time = at + 2000;
	await next();
	expect(c.reads).toBe(1);
});

test("a sent read whose due time was put back does not send again", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	c.time += 5000;
	c.beforeReply = async () => {
		await f.db.use((db) => db.run(sql`UPDATE image_job SET next_read_at=${c.time}`));
	};
	await h.tick(c.time)();
	expect(c.reads).toBe(1);
	expect(h.timers.size).toBe(0);
});

test("a completed refusal after a throwing check stops the timer", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const retry = await failOnce(h);
	c.time += 1000;
	await providerStore(f.db).remove("toapis", false, c.time);
	await retry();
	expect(c.reads).toBe(0);
	expect(h.timers.size).toBe(0);
});

test.each([
	"earlier clock",
	"frozen clock",
	"removed key",
	"replaced key",
	"changed claim",
	"isolated claim",
	"lost access",
	"disabled fixture",
	"shutdown",
])("a wake with %s stops without a request", async (change) => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c } = h;
	const wake = h.tick(now + 5000);
	const set = (value: ReturnType<typeof sql>) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET ${value}`));
	if (change === "earlier clock") c.time -= 1;
	else if (change !== "frozen clock") c.time += 5000;
	if (change === "removed key") await providerStore(f.db).remove("toapis", false, c.time);
	else if (change === "replaced key")
		await providerStore(f.db).save("toapis", "replacement", c.time, false, 1);
	else if (change === "changed claim") await set(sql`contract=replace(contract,'"','" ')`);
	else if (change === "isolated claim") await set(sql`save_tries=1`);
	else if (change === "lost access") await set(sql`pause_reason='authorization'`);
	else if (change === "disabled fixture") c.enabled = false;
	else if (change === "shutdown") await h.jobs.close();
	await wake();
	expect(c.reads).toBe(0);
	expect(h.timers.size).toBe(0);
});

// Drive the timer alone, so the job lookup itself can fail.
async function lonePair(f: DeliveryFixture, h: Awaited<ReturnType<typeof pendingPair>>) {
	const job = await h.job();
	if (!job) throw Error("missing job");
	const unavailable = async (): Promise<never> => {
		throw Error("unavailable");
	};
	const d = {
		time: now,
		reads: 0,
		job: job as ImageJob,
		lookup: unavailable as () => Promise<void>,
	};
	const timers = new Map<() => Promise<void>, number>();
	const inFlight = new Map<string, Promise<null>>();
	const installation = { ...f.db };
	const polling = pairPolling<null>(
		installation as Installation,
		() => d.time,
		(run, delay) => {
			timers.set(run, d.time + delay);
			return () => timers.delete(run);
		},
		() => true,
		(work) => work,
		inFlight,
		async () => {
			await d.lookup();
			return d.job;
		},
		async () => true,
		async (_job, _since, _clock, _live, sent) => {
			sent();
			d.reads++;
			d.job = { ...d.job, next_read_at: d.time + 5000 };
		},
	);
	return {
		d,
		timers,
		polling,
		inFlight,
		unavailable,
		installation,
		arm: () => polling.arm(h.id),
		/** Run the only wake, due after `wait`. */
		async step(wait: number) {
			expect([...timers.values()]).toEqual([d.time + wait]);
			d.time += wait;
			await [...timers.keys()][0]?.();
		},
	};
}

test("an unreadable job backs off, recovers to one read and starts again at one window", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { d, arm, step, unavailable, inFlight } = await lonePair(f, h);
	d.time = now + 5000;
	await arm();
	for (const wait of [1000, 2000, 4000, 5000]) await step(wait);
	expect(d.reads).toBe(0);
	// The wake can load the job, but the lookup after its read fails.
	let lookups = 0;
	d.lookup = async () => {
		if (++lookups === 2) await unavailable();
	};
	await step(5000);
	expect(d.reads).toBe(1);
	// A sent read ends the run of failures. The next wake finds the stored due time.
	d.job = { ...d.job, next_read_at: d.time + 9000 };
	lookups = 0;
	d.lookup = async () => {
		if (++lookups === 1) await unavailable();
	};
	await step(1000);
	// So does a definite later wake.
	d.lookup = unavailable;
	await step(8000);
	// And waiting for a busy job.
	const key = `pair:${h.id}`;
	inFlight.set(
		key,
		Promise.resolve(null).finally(() => inFlight.delete(key)),
	);
	await step(1000);
	await step(1000);
	await step(2000);
	expect(d.reads).toBe(1);
});

test("an unreadable job stops at its last known cutoff", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { d, timers, arm, step, unavailable } = await lonePair(f, h);
	d.job = { ...d.job, expires_at: now + 17000 };
	d.lookup = async () => {};
	await arm();
	d.lookup = unavailable;
	for (const wait of [5000, 1000, 2000, 4000]) await step(wait);
	expect(timers.size).toBe(0);
	// Arming the timer again does not forget it.
	d.time = now + 16000;
	await arm();
	expect(timers.size).toBe(0);
	expect(d.reads).toBe(0);
});

test("a restart keeps the listed cutoff when the next lookup fails", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c, timers } = h;
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET expires_at=${now + 6500} WHERE id=${h.id}`),
	);
	c.time = now + 5000;
	const { use } = f.db;
	let storage: "ready" | "listed" | "failed once" | "down" = "ready";
	f.db.use = async (work) => {
		if (storage === "listed" || storage === "down") {
			if (storage === "listed") storage = "failed once";
			throw Error("unavailable");
		}
		const result = await use(work);
		// The first lookup after startup lists the job is the timer's own.
		if (storage === "ready" && Array.isArray(result) && result.some((row) => row?.id === h.id))
			storage = "listed";
		return result;
	};
	try {
		await h.restart();
		expect(String(storage)).toBe("failed once");
		storage = "down";
		const wake = h.tick(c.time + 1000);
		c.time += 1000;
		await wake();
		expect(timers.size).toBe(0);
	} finally {
		f.db.use = use;
	}
	expect(c.reads).toBe(0);
});

test("an acknowledged pair keeps its polling window when the first lookup fails", async () => {
	await using f = await openDelivery();
	const { use } = f.db;
	let storage: "ready" | "acknowledged" | "down" = "ready";
	f.db.use = async (work) => {
		if (storage !== "ready") throw Error("unavailable");
		const result = await use(work);
		// The next lookup after the receipt is the timer's own.
		if ((result as ImageJob | undefined)?.task_id) storage = "acknowledged";
		return result;
	};
	try {
		await using h = await pendingPair(f);
		expect(String(storage)).toBe("acknowledged");
		const wake = h.tick(now + 1000);
		// The checks rest from ten to fifteen minutes after the acknowledgement.
		h.c.time = now + 599500;
		await wake();
		h.tick(now + 900000);
		expect(h.c.reads).toBe(0);
		storage = "ready";
	} finally {
		f.db.use = use;
	}
});

test.each([
	["shutdown", "retry"],
	["earlier clock", "retry"],
	["frozen clock", "retry"],
	["shutdown", "lookup"],
	["earlier clock", "lookup"],
])("%s ends an unreadable job's pending %s", async (change, stage) => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { d, timers, polling, arm, unavailable } = await lonePair(f, h);
	const stop = () => {
		if (change === "shutdown") polling.close();
		else if (change === "earlier clock") d.time -= 1;
	};
	if (stage === "lookup") {
		d.lookup = async () => {
			stop();
			await unavailable();
		};
		await arm();
	} else {
		await arm();
		const [wake] = timers.keys();
		expect(timers.size).toBe(1);
		if (change === "shutdown") d.time += 1000;
		stop();
		await wake?.();
	}
	expect(timers.size).toBe(0);
	expect(d.reads).toBe(0);
});

test.each([
	[-1, 0],
	[8.64e15 - 1000, 1],
	[8.64e15 - 999, 0],
	[8.64e15, 0],
	[8.64e15 + 1, 0],
])("an unreadable job at clock %i arms %i retries", async (time, armed) => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { d, timers, arm } = await lonePair(f, h);
	d.time = time;
	await arm();
	expect([...timers.values()]).toEqual(Array(armed).fill(8.64e15));
});

test("a throwing check does not retry a job that has already stopped", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { d, timers, arm, installation, unavailable } = await lonePair(f, h);
	d.lookup = async () => {};
	installation.use = unavailable;
	await arm();
	expect(timers.size).toBe(1);
	d.job = { ...d.job, pause_reason: "authorization" };
	await arm();
	expect(timers.size).toBe(0);
});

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
