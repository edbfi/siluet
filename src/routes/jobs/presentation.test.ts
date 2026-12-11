import { expect, test } from "bun:test";
import type { SetSummary } from "#lib/shared/gallery/image-set.ts";
import { jobAnnouncement, jobUpdate, libraryText, matchesFilter } from "./presentation";

type TestJob = Parameters<typeof jobUpdate>[0] & Parameters<typeof jobAnnouncement>[0];
const completed: TestJob = {
	id: "job-01",
	modelDisplay: { name: "Z-Image", operation: undefined },
	batchId: null,
	slot: null,
	attempt: null,
	throttled: false,
	state: "completed",
	tracking: "done",
	library: "saved",
	video: false,
};

const partial: SetSummary = {
	requested: 2,
	delivered: 2,
	saved: 1,
	members: [
		{ position: 1, state: "saved" },
		{ position: 2, state: "unavailable", reason: "transfer" },
	],
};

test("Needs attention shows a failed attempt only when its request still needs help", () => {
	const failed = { ...completed, state: "failed", library: "none" } as const;
	expect(matchesFilter({ job: failed }, "attention", {})).toBe(true);
	const dispatch = {
		reason: "finished",
		requests: [{ outcome: "successful", attempts: [failed, completed] }],
	} as const;
	expect(matchesFilter({ batch: dispatch }, "attention", {})).toBe(false);
	const downloadFailed = { ...completed, library: "failed" } as const;
	const pendingSave = {
		...dispatch,
		requests: [{ outcome: "successful", attempts: [failed, downloadFailed] }],
	} as const;
	expect(matchesFilter({ batch: pendingSave }, "attention", {})).toBe(true);
});

test("a partial save appears under Saved and Needs attention, with explicit retry state", () => {
	const job = { ...completed, set: partial };
	expect(libraryText(job)).toBe("Saved 1 of 2");
	expect(jobUpdate(job)).toBe("Gallery is missing 1 of 2 requested images");
	expect(matchesFilter({ job }, "attention", {})).toBe(true);
	expect(matchesFilter({ job }, "saved", {})).toBe(true);
	expect(matchesFilter({ job }, "active", {})).toBe(false);
	expect(matchesFilter({ job }, "active", { [job.id]: true })).toBe(true);
	expect(libraryText({ ...job, library: "saving" }, { saved: 1, requested: 2 })).toBe(
		"Saving 1 of 2",
	);
});

test("the same saved count only announces a changed missing position once", () => {
	const text = jobUpdate({ ...completed, set: partial });
	const before = { text, set: partial };
	expect(jobAnnouncement(completed, before, structuredClone(before))).toBeUndefined();
	const after = {
		text,
		set: {
			...partial,
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "refused", reason: "profile" },
			],
		} satisfies SetSummary,
	};
	expect(jobAnnouncement(completed, after, before)).toBe(
		"Z-Image job job-01. Image 2 was refused. The image is outside Gallery\x27s limits.",
	);
	expect(jobAnnouncement(completed, after, structuredClone(after))).toBeUndefined();
});
