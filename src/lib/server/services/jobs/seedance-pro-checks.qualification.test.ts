import { expect, test } from "bun:test";
import { type SQL, sql } from "drizzle-orm";
import { seedancePreloadReady } from "../../../../../tests/fixtures/seedance-preload";
import { withSeedanceRequest } from "../../../../../tests/fixtures/seedance-request";
import { jobDetails } from "../../../../routes/jobs/rows.server";
import { recordProviderStart, recordQueryHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import {
	acceptedTrial,
	addDraftMember,
	balance,
	balancePath,
	claimTrial,
	day,
	due,
	expectReserved,
	finished,
	key,
	limited,
	openDelivery,
	type Reader,
	resultUrl,
	sentAt,
	stampedSuite,
	status,
	statusPath,
	submitPath,
	task,
	wire,
} from "./seedance-pro.fixture";
import { otherStamp, sealFor } from "./seedance-pro-save.fixture";
import { createJobTracking } from "./tracking";

// The first span ends ten minutes after acknowledgement, then rests and spans last five each.
const rest = sentAt + 600_000;
const second = rest + 300_000;
const secondRest = second + 300_000;
const third = secondRest + 300_000;
const ended = sentAt + 3 * day;

/** Jobs as the archive runs it, with a hand-driven clock and timers. */
function openJobs(f: DeliveryFixture, time = sentAt) {
	const control = {
		time,
		enabled: true,
		random: 0,
		now: () => control.time,
		reply: async (): Promise<Response> => status("running"),
		credential: async () => {},
		handoff: () => {},
		storage: () => {},
	};
	type Timer = { at: number; run: () => Promise<void> };
	const timers: Timer[] = [];
	const requests: string[] = [];
	const events: unknown[] = [];
	wire.send = async (url) => {
		const { pathname } = new URL(url);
		requests.push(pathname);
		if (pathname === statusPath) return control.reply();
		return pathname === balancePath
			? balance()
			: Response.json({ code: 200, data: { task_id: task } });
	};
	const creds = providerStore(f.db);
	const use: typeof f.db.use = async (work) => {
		control.storage();
		return f.db.use(work);
	};
	const jobs = createJobTracking(
		Object.assign(Object.create(f.db), { use }),
		{
			...creds,
			credential: async (...args) => {
				await control.credential();
				return creds.credential(...args);
			},
		},
		{
			now: () => control.now(),
			random: () => control.random,
			scheduleRead: (run, delay) => {
				const timer = { at: control.now() + delay, run };
				timers.push(timer);
				return () => {
					if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
				};
			},
			fetch: async () => {
				requests.push("ordinary");
				throw Error("ordinary");
			},
			offlinePro: {
				enabled: () => control.enabled && seedancePreloadReady(),
				request: (send, allowed) => {
					control.handoff();
					return withSeedanceRequest(send, allowed);
				},
			},
			onDelivery: (_id, link) => events.push(link && "url" in link ? link.url : link),
			onResultLinksChanged: () => events.push("links"),
		},
	);
	return {
		control,
		jobs,
		requests,
		events,
		/** When each armed check will wake. */
		armed: () => timers.map((timer) => timer.at),
		/** Let the only armed check wake, on time unless `at` says otherwise. */
		async wake(at?: number) {
			const [timer] = timers.splice(0, 1);
			if (!timer || timers.length) throw Error("Expected one armed check");
			control.time = at ?? timer.at;
			await timer.run();
		},
		async page(id: string) {
			const job = (await jobs.detail(id))?.job;
			if (!job) throw Error("Missing job page");
			const shown = jobDetails(job, { now: control.time, detail: true, retryRemoval: false });
			const text = JSON.stringify([shown, job.message]);
			if (!job.canRefresh) expect(text).not.toMatch(/refresh/i);
			return { tracking: job.tracking, canRefresh: job.canRefresh, text };
		},
		async [Symbol.asyncDispose]() {
			await jobs.close();
		},
	};
}

const move = (f: DeliveryFixture, statement: SQL) => f.db.use((db) => db.run(statement));

stampedSuite("Seedance Pro automatic checks", () => {
	test("a sent trial is checked every 2 to 5 seconds until it completes", async () => {
		await using f = await openDelivery();
		const { id, target, proof, current } = await claimTrial(f);
		await using s = openJobs(f);
		await s.jobs.dispatchVideo(id, key, target, proof);
		expect(s.requests.splice(0)).toEqual([balancePath, submitPath]);
		expect(s.armed()).toEqual([due]);
		const steps: [() => Promise<Response>, number, number][] = [
			[async () => status("not_started"), 0, 2000],
			[async () => status("running"), 0.9999, 5000],
			// Errors back off on their own, and a provider limit is kept exactly.
			[async () => new Response(null, { status: 500 }), 0, 4000],
			[() => Promise.reject(Error("lost")), 0, 8000],
			[async () => status("running"), 0, 2000],
			[async () => limited(), 0, 90_000],
			[async () => status("running"), 0, 2000],
		];
		for (const [reply, random, wait] of steps) {
			Object.assign(s.control, { reply, random });
			await s.wake();
			expect(s.armed()).toEqual([s.control.time + wait]);
			expect(await s.page(id)).toMatchObject({ tracking: "automatic", canRefresh: false });
		}
		expect(s.events).toEqual([]);
		s.control.reply = async () => finished();
		await s.wake();
		await Bun.sleep(0);
		expect(await current()).toMatchObject({ state: "completed", completion_seen: 1 });
		expect(s.events).toEqual(["links", resultUrl]);
		expect(s.armed()).toEqual([]);
		expect(s.requests).toEqual(Array(steps.length + 1).fill(statusPath));
		expect(await s.page(id)).toMatchObject({ tracking: "done", canRefresh: true });
	});

	test("checks rest between spans and end after three days", async () => {
		await using f = await openDelivery();
		const { id, change } = await acceptedTrial(f);
		await using s = openJobs(f, due);
		await change(sql`next_read_at=${rest - 1000}`);
		await s.jobs.resume();
		await s.wake();
		// An ordinary delay never carries a check past the span it began in.
		expect(s.armed()).toEqual([second]);
		s.control.time = rest;
		const page = await s.page(id);
		expect(page.tracking).toBe("resting");
		expect(page.text).toContain("Checking again at");
		await s.wake();
		expect(s.armed()).toEqual([second + 2000]);
		await s.wake(secondRest - 1);
		expect(s.armed()).toEqual([third]);
		expect(s.requests).toEqual(Array(3).fill(statusPath));
		await s.wake(ended);
		expect(s.armed()).toEqual([]);
		expect(s.requests).toHaveLength(3);
		const last = await s.page(id);
		expect(last.tracking).toBe("manual");
		expect(last.text).toContain("result window ended");
	});

	// Each check is armed at one moment and wakes at another.
	const wakes: [string, number, number, "sent" | number | null][] = [
		["early in a span", due + 60_000, due + 59_999, due + 60_000],
		["late in its span", due + 60_000, rest - 1, "sent"],
		["late, in the rest", rest - 1000, rest, second],
		["late, at the end of the rest", rest - 1000, second - 1, second],
		["late by a whole rest", rest - 1000, second, "sent"],
		["early in the rest", second, rest + 1, second],
		["after the clock moved back during a rest", second, rest + 50_000, second],
		["after the clock moved back into the first span", second, rest - 10, second],
		["before the last update", due + 60_000, sentAt - 5000, due + 60_000],
		["after three days", ended - 1000, ended, null],
	];
	test.each(wakes)("a check that wakes %s", async (_name, next, woke, want) => {
		await using f = await openDelivery();
		const { change, current } = await acceptedTrial(f);
		await change(sql`next_read_at=${next}`);
		const before = await current();
		await using s = openJobs(f, next - 1000);
		await s.jobs.resume();
		expect(s.armed()).toEqual([next]);
		await s.wake(woke);
		if (want === "sent") {
			expect(s.requests).toEqual([statusPath]);
			return expect(s.armed()).toHaveLength(1);
		}
		expect(s.requests).toEqual([]);
		expect(s.armed()).toEqual(want === null ? [] : [want]);
		expect(await current()).toEqual(before);
	});

	test("a clock that moved back waits for a due row's last update", async () => {
		await using f = await openDelivery();
		const { change } = await acceptedTrial(f);
		const [updated, next] = [due + 50_000, due + 60_000];
		await change(sql`updated_at=${updated},next_read_at=${next}`);
		await using s = openJobs(f, due);
		await s.jobs.resume();
		// The stored due time can pass while the last update is still ahead.
		await change(sql`next_read_at=${due}`);
		await s.wake(due + 1);
		expect(s.requests).toEqual([]);
		expect(s.armed()).toEqual([updated]);
		await s.wake();
		expect(s.requests).toEqual([statusPath]);
	});

	test("a shared limit delays the check until it opens, but never into a rest", async () => {
		await using f = await openDelivery();
		const { current } = await acceptedTrial(f);
		const before = await current();
		await using s = openJobs(f);
		await s.jobs.resume();
		await f.db.use((db) => recordQueryHold(db, "poyo", due + 9000));
		await s.wake();
		expect(s.armed()).toEqual([due + 9000]);
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				await recordProviderStart(tx, "poyo", "query", due + 8900);
				await recordProviderStart(tx, "poyo", "query", due + 8950);
			}),
		);
		await s.wake();
		expect(s.armed()).toEqual([due + 9900]);
		await f.db.use((db) => recordQueryHold(db, "poyo", rest + 5));
		await s.wake();
		expect(s.armed()).toEqual([second]);
		expect(await current()).toEqual(before);
		expect(s.requests).toEqual([]);
		await s.wake();
		expect(s.requests).toEqual([statusPath]);
	});

	test("a shared limit longer than the window ends the checks and says so", async () => {
		await using f = await openDelivery();
		const { id } = await acceptedTrial(f);
		await using s = openJobs(f);
		await s.jobs.resume();
		await f.db.use((db) => recordQueryHold(db, "poyo", ended + 1));
		await s.wake();
		expect(s.armed()).toEqual([]);
		expect(s.requests).toEqual([]);
		expect(await s.page(id)).toMatchObject({ tracking: "manual", canRefresh: false });
	});

	test("a storage failure right after completion loses neither the file nor the link notice", async () => {
		await using f = await openDelivery();
		const { current } = await acceptedTrial(f);
		await using s = openJobs(f);
		s.control.reply = async () => finished();
		s.control.storage = () => {
			if (!s.events.length) return;
			s.control.storage = () => {};
			throw Error("disk");
		};
		await s.jobs.resume();
		await s.wake();
		expect(s.events).toEqual(["links", resultUrl]);
		expect(await current()).toMatchObject({ state: "completed" });
		expect(s.armed()).toEqual([due + 2000]);
		await s.wake();
		expect(s.events).toHaveLength(2);
		expect(s.armed()).toEqual([]);
		expect(s.requests).toEqual([statusPath]);
	});

	type Opened = ReturnType<typeof openJobs>;
	const hiccups: [string, number, number, (f: DeliveryFixture, s: Opened) => unknown][] = [
		[
			"the due time passes during an early check",
			due - 1,
			due,
			(_f, s) => {
				let reads = 0;
				s.control.now = () => s.control.time + Number(reads++ > 0);
			},
		],
		[
			"a limit ends during the check",
			due,
			due + 1,
			async (f, s) => {
				await f.db.use((db) => recordQueryHold(db, "poyo", due + 1));
				s.control.credential = async () => {
					const { now } = s.control;
					let reads = 0;
					// The gate is read at the first of these, and the hold ends by the next.
					s.control.now = () => s.control.time + Number(reads++ > 0);
					s.control.credential = async () => {
						s.control.now = now;
					};
				};
			},
		],
		[
			"the clock moves back during the check",
			due,
			due + 2000,
			(_f, s) => {
				s.control.credential = async () => void s.control.time--;
			},
		],
		[
			"the key lookup reaches the rest",
			rest - 1,
			second,
			(_f, s) => {
				s.control.credential = async () => void s.control.time++;
			},
		],
		[
			"the clock jumps into the next span during the key lookup",
			rest - 1000,
			second + 2010,
			(_f, s) => {
				s.control.credential = async () => void Object.assign(s.control, { time: second + 10 });
			},
		],
		[
			"the clock jumps ahead just before the request",
			due,
			due + 8000,
			(_f, s) => {
				s.control.handoff = () => void Object.assign(s.control, { time: due + 6000 });
			},
		],
		[
			"the key cannot be read once",
			due,
			due + 2000,
			(_f, s) => {
				s.control.credential = () => Promise.reject(Error("disk"));
			},
		],
		[
			"storage fails before the request",
			due,
			due + 2000,
			(f) =>
				move(
					f,
					sql`CREATE TRIGGER fail BEFORE UPDATE OF read_token ON image_job BEGIN SELECT RAISE(ABORT,'disk'); END`,
				),
		],
	];
	test.each(hiccups)("%s, so the check runs later", async (_name, woke, want, arrange) => {
		await using f = await openDelivery();
		const { change, current } = await acceptedTrial(f);
		if (woke > due) await change(sql`next_read_at=${woke}`);
		const before = await current();
		await using s = openJobs(f);
		await s.jobs.resume();
		await arrange(f, s);
		await s.wake(woke);
		expect(s.requests).toEqual([]);
		expect(await current()).toEqual(before);
		expect(s.armed()).toEqual([want]);
	});

	const replies: [string, () => Response, string, string][] = [
		["401", () => Response.json({}, { status: 401 }), "authorization", "denied access"],
		["404", () => Response.json({}, { status: 404 }), "missing-task", "could not find this task"],
		["an unknown status", () => status("odd"), "unknown-status", "could not be verified"],
	];
	test.each(replies)("%s stops the checks, also after a restart", async (...row) => {
		const [, reply, pause_reason, reason] = row;
		await using f = await openDelivery();
		const { id, current } = await acceptedTrial(f);
		{
			await using s = openJobs(f);
			s.control.reply = async () => reply();
			await s.jobs.resume();
			await s.wake();
			expect(s.requests).toEqual([statusPath]);
			expect(s.armed()).toEqual([]);
			expect(await current()).toMatchObject({ state: "waiting", pause_reason });
		}
		const paused = await current();
		await f.reopenInstallation();
		await using s = openJobs(f, second);
		await s.jobs.resume();
		await s.jobs.refresh(id, "status");
		expect(s.armed()).toEqual([]);
		expect(s.requests).toEqual([]);
		expect(await current()).toEqual(paused);
		const page = await s.page(id);
		expect(page).toMatchObject({ tracking: "paused", canRefresh: false });
		expect(page.text).toContain(reason);
	});

	test("a failed trial is not checked again", async () => {
		await using f = await openDelivery();
		const { current } = await acceptedTrial(f);
		{
			await using s = openJobs(f);
			s.control.reply = async () => status("failed");
			await s.jobs.resume();
			await s.wake();
			expect(s.armed()).toEqual([]);
			expect(await current()).toMatchObject({ state: "failed", wallet_open: 0 });
		}
		await f.reopenInstallation();
		await using s = openJobs(f, second);
		await s.jobs.resume();
		expect(s.armed()).toEqual([]);
	});

	const enterKey = async (f: DeliveryFixture, { job }: Reader, secret: string) => {
		const creds = providerStore(f.db);
		await creds.remove("poyo");
		await creds.save("poyo", secret, due, true, job.revision + 1);
	};
	const paused = "paused";
	const automatic = "automatic";
	const refusals: [string, string, (f: DeliveryFixture, t: Reader, s: Opened) => unknown][] = [
		["a removed key", paused, (f) => providerStore(f.db).remove("poyo")],
		["a replaced key", paused, (f, t) => enterKey(f, t, "another-key")],
		["the same key entered again", paused, (f, t) => enterKey(f, t, key)],
		["a draft member", automatic, (f, { id }) => addDraftMember(f, id)],
		[
			"a broken seal",
			automatic,
			(_f, { change }) =>
				change(sql`contract=replace(contract,'"targetDigest":"','"targetDigest":"0')`),
		],
		[
			"a damaged binding",
			paused,
			(_f, { change }) => change(sql`binding='original-shared-single-v6:broken'`),
		],
		["an extension marker", paused, (_f, { change }) => change(sql`operation='video-extension'`)],
		["another build's stamp", paused, (_f, t) => sealFor(t, otherStamp(t.stamp))],
		[
			"a withdrawn preload",
			automatic,
			(_f, _t, { control }) => Object.assign(control, { enabled: false }),
		],
	];
	test.each(refusals)("%s stops the checks without a request", async (name, tracking, arrange) => {
		await using f = await openDelivery();
		const trial = await acceptedTrial(f);
		await using s = openJobs(f);
		await s.jobs.resume();
		await arrange(f, trial, s);
		const before = await trial.current();
		await s.wake();
		await s.jobs.refresh(trial.id, "status");
		expect(s.requests).toEqual([]);
		expect(s.armed()).toEqual([]);
		expect(await trial.current()).toEqual(before);
		const page = await s.page(trial.id);
		expect(page).toMatchObject({ tracking, canRefresh: false });
		if (name.includes("key")) expect(page.text).toContain("require the original API key");
	});

	test("a restart arms the stored due time", async () => {
		await using f = await openDelivery();
		const { change, current } = await acceptedTrial(f);
		for (const [next, at, want] of [
			[due + 60_000, due, due + 60_000],
			[due + 60_000, due + 90_000, due + 90_000],
			[due + 60_000, rest + 1, second],
			[due + 60_000, ended, undefined],
		] as const) {
			await change(sql`next_read_at=${next}`);
			const before = await current();
			await f.reopenInstallation();
			await using s = openJobs(f, at);
			await s.jobs.resume();
			expect(s.armed()).toEqual(want === undefined ? [] : [want]);
			expect(s.requests).toEqual([]);
			expect(await current()).toEqual(before);
		}
	});

	test("shutdown waits for a sent check, drops its reply and reads again next time", async () => {
		await using f = await openDelivery();
		const { job, current } = await acceptedTrial(f);
		const started = Promise.withResolvers<void>();
		const reply = Promise.withResolvers<Response>();
		const s = openJobs(f);
		s.control.reply = () => {
			started.resolve();
			return reply.promise;
		};
		await s.jobs.resume();
		const check = s.wake();
		await started.promise;
		let closed = false;
		const closing = s.jobs.close().then(() => {
			closed = true;
		});
		await Bun.sleep(20);
		expect(closed).toBe(false);
		reply.resolve(finished());
		await Promise.all([check, closing]);
		expectReserved(await current(), job);
		expect(s.armed()).toEqual([]);
		expect(s.events).toEqual([]);

		await f.reopenInstallation();
		await using next = openJobs(f, due + 1);
		next.control.reply = async () => finished();
		await next.jobs.resume();
		expect(next.armed()).toEqual([due + 10_000]);
		await next.wake();
		expect(next.requests).toEqual([statusPath]);
		expect((await current()).state).toBe("completed");
	});

	test("shutdown cancels an armed check", async () => {
		await using f = await openDelivery();
		await acceptedTrial(f);
		const s = openJobs(f);
		await s.jobs.resume();
		expect(s.armed()).toEqual([due]);
		await s.jobs.close();
		expect(s.armed()).toEqual([]);
	});

	test("a posted Refresh sends nothing while a trial is open", async () => {
		await using f = await openDelivery();
		const { id, change, current } = await acceptedTrial(f);
		await using s = openJobs(f);
		for (const state of ["waiting", "running"])
			for (const at of [due, rest, ended]) {
				await change(sql`state=${state}`);
				s.control.time = at;
				const before = await current();
				await s.jobs.refresh(id);
				await s.jobs.refresh(id, "status");
				await s.jobs.lookup(id);
				expect(s.requests).toEqual([]);
				expect(await current()).toEqual(before);
				expect((await s.page(id)).canRefresh).toBe(false);
			}
	});
});
