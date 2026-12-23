import { expect, test } from "bun:test";
import type { Activity, UploadActivity } from "./activity";
import {
	activityAnnouncements,
	activityBytes,
	activityFigure,
	activityStatus,
	progressRange,
} from "./presentation";

const file = {
	job: "file-job",
	name: "Seedream 5.5",
	provider: "poyo",
	kind: "image",
	phase: "uploading",
	files: 2,
	position: 3,
	attempt: 1,
	total: 400,
	sent: 100,
	since: 500,
	ahead: null,
	wait: null,
	waitUntil: null,
	confirming: false,
} satisfies UploadActivity;

test.each([
	[0, "Waiting for the upload slot"],
	[1, "Waiting for the upload slot · 1 upload entry ahead"],
	[2, "Waiting for the upload slot · 2 upload entries ahead"],
] as const)("waiting behind %i upload entries", (ahead, label) => {
	expect(
		activityStatus({
			...file,
			phase: "queued",
			ahead,
			position: null,
			attempt: null,
			total: null,
			sent: null,
			confirming: null,
		}),
	).toBe(label);
});

test("announces status and a terminal job missed by active polling, once and without figures", () => {
	const announce = activityAnnouncements(1000);
	const old = { job: "older", name: "Seedream", phase: "saved", time: 999 } as const;
	const failed = {
		job: "fast",
		name: "Seedream",
		phase: "failed",
		time: 1100,
		dispatch: "dispatch",
		position: 3,
		attempt: 1,
	} as const;
	const activity: Activity = { items: [file], overflow: 0, recent: [old] };
	expect(announce(activity, 1050)).toBe("Seedream 5.5 job file-job. Uploading · file 3.");
	activity.items = [{ ...file, sent: 300 }];
	expect(announce(activity, 1080)).toBe("");
	activity.items = [{ ...file, sent: 400, confirming: true }];
	const uncertain = { job: "lost", name: "Seedream", phase: "uncertain", time: 1150 } as const;
	activity.recent = [uncertain, failed, old];
	expect(announce(activity, 1200)).toBe(
		"Seedream 5.5 job file-job. Confirming upload · file 3. Seedream dispatch dispatch, request 3, attempt 1. Failed. Seedream job lost. Outcome uncertain.",
	);
	expect(announce(activity, 1250)).toBe("");
});

test("announces each saved set revision once when a retry publishes at the same time", () => {
	const announce = activityAnnouncements(1000);
	const saved = {
		job: "set",
		name: "Kling",
		phase: "saved",
		time: 1100,
		setRevision: "first",
	} as const;
	const activity: Activity = { items: [], overflow: 0, recent: [saved] };
	expect(announce(activity, 1100)).toBe("Kling job set. Saved to Gallery.");
	activity.items = [
		{ job: "set", name: "Kling", provider: "toapis", kind: "image", phase: "saving", since: 1100 },
	];
	activity.recent = [];
	expect(announce(activity, 1200)).toBe("Kling job set. Saving to Gallery.");
	activity.items = [];
	activity.recent = [{ ...saved, setRevision: "second" }];
	expect(announce(activity, 1300)).toBe("Kling job set. Saved to Gallery.");
	expect(announce(activity, 1400)).toBe("");
});

test("announces the kind of Save failure once without a generic failure announcement", () => {
	const announce = activityAnnouncements(1000);
	const ending = { job: "set", name: "Kling", phase: "failed", time: 1100 } as const;
	const activity: Activity = {
		items: [],
		overflow: 0,
		recent: [{ ...ending, saveFailure: "download-failed" as const }],
	};
	expect(announce(activity, 1100)).toBe("Kling job set. Download failed.");
	expect(announce(activity, 1200)).toBe("");
	activity.recent = [{ ...ending, saveFailure: "unsupported" as const }];
	expect(announce(activity, 1300)).toBe("Kling job set. Result incompatible with Gallery.");
	activity.recent = [{ ...ending, saveFailure: "webm" as const }];
	expect(announce(activity, 1400)).toBe(
		"Kling job set. Gallery cannot save WebM or Matroska files.",
	);
	expect(announce(activity, 1500)).toBe("");
});

test("announces a dispatch stopped before its first request only once", () => {
	const announce = activityAnnouncements(1000);
	const activity: Activity = {
		items: [],
		overflow: 0,
		recent: [{ dispatch: "dispatch-id", name: "Seedream", phase: "stopped", time: 1100 }],
	};
	expect(announce(activity, 1200)).toBe("Seedream dispatch dispatch. Dispatch stopped.");
	expect(announce(activity, 1250)).toBe("");
});

test("progress uses one bounded value for the fill and accessible range", () => {
	expect(progressRange(-1)).toEqual({ value: 0, max: 100, width: "0%" });
	expect(progressRange(501, 500)).toEqual({ value: 500, max: 500, width: "100%" });
	expect(progressRange(12, 32)).toEqual({ value: 12, max: 32, width: "37.5%" });
	expect(progressRange(0, 0)).toEqual({ value: undefined, max: 100, width: undefined });
	expect(progressRange(null)).toEqual({ value: undefined, max: 100, width: undefined });
});

test("a measured figure belongs to its current transfer, with none during a hold or confirmation", () => {
	expect(activityFigure(file)).toBe(25);
	expect(activityBytes(file)).toBe("About 100 of 400 bytes sent");
	expect(activityBytes({ ...file, sent: 12_400_000, total: 30_000_000 })).toBe(
		"About 12.4 of 30.0 MB sent",
	);
	expect(activityFigure({ ...file, confirming: true })).toBeNull();
	const held = { ...file, wait: "backoff", waitUntil: 9000 } as const;
	expect(activityFigure(held)).toBeNull();
	expect(activityStatus(held)).toBe("Waiting to retry upload · file 3");
	expect(activityStatus({ ...held, phase: "queued" })).toBe("Waiting to retry upload · file 3");
});

test("a draft announces each member and numbered copy once, independently of progress", () => {
	const announce = activityAnnouncements(500);
	const batch = "019b2760-27d0-7500-b124-a13b1234abcd";
	const draft = {
		...file,
		batch,
		href: `/jobs/batch/${batch}`,
		file: 3,
		copy: 2,
		counts: { queued: 1, uploading: 0, submitting: 0, tracking: 22, saving: 0 },
		members: [{ position: 2, job: "j", phase: "tracking" as const, progress: 30, since: 510 }],
	};
	const activity: Activity = { items: [draft], overflow: 0, recent: [] };
	expect(activityStatus(draft)).toContain("22 tracking");
	const message = announce(activity, 550);
	expect(message).toContain("batch 1234abcd, job 2. Tracking generation.");
	expect(message).toContain("batch 1234abcd, file 3, copy 2. Uploading.");
	draft.members[0].progress++;
	draft.sent++;
	expect(announce(activity, 560)).toBe("");
	activity.items = [];
	activity.recent = [{ name: file.name, batch, member: 2, job: "j", phase: "saved", time: 580 }];
	activity.recentUploads = [
		{ batch, file: 3, copy: 2, time: 575, outcome: "stored", uncertain: 0 },
	];
	const done = announce(activity, 590);
	expect(done).toContain("batch 1234abcd, job 2. Saved to Gallery.");
	expect(done).toContain("batch 1234abcd, file 3, copy 2");
	expect(announce(activity, 600)).toBe("");
});

test("jobs seconds apart have distinguishable announcements despite the same timestamp prefix", () => {
	const announce = activityAnnouncements(1000);
	const saved = { name: "HappyWan", phase: "saved", time: 1200 } as const;
	const recent = [
		{ ...saved, job: "019b2760-27d0-7500-b124-a13b1234abcd" },
		{ ...saved, job: "019b2760-2000-7550-9124-b279deed2026" },
	];
	expect(announce({ items: [], overflow: 0, recent }, 1300)).toBe(
		"HappyWan job deed2026. Saved to Gallery. HappyWan job 1234abcd. Saved to Gallery.",
	);
});
