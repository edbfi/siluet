import { expect, test } from "bun:test";
import type { UploadActivity } from "#lib/shared/activity/activity.ts";
import { sentNoun } from "#lib/shared/image-studio/references.ts";
import {
	type FileSlot,
	fileCountLabel,
	fileSlotLabel,
	fileSlotProgress,
	fileStateLabel,
	hasFileCopy,
} from "./file-state";
import { fileCopy } from "./rows.server";

const slots = (...outcomes: FileSlot["outcome"][]) =>
	outcomes.map((outcome, index) => ({
		position: [1, 3, 4][index],
		outcome,
		label: `reference ${[1, 3, 4][index]}`,
	}));

test("one file keeps its phase wording", () => {
	expect(fileStateLabel("uploaded", slots("stored"))).toBe("File uploaded · preparing edit");
	expect(fileStateLabel("uploading", slots("uploading"))).toBe("Uploading file");
	expect(fileStateLabel("edit-recorded", slots("stored"))).toBeNull();
});

test("several files are labelled from their slots", () => {
	expect(fileStateLabel("claimed", slots("unsent", "unsent", "unsent"))).toBe("Preparing upload");
	expect(fileStateLabel("uploading", slots("stored", "uploading", "unsent"))).toBe(
		"Uploading reference 3 · file 2 of 3",
	);
	// A file waiting to retry keeps its place in the count.
	expect(fileStateLabel("uploading", slots("retrying"))).toBe("Waiting to retry upload");
	expect(fileStateLabel("uploading", slots("stored", "retrying", "unsent"))).toBe(
		"Waiting to retry reference 3 · file 2 of 3",
	);
	expect(fileStateLabel("uploaded", slots("stored", "stored", "unsent"))).toBe(
		"2 of 3 files uploaded",
	);
	expect(fileStateLabel("uploaded", slots("stored", "stored", "stored"))).toBe(
		"3 files uploaded · preparing edit",
	);
	expect(fileStateLabel("stored", slots("stored", "stored", "unsent"))).toBe(
		"2 of 3 files uploaded · edit not sent",
	);
	expect(fileStateLabel("stored", slots("stored", "unusable", "unsent"))).toBe(
		"2 of 3 files uploaded · edit not sent",
	);
	expect(fileStateLabel("editing", slots("stored", "stored", "stored"))).toBe("Submitting edit");
});

test("a second-role job names its uploading slot and counts each role", () => {
	const roles = (labels: string[], ...outcomes: FileSlot["outcome"][]) =>
		outcomes.map((outcome, index) => ({ position: index + 1, outcome, label: labels[index] }));
	expect(
		fileStateLabel(
			"uploading",
			roles(["source image", "reference image 1"], "uploading", "unsent"),
		),
	).toBe("Uploading source image · file 1 of 2");
	expect(
		fileStateLabel(
			"uploading",
			roles(
				["source image", "reference image 1", "reference image 2"],
				"stored",
				"uploading",
				"unsent",
			),
		),
	).toBe("Uploading reference image 1 · file 2 of 3");
	const files = (count: number) => Array.from({ length: count }, (_, index) => index);
	expect(
		fileCountLabel({
			references: 4,
			slots: files(1),
			sources: { references: 1, elementViews: [1, 2] },
		}),
	).toBe("1 image · @Element1 · 1 view · @Element2 · 2 views · 1 file");
	expect(
		fileCountLabel({
			references: 2,
			slots: files(1),
			sources: { references: 0, elementViews: [2] },
		}),
	).toBe("@Element1 · 2 views · 1 file");
	expect(
		fileCountLabel({ references: 1, slots: files(1), sources: { references: 1, guides: 0 } }),
	).toBe("1 source image · 1 file");
	expect(
		fileCountLabel({ references: 2, slots: files(2), sources: { references: 1, guides: 1 } }),
	).toBe("1 source image · 1 reference image · 2 files");
	expect(
		fileCountLabel({ references: 5, slots: files(3), sources: { references: 1, guides: 4 } }),
	).toBe("1 source image · 4 reference images · 3 files");
	// Without roles: today's count.
	expect(fileCountLabel({ references: 3, slots: files(2) })).toBe("3 references · 2 files");
	expect(fileCountLabel({ references: 1, slots: files(1) })).toBe("1 reference · 1 file");
});

test("a frame video job names its frames with the article and says video (G8c)", () => {
	const frames = (...outcomes: FileSlot["outcome"][]) =>
		outcomes.map((outcome, index) => ({
			position: index + 1,
			outcome,
			label: ["starting frame", "ending frame"][index],
		}));
	expect(fileStateLabel("uploading", frames("uploading", "unsent"), "video")).toBe(
		"Uploading the starting frame · file 1 of 2",
	);
	expect(fileStateLabel("uploading", frames("stored", "uploading"), "video")).toBe(
		"Uploading the ending frame · file 2 of 2",
	);
	expect(fileStateLabel("editing", frames("stored", "stored"), "video")).toBe("Submitting video");
	expect(fileStateLabel("stored", frames("stored", "unsent"), "video")).toBe(
		"1 of 2 files uploaded · video not sent",
	);
	expect(fileStateLabel("uploaded", frames("stored", "stored"), "video")).toBe(
		"2 files uploaded · preparing video",
	);
	expect(fileStateLabel("uploaded", frames("stored"), "video")).toBe(
		"File uploaded · preparing video",
	);
	expect(fileStateLabel("upload-unknown", frames("stored"), "video")).toBe(
		"Upload outcome unknown · video not sent",
	);
	expect(fileStateLabel("unsent", frames("unsent"), "video")).toBe("No upload or video sent");
	// Image jobs keep their words.
	expect(fileStateLabel("editing", frames("stored", "stored"))).toBe("Submitting edit");
	const frameSources = { frames: ["start", "end"] as const };
	expect(fileCountLabel({ references: 2, slots: [0], sources: frameSources })).toBe(
		"Starting frame · Ending frame · 1 file",
	);
	expect(fileCountLabel({ references: 2, slots: [0, 1], sources: frameSources })).toBe(
		"Starting frame · Ending frame · 2 files",
	);
	expect(
		fileCountLabel({ references: 1, slots: [0], sources: { frames: ["start"] as const } }),
	).toBe("Starting frame · 1 file");
});

test("backoff reports completed sent attempts and the provider’s copy retention", () => {
	const slot = {
		position: 1,
		label: "reference 1",
		outcome: "retrying",
		attempts: 1,
		uncertain: 1,
	} as const;
	expect(fileSlotLabel(slot, "toapis")).toBe(
		"Reference 1 · Waiting to retry · 1 of 6 attempts sent. 1 uncertain attempt may have left a copy on ToAPIs. ToAPIs keeps uploads for the account’s retention period, 30 days by default.",
	);
	expect(fileSlotLabel({ ...slot, attempts: 0, uncertain: 0 }, "poyo")).toBe(
		"Reference 1 · Waiting to retry · 0 of 6 attempts sent",
	);
});

test("live progress names the current send, but a wait names only completed sends", () => {
	const slot = { ...slots("unsent")[0], attempts: 0, uncertain: 0 };
	const live = {
		job: "job",
		provider: "poyo",
		kind: "image",
		name: "Seedream",
		phase: "uploading",
		since: 1,
		files: 1,
		ahead: null,
		position: 1,
		sent: 0,
		total: 400,
		attempt: 1,
		wait: "backoff",
		waitUntil: 100,
		confirming: false,
	} satisfies UploadActivity;
	expect(fileSlotLabel(slot, "poyo", live, 0)).toBe(
		"Reference 1 · Waiting to retry upload · about 1 s · 0 of 6 attempts sent",
	);
	expect(fileSlotLabel(slot, "poyo", { ...live, wait: "window", waitUntil: 40_100 }, 100)).toBe(
		"Reference 1 · Waiting for Poyo.ai's upload allowance · about 40 s · 0 of 6 attempts sent",
	);
	expect(fileSlotLabel(slot, "toapis", { ...live, wait: "hold", waitUntil: 9000 }, 100)).toBe(
		"Reference 1 · Waiting for the provider · about 9 s · 0 of 6 attempts sent",
	);
	const retry = { ...slot, outcome: "retrying", attempts: 1, uncertain: 1 } as const;
	expect(fileSlotLabel(retry, "poyo", { ...live, attempt: 2 }, 100)).toBe(
		"Reference 1 · Waiting to retry upload · 1 of 6 attempts sent. 1 uncertain attempt may have left a copy on Poyo.ai. Poyo.ai deletes uploads after 72 hours.",
	);
	const sending = { ...live, attempt: 2, wait: null, waitUntil: null, sent: 400, confirming: true };
	// The prior connect failed before pulling any bytes. Its attempt number is reusable.
	const connecting = { ...live, wait: null, waitUntil: null };
	const waiting = { ...slot, outcome: "retrying" } as const;
	expect(fileSlotProgress(waiting, connecting, 99)).toBeUndefined();
	expect(fileSlotProgress(retry, { ...connecting, attempt: 2 }, 99)).toBeUndefined();
	expect(fileSlotProgress(waiting, live, 99)).toBe(live);
	const hold = { ...live, wait: "hold" } as const;
	expect(fileSlotProgress(waiting, hold, 99)).toBe(hold);
	expect(fileSlotProgress(waiting, hold, 100)).toBeUndefined();
	expect(fileSlotProgress(retry, sending, 99)).toBe(sending);
	expect(fileSlotProgress(retry, { ...sending, attempt: 1 }, 99)).toBeUndefined();
	expect(fileSlotProgress({ ...retry, outcome: "stored" }, sending, 99)).toBeUndefined();
	expect(fileSlotProgress({ ...retry, position: 2 }, sending, 99)).toBeUndefined();
	expect(fileSlotLabel(retry, "poyo", sending)).toBe(
		"Reference 1 · Confirming upload · Attempt 2 of 6. 1 uncertain attempt may have left a copy on Poyo.ai. Poyo.ai deletes uploads after 72 hours.",
	);
});

test("a shared slot only follows its own numbered copy and exposes cancellation", () => {
	const assignment = {
		batch: "draft",
		file: 1,
		copy: 2,
		attempts: 1,
		outcome: "uploading",
		retriesUsed: 0,
		uncertain: 0,
		positions: [1, 3],
		grantedAt: 10,
		grantedTo: "owner",
		settledAt: null,
		firstTryAt: 20,
		expiresAt: null,
		authorized: false,
		used: false,
		retired: null,
		replacement: "expired",
	} satisfies NonNullable<FileSlot["assignment"]>;
	const slot = { ...slots("uploading")[0], assignment, attempts: 1, uncertain: 0 };
	const live = {
		job: "owner",
		provider: "poyo",
		kind: "image",
		name: "Seedream",
		phase: "uploading",
		since: 10,
		files: 1,
		ahead: null,
		position: 1,
		sent: 25,
		total: 100,
		attempt: 1,
		wait: null,
		waitUntil: null,
		confirming: false,
		file: 1,
		copy: 2,
	} satisfies UploadActivity;
	expect(fileSlotProgress(slot, live, 20)).toBe(live);
	expect(fileSlotProgress(slot, { ...live, copy: 1 }, 20)).toBeUndefined();
	expect(fileSlotProgress(slot, { ...live, file: 2 }, 20)).toBeUndefined();
	const cancelled = {
		...slot,
		assignment: { ...assignment, outcome: "cancelled" as const, settledAt: 25 },
		outcome: "unsent" as const,
		attempts: 0,
	};
	expect(fileSlotLabel(cancelled, "poyo")).toContain("Upload cancelled");
	expect(fileSlotProgress(cancelled, live, 30)).toBeUndefined();
});

test("a job with elements alone says generation and never edit", () => {
	const alone = sentNoun({ references: 0, elementViews: [1, 2] });
	const phases = [
		"uploaded",
		"editing",
		"unsent",
		"stored",
		"upload-unknown",
		"upload-rejected",
	] as const;
	const slots = [
		{ position: 1, label: "@Element1 frontal view", outcome: "stored" },
		{ position: 2, label: "@Element1 angle 1", outcome: "stored" },
	] as const;
	for (const phase of phases)
		for (const files of [slots.slice(0, 1), slots]) {
			const label = fileStateLabel(phase, files, alone);
			expect([phase, label]).toEqual([phase, expect.stringMatching(/\bgeneration\b/)]);
			expect(label).not.toMatch(/edit/i);
		}
	// Beside an ordinary image, by any role, the request stays an edit.
	for (const sources of [
		undefined,
		{ references: 1, elementViews: [1] },
		{ references: 1, guides: 0 },
		{ references: 1, masks: 1, guides: 0 },
	])
		expect(sentNoun(sources)).toBe("edit");
	expect(sentNoun({ references: 0, elementViews: [1] }, true)).toBe("video");
});

test("a page that lists files without every word beside them must be reloaded", () => {
	for (const list of ["originals", "pairOriginals", "resultLinks"]) {
		const views = { a: {}, b: { [list]: [{}] } };
		expect(hasFileCopy({ views, fileCopy })).toBeTrue();
		expect(hasFileCopy({ views })).toBeFalse();
		for (const word of ["warning", "removal", "link"])
			expect(hasFileCopy({ views, fileCopy: { ...fileCopy, [word]: undefined } })).toBeFalse();
	}
	expect(hasFileCopy({ views: { a: {} } })).toBeTrue();
});
