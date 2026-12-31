import { expect, test } from "bun:test";
import type { Activity, JobSummary } from "#lib/core/contract.ts";
import "#lib/composer/runes.fixture.ts";

const { isBehind } = await import("./live.svelte.ts");
const item = {
	job: "1",
	title: "Sketch 1",
	provider: "North",
	state: "running",
	details: "a",
} as const;
const second = 1000;
const read = (activity: Activity) => ({ activity, at: 0 });
const shown = [item as unknown as JobSummary];
const activity = (change: Partial<Activity> = {}): Activity => ({
	items: [item],
	more: 0,
	charging: [],
	catalog: "1",
	files: "1",
	deletion: "1",
	...change,
});

test("jobs are read again when one changes state, and not for progress", () => {
	const last = read(activity());
	expect(isBehind(shown, activity(), undefined, 0)).toBe(true);
	expect(isBehind(shown, activity({ items: [{ ...item, progress: 40 }] }), last, second)).toBe(
		false,
	);
	expect(isBehind(shown, activity({ items: [{ ...item, state: "saving" }] }), last, second)).toBe(
		true,
	);
	expect(isBehind(shown, activity({ items: [{ ...item, paused: true }] }), last, second)).toBe(
		true,
	);
});

test("a job that was read between two equal polls is read again", () => {
	const sending = [{ ...item, state: "submitting" } as unknown as JobSummary];
	const held = activity({ items: [{ ...item, state: "waiting" }] });
	expect(isBehind(sending, held, read(held), second)).toBe(true);
	const paused = activity({ items: [{ ...item, paused: true }] });
	expect(isBehind(shown, paused, read(paused), second)).toBe(true);
});

test("jobs are read again when a charge arrives", () => {
	const waiting = activity({ items: [], charging: ["1"] });
	expect(isBehind([], waiting, read(waiting), second)).toBe(false);
	expect(isBehind([], activity({ items: [] }), read(waiting), second)).toBe(true);
});

test("pages are read again when saved prompts were deleted, also without a job under way", () => {
	const quiet = activity({ items: [] });
	expect(isBehind([], quiet, read(quiet), second)).toBe(false);
	expect(isBehind([], { ...quiet, deletion: "2" }, read(quiet), second)).toBe(true);
});

test("pages are read again when a job came, ended and left its files between two polls", () => {
	const quiet = activity({ items: [] });
	expect(isBehind([], { ...quiet, files: "2" }, read(quiet), second)).toBe(true);
});

test("a job that ended between two polls is noticed", () => {
	const quiet = activity({ items: [] });
	expect(isBehind(shown, quiet, read(quiet), second)).toBe(true);
	const cut = activity({ items: [], more: 3 });
	expect(isBehind(shown, cut, read(cut), second)).toBe(false);
});

test("new details are read after a while, however often they change", () => {
	const last = read(activity());
	const told = activity({ items: [{ ...item, details: "b" }] });
	expect(isBehind(shown, told, last, second)).toBe(false);
	expect(isBehind(shown, told, last, 5 * second)).toBe(true);
	// Gallery shows no jobs, and still wants their files.
	expect(isBehind([], told, last, 5 * second)).toBe(true);

	const progress = activity({ items: [{ ...item, progress: 40 }] });
	expect(isBehind(shown, progress, last, 5 * second)).toBe(false);
	const current = [{ ...item, details: "b" } as unknown as JobSummary];
	expect(isBehind(current, told, read(told), 5 * second)).toBe(false);
	expect(isBehind(shown, told, read(told), 5 * second)).toBe(true);
});
