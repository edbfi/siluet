import { expect, test } from "bun:test";
import type { Activity } from "#lib/activity/activity.ts";
import "#lib/composer/runes.fixture.ts";
import type { JobSummary } from "./types.ts";

const { isBehind, stamp } = await import("./live.svelte.ts");
const item = { job: "1", title: "Sketch 1", provider: "North", state: "running" } as const;
const shown = [item as unknown as JobSummary];
const activity = (change: Partial<Activity> = {}): Activity => ({
	items: [item],
	more: 0,
	charging: [],
	catalog: "1",
	...change,
});

test("jobs are read again when one changes state, and not for progress", () => {
	const seen = stamp(activity());
	expect(isBehind(shown, activity(), undefined)).toBe(true);
	expect(isBehind(shown, activity({ items: [{ ...item, progress: 40 }] }), seen)).toBe(false);
	expect(isBehind(shown, activity({ items: [{ ...item, state: "saving" }] }), seen)).toBe(true);
	expect(isBehind(shown, activity({ items: [{ ...item, paused: true }] }), seen)).toBe(true);
});

test("a job that was read between two equal polls is read again", () => {
	const sending = [{ ...item, state: "submitting" } as unknown as JobSummary];
	const held = activity({ items: [{ ...item, state: "waiting" }] });
	expect(isBehind(sending, held, stamp(held))).toBe(true);
	const paused = activity({ items: [{ ...item, paused: true }] });
	expect(isBehind(shown, paused, stamp(paused))).toBe(true);
});

test("jobs are read again when a charge arrives", () => {
	const waiting = activity({ items: [], charging: ["1"] });
	expect(isBehind([], waiting, stamp(waiting))).toBe(false);
	expect(isBehind([], activity({ items: [] }), stamp(waiting))).toBe(true);
});

test("a job that ended between two polls is noticed", () => {
	const quiet = activity({ items: [] });
	expect(isBehind(shown, quiet, stamp(quiet))).toBe(true);
	const cut = activity({ items: [], more: 3 });
	expect(isBehind(shown, cut, stamp(cut))).toBe(false);
});
