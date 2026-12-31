import { expect, test } from "bun:test";
import type { JobSummary } from "#lib/core/contract.ts";
import {
	ageText,
	costText,
	jobLabel,
	leavingText,
	removalWarning,
	sizeText,
	stateHelp,
	timeText,
} from "./words.ts";

const job: JobSummary = {
	job: "1",
	title: "Sketch 1",
	provider: "North",
	state: "done",
	details: "1",
	model: { provider: "north", operation: "generate", id: "sketch-1" },
	output: "image",
	createdAt: 0,
	batch: { id: "b", position: 1, jobs: 1 },
	files: [],
	estimate: { known: true, amount: 5, currency: "credits", basis: "maximum" },
	actions: [],
};

test("puts the estimate beside the actual charge", () => {
	const settled = { state: "settled", amount: 0.04, currency: "USD" } as const;
	expect(costText(job)).toBe("Estimate: up to 5 credits");
	expect(costText({ ...job, charge: settled })).toBe("Estimate: up to 5 credits. Charged: $0.04");
	expect(
		costText({ ...job, estimate: { known: false, text: "" }, charge: { state: "pending" } }),
	).toBe("Estimate: unknown. Charge not reported yet");
	const mask = { ...job, estimate: { ...job.estimate, amount: 0 }, continues: true } as JobSummary;
	expect(costText({ ...mask, charge: { ...settled, amount: 40, currency: "credits" } })).toBe(
		"Estimate for this step: no extra charge. Charged for the whole task: 40 credits",
	);
});

test("says that an uncertain job is never sent again", () => {
	expect(stateHelp({ ...job, state: "uncertain" })).toContain("Siluet will not send it again");
	expect(stateHelp(job)).toBe("North returned no file.");
	expect(stateHelp({ ...job, message: "Blocked." })).toBe("");
	expect(stateHelp({ ...job, state: "not-saved" })).toContain("keeps trying");
	expect(stateHelp({ ...job, state: "not-saved", paused: true })).toBe("");
});

test("removing a job that may still be charged asks first and says so", () => {
	expect(removalWarning({ ...job, state: "running" })).toContain("may still finish");
	expect(removalWarning({ ...job, state: "running" })).toContain("charged");
	expect(removalWarning({ ...job, state: "uncertain" })).toContain("charged");
	expect(removalWarning(job)).toBeUndefined();
});

test("a job in a list leads with its saved prompt, and is told apart from others like it", () => {
	expect(jobLabel(job)).toBe(`Sketch 1, ${timeText(0)}`);
	expect(jobLabel({ ...job, promptLine: "A harbor" })).toBe(`A harbor, Sketch 1, ${timeText(0)}`);
	expect(jobLabel({ ...job, batch: { id: "b", position: 2, jobs: 3 } })).toBe(
		`Sketch 1, ${timeText(0)}, job 2 of 3`,
	);
});

test("words sizes and ages", () => {
	expect([0, 999, 1000, 1_250_000, 52_400_000].map(sizeText)).toEqual([
		"0 bytes",
		"999 bytes",
		"1 KB",
		"1.3 MB",
		"52 MB",
	]);
	const minute = 60_000;
	expect([0, minute, 90 * minute, 3 * 1440 * minute].map((ago) => ageText(0, ago))).toEqual([
		"just now",
		"1 minute ago",
		"1 hour ago",
		"3 days ago",
	]);
});

test("the owner reads how many jobs are finished first", () => {
	const texts = [
		[1, 0],
		[0, 2],
		[2, 1],
		[1, 3],
	].map(([running = 0, waiting = 0]) => leavingText({ running, waiting }));
	expect(texts).toEqual([
		"1 job is running.",
		"2 jobs are waiting to be sent.",
		"2 jobs are running and 1 is waiting to be sent.",
		"1 job is running and 3 are waiting to be sent.",
	]);
});
