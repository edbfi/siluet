import { expect, test } from "bun:test";
import type { SetSummary } from "#lib/shared/gallery/image-set.ts";
import {
	announcementLabel,
	announcementUpdate,
	jobAnnouncement,
	jobUpdate,
	libraryText,
	stateText,
} from "./presentation";

type TestJob = Parameters<typeof jobUpdate>[0] & Parameters<typeof announcementLabel>[0];
const completed: TestJob = {
	id: "job-01",
	operation: "text-to-image",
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

test("a partial save identifies missing images and retry progress", () => {
	const job = { ...completed, set: partial };
	expect(libraryText(job)).toBe("Saved 1 of 2");
	expect(jobUpdate(job)).toBe("Gallery is missing 1 of 2 requested images");
	expect(libraryText({ ...job, library: "saving" }, { saved: 1, requested: 2 })).toBe(
		"Saving 1 of 2",
	);
});

function savedUpdate(text: string, set: SetSummary, captured?: Record<number, string>) {
	return announcementUpdate({ library: "saved", set }, { update: text, captured });
}

test("the same saved count only announces a changed missing position once", () => {
	const text = jobUpdate({ ...completed, set: partial });
	const before = savedUpdate(text, partial);
	expect(
		jobAnnouncement(announcementLabel(completed), before, structuredClone(before)),
	).toBeUndefined();
	const after = savedUpdate(text, {
		...partial,
		members: [partial.members[0], { position: 2, state: "refused", reason: "profile" }],
	});
	expect(jobAnnouncement(announcementLabel(completed), after, before)).toBe(
		"Z-Image job job-01. Image 2 was refused. The image is outside Gallery\x27s limits.",
	);
	expect(
		jobAnnouncement(announcementLabel(completed), after, structuredClone(after)),
	).toBeUndefined();
});

test("a retried position with a captured file announces its actual outcome once", () => {
	const text = libraryText({ ...completed, set: partial });
	const before = savedUpdate(text, partial);
	const after = savedUpdate(
		text,
		{
			...partial,
			members: [partial.members[0], { position: 2, state: "refused", reason: "mime" }],
		},
		{ 2: "Original saved · Preview unavailable · Unsupported file format" },
	);
	expect(jobAnnouncement(announcementLabel(completed), after, before)).toBe(
		"Z-Image job job-01. Image 2: Original saved · Preview unavailable · Unsupported file format.",
	);
	expect(
		jobAnnouncement(announcementLabel(completed), after, structuredClone(after)),
	).toBeUndefined();
});

test("a set without Gallery previews announces a changed original once at the same count", () => {
	const job = {
		...completed,
		library: "unsupported",
		set: {
			requested: 2,
			delivered: 2,
			saved: 0,
			members: [
				{ position: 1, state: "refused", reason: "mime" },
				{ position: 2, state: "refused", reason: "decode" },
			],
		},
	} satisfies TestJob;
	const update = (second: string) =>
		announcementUpdate(job, {
			update: "2 originals saved",
			captured: { 1: "Original saved · Preview unavailable · Unsupported file format", 2: second },
		});
	const before = update("Original saved · Verification pending");
	const after = update("Original saved · Damaged · Decoding failed");
	expect(jobAnnouncement(announcementLabel(job), after, before)).toBe(
		"Z-Image job job-01. Image 2: Original saved · Damaged · Decoding failed.",
	);
	expect(jobAnnouncement(announcementLabel(job), after, structuredClone(after))).toBeUndefined();
});

test("a single captured status is already the job announcement", () => {
	const status = (text: string) => savedUpdate(text, partial, { 1: text });
	expect(
		jobAnnouncement(
			announcementLabel(completed),
			status("Original saved · Verified"),
			status("Original saved · Verification pending"),
		),
	).toBe("Z-Image job job-01. Original saved · Verified.");
});

test("a cancelled elements request says that the generation was not sent", () => {
	const unsent = (sources: object) =>
		stateText({
			...completed,
			state: "unsent",
			filePhase: "unsent",
			file: { sources, slots: [{ assignment: {} }] },
		} as unknown as Parameters<typeof stateText>[0]);
	expect(unsent({ references: 0, elementViews: [1] })).toBe("Generation not sent");
	expect(unsent({ references: 1, elementViews: [1] })).toBe("Edit not sent");
});
