import { expect, test } from "bun:test";
import type { Activity } from "./activity";
import { createActivityPoller } from "./poller";

const idle: Activity = { items: [], overflow: 0, recent: [] };
const busy: Activity = {
	items: [
		{
			job: "j",
			provider: "poyo",
			kind: "image",
			name: "Seedream 5.5",
			phase: "tracking",
			since: 1,
		},
	],
	overflow: 0,
	recent: [],
};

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
	const strip: Activity[] = [];
	const jobs: Activity[] = [];
	const stopStrip = h.poller.subscribe((activity) => strip.push(activity));
	const stopJobs = h.poller.subscribe((activity) => jobs.push(activity));
	await h.settle();
	// One immediate request serves both subscribers.
	expect(h.requests.map(({ url }) => url)).toEqual(["/activity"]);
	expect(h.requests[0]?.init?.cache).toBe("no-store");
	expect(strip).toEqual([busy]);
	expect(jobs).toEqual([busy]);
	expect(h.pending()).toEqual([1000]);
	await h.advance(1000);
	expect(h.requests).toHaveLength(2);
	expect(h.pending()).toEqual([1000]);
	await h.advance(1000);
	expect(h.requests).toHaveLength(3);
	expect(strip.at(-1)).toEqual(idle);
	expect(h.pending()).toEqual([15000]);
	// A late subscriber gets the latest answer at once, without another request.
	const late: Activity[] = [];
	const stopLate = h.poller.subscribe((activity) => late.push(activity));
	expect(late).toEqual([idle]);
	expect(h.requests).toHaveLength(3);
	for (const stop of [stopStrip, stopJobs, stopLate]) stop();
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
