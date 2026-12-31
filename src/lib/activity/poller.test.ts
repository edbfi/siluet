import { expect, test } from "bun:test";
import type { Activity } from "../core/contract";
import { createActivityPoller } from "./poller";

const item = { job: "j", title: "Model", provider: "Provider", details: "1" };
const rest = { more: 0, charging: [], catalog: "1", files: "1", deletion: "1" };
const idle: Activity = { items: [{ ...item, state: "uncertain" }], ...rest };
const busy: Activity = { items: [{ ...item, state: "running" }], ...rest };

function harness(answers: Activity[]) {
	const requests: { url: string; init?: RequestInit }[] = [];
	let next = 0;
	const timers = new Map<number, { at: number; run: () => void }>();
	let clock = 0;
	let id = 0;
	let visibility: "visible" | "hidden" = "visible";
	const visibilityListeners = new Set<() => void>();
	const poller = createActivityPoller({
		fetch: async (url, init) => {
			requests.push({ url: String(url), init });
			return Response.json(answers[Math.min(next++, answers.length - 1)]);
		},
		document: {
			get visibilityState() {
				return visibility;
			},
			addEventListener: (_type: string, listener: () => void) => visibilityListeners.add(listener),
			removeEventListener: (_type: string, listener: () => void) =>
				visibilityListeners.delete(listener),
		},
		setTimeout: (run, ms) => {
			timers.set(++id, { at: clock + ms, run });
			return id;
		},
		clearTimeout: (timer) => {
			timers.delete(timer as number);
		},
	});
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	return {
		poller,
		requests,
		pending: () => [...timers.values()].map(({ at }) => at - clock),
		listeners: () => visibilityListeners.size,
		async advance(ms: number) {
			clock += ms;
			for (const [key, timer] of [...timers])
				if (timer.at <= clock) {
					timers.delete(key);
					timer.run();
				}
			await settle();
		},
		async show(state: "visible" | "hidden") {
			visibility = state;
			for (const listener of visibilityListeners) listener();
			await settle();
		},
		settle,
	};
}

test("one poller serves every subscriber: 1 s while work is active, 15 s when idle", async () => {
	const h = harness([busy, busy, idle]);
	const menu: Activity[] = [];
	const jobs: Activity[] = [];
	const stopMenu = h.poller.subscribe((activity) => menu.push(activity));
	const stopJobs = h.poller.subscribe((activity) => jobs.push(activity));
	await h.settle();
	// One immediate request serves both subscribers.
	expect(h.requests.map(({ url }) => url)).toEqual(["/activity"]);
	expect(h.requests[0]?.init?.cache).toBe("no-store");
	expect(menu).toEqual([busy]);
	expect(jobs).toEqual([busy]);
	expect(h.pending()).toEqual([1000]);
	await h.advance(1000);
	expect(h.requests).toHaveLength(2);
	expect(h.pending()).toEqual([1000]);
	await h.advance(1000);
	expect(h.requests).toHaveLength(3);
	expect(menu.at(-1)).toEqual(idle);
	expect(h.pending()).toEqual([15000]);
	// A late subscriber gets the latest answer at once, without another request.
	const late: Activity[] = [];
	const stopLate = h.poller.subscribe((activity) => late.push(activity));
	expect(late).toEqual([idle]);
	expect(h.requests).toHaveLength(3);
	for (const stop of [stopMenu, stopJobs, stopLate]) stop();
	expect(h.pending()).toEqual([]);
	expect(h.listeners()).toBe(0);
});

test("a hidden tab does not poll; becoming visible or queueing polls at once", async () => {
	const h = harness([idle]);
	h.poller.subscribe(() => {});
	await h.settle();
	expect(h.requests).toHaveLength(1);
	await h.show("hidden");
	expect(h.pending()).toEqual([]);
	await h.advance(60_000);
	expect(h.requests).toHaveLength(1);
	// A queue from a hidden tab waits for visibility.
	h.poller.nudge();
	await h.settle();
	expect(h.requests).toHaveLength(1);
	await h.show("visible");
	expect(h.requests).toHaveLength(2);
	expect(h.pending()).toEqual([15000]);
	// This tab queued: poll now instead of in 15 s.
	h.poller.nudge();
	await h.settle();
	expect(h.requests).toHaveLength(3);
	expect(h.pending()).toEqual([15000]);
});

test("polls never overlap, and a failed poll keeps the last answer and the cadence", async () => {
	const requests: string[] = [];
	const answer = Promise.withResolvers<Response>();
	let calls = 0;
	const timers: number[] = [];
	const poller = createActivityPoller({
		fetch: async (url) => {
			requests.push(String(url));
			calls++;
			if (calls === 1) return answer.promise;
			if (calls === 2) throw new TypeError("offline");
			return new Response("no", { status: 503 });
		},
		document: {
			visibilityState: "visible",
			addEventListener: () => {},
			removeEventListener: () => {},
		},
		setTimeout: (_run, ms) => timers.push(ms),
		clearTimeout: () => {},
	});
	const seen: Activity[] = [];
	poller.subscribe((activity) => seen.push(activity));
	poller.nudge();
	poller.nudge();
	expect(requests).toHaveLength(1);
	answer.resolve(Response.json(busy));
	await new Promise((resolve) => setTimeout(resolve, 5));
	// The nudges during the first poll ran once after it.
	expect(requests).toHaveLength(2);
	expect(seen).toEqual([busy]);
	poller.nudge();
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(seen).toEqual([busy]);
	expect(timers.at(-1)).toBe(1000);
});

test("an already in-flight request does not deliver updates while hidden", async () => {
	const first = Promise.withResolvers<Response>();
	let visible = true;
	let changed = () => {};
	let requests = 0;
	const poller = createActivityPoller({
		fetch: () => (++requests === 1 ? first.promise : Promise.resolve(Response.json(idle))),
		document: {
			get visibilityState() {
				return visible ? "visible" : "hidden";
			},
			addEventListener: (_type, listener) => {
				changed = listener;
			},
			removeEventListener: () => {},
		},
		setTimeout: () => 0,
		clearTimeout: () => {},
	});
	const seen: Activity[] = [];
	poller.subscribe((activity) => seen.push(activity));
	visible = false;
	changed();
	first.resolve(Response.json(busy));
	await new Promise((resolve) => setImmediate(resolve));
	expect(seen).toEqual([]);
	expect(requests).toBe(1);
	visible = true;
	changed();
	await new Promise((resolve) => setImmediate(resolve));
	expect(seen).toEqual([idle]);
	expect(requests).toBe(2);
});

function gated() {
	const answers: PromiseWithResolvers<Response>[] = [];
	const poller = createActivityPoller({
		fetch: () => {
			const answer = Promise.withResolvers<Response>();
			answers.push(answer);
			return answer.promise;
		},
		document: {
			visibilityState: "visible",
			addEventListener: () => {},
			removeEventListener: () => {},
		},
		setTimeout: () => 0,
		clearTimeout: () => {},
	});
	return { poller, answers, settle: () => new Promise((resolve) => setTimeout(resolve, 5)) };
}

test("the last unsubscribe forgets the answer, and a poll it outlived is never kept or delivered", async () => {
	const { poller, answers, settle } = gated();
	const first: Activity[] = [];
	const stop = poller.subscribe((activity) => first.push(activity));
	answers[0]?.resolve(Response.json(busy));
	await settle();
	expect(first).toEqual([busy]);
	stop();
	// A new mount starts empty and waits for its own answer.
	const second: Activity[] = [];
	const stopSecond = poller.subscribe((activity) => second.push(activity));
	expect(second).toEqual([]);
	stopSecond();
	// That poll answers after its subscriber left: nothing caches it.
	answers[1]?.resolve(Response.json(busy));
	await settle();
	const third: Activity[] = [];
	poller.subscribe((activity) => third.push(activity));
	expect(third).toEqual([]);
	expect(second).toEqual([]);
	answers[2]?.resolve(Response.json(idle));
	await settle();
	expect(third).toEqual([idle]);
});

test("a poll from an ended subscription is discarded, and the new one polls for itself", async () => {
	const { poller, answers, settle } = gated();
	const stale: Activity[] = [];
	poller.subscribe((activity) => stale.push(activity))();
	const fresh: Activity[] = [];
	poller.subscribe((activity) => fresh.push(activity));
	// The ended lifecycle's answer arrives while the new one is waiting.
	answers[0]?.resolve(Response.json(busy));
	await settle();
	expect(fresh).toEqual([]);
	expect(answers).toHaveLength(2);
	answers[1]?.resolve(Response.json(idle));
	await settle();
	expect(fresh).toEqual([idle]);
	expect(stale).toEqual([]);
});

test("subscribing the same listener twice polls once", async () => {
	const { poller, answers, settle } = gated();
	const listener = () => {};
	poller.subscribe(listener);
	poller.subscribe(listener);
	answers[0]?.resolve(Response.json(idle));
	await settle();
	expect(answers).toHaveLength(1);
});

test("a listener that throws does not starve the others", async () => {
	const { poller, answers, settle } = gated();
	const errors: unknown[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => errors.push(args);
	try {
		const seen: Activity[] = [];
		poller.subscribe(() => {
			throw new Error("menu");
		});
		poller.subscribe((activity) => seen.push(activity));
		answers[0]?.resolve(Response.json(busy));
		await settle();
		expect(seen).toEqual([busy]);
		expect(errors).toHaveLength(1);
		// A late subscriber that throws on the cached answer still subscribes.
		expect(() =>
			poller.subscribe(() => {
				throw new Error("late");
			}),
		).not.toThrow();
		expect(errors).toHaveLength(2);
	} finally {
		console.error = original;
	}
});
