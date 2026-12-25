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
	...change,
});

test("jobs are read again when one changes state, and not for progress", () => {
	const seen = stamp(activity());
	expect(isBehind(shown, activity(), undefined)).toBe(true);
	expect(isBehind(shown, activity({ items: [{ ...item, progress: 40 }] }), seen)).toBe(false);
	expect(isBehind(shown, activity({ items: [{ ...item, state: "saving" }] }), seen)).toBe(true);
	expect(isBehind(shown, activity({ items: [{ ...item, paused: true }] }), seen)).toBe(true);
});

test("a job that ended between two polls is noticed", () => {
	const quiet = activity({ items: [] });
	expect(isBehind(shown, quiet, stamp(quiet))).toBe(true);
	const cut = activity({ items: [], more: 3 });
	expect(isBehind(shown, cut, stamp(cut))).toBe(false);
});
