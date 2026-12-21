import { expect, test } from "bun:test";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import { klingReferenceKey } from "../../../shared/video-studio/kling-references";
import type { ImageJob } from "../../db/image-job-store";
import { imagePollWindowMs } from "../../db/poll-windows";
import { imageJobContract, toapisVideoJobContract, videoJobContract } from "../queue/contract";
import { summarizeJob } from "./summary";

const now = 1_000_000;
const h3: ImageJob = {
	id: "h3",
	provider: "poyo",
	revision: 1,
	model: "h3-max",
	operation: "text-to-video",
	quote: JSON.stringify({ status: "unknown", reason: "missing-feed", maxAttempts: 1 }),
	state: "completed",
	created_at: 0,
	updated_at: 10,
	phase_changed_at: null,
	poll_deadline: 120_000,
	submission_recorded_at: 5,
	task_id: "h3_task",
	business_id: null,
	video_terms: "[]",
	video_poll_deadline: null,
	video_progress: null,
	video_observation_id: null,
	save_seconds: 15,
	read_token: null,
	next_read_at: null,
	read_failures: 0,
	pause_reason: null,
	rejection: null,
	failure_reason: null,
	billing: null,
	expires_at: null,
	save_due: null,
	save_hold: null,
	save_attempt: null,
	save_tries: 0,
	save_outcome: null,
	batch_id: null,
	file_phase: null,
	file_owner: null,
	file_references: null,
	file_stop: null,
	file_stop_slot: null,
	file_other_slot: null,
	transient_failure: null,
	slot: null,
	attempt: null,
	completion_seen: 1,
	retry_state: null,
	retry_at: null,
	skipped: null,
	throttle: 0,
	wallet_open: 0,
	wallet_overlap: 0,
	wallet_finish_by: null,
	wallet_before: null,
	wallet_before_at: null,
	wallet_after: null,
	wallet_after_at: null,
	contract: null,
	uncertain_from: null,
	uncertain_until: null,
};

test("Jobs names the offline-qualified Flash edit without treating it as a released operation", () => {
	const job = {
		...h3,
		provider: "toapis",
		model: "seedance-2-5-flash",
		operation: "video-edit",
	} as const;
	expect(summarizeJob(job, true, now)).toMatchObject({
		modelDisplay: { name: job.model, operation: undefined },
		operationLabel: "Edit video",
	});
	expect(
		summarizeJob({ ...job, operation: "text-to-video" }, true, now).operationLabel,
	).toBeUndefined();
});

test.each(["failed", "removed", "unavailable"] as const)(
	"a malformed Muse Refresh preserves the expiry explanation when the download is %s",
	(library) => {
		const job: ImageJob = {
			...h3,
			provider: "toapis",
			model: "muse-image",
			operation: "text-to-image",
			video_terms: null,
			save_seconds: null,
			save_hold: library === "unavailable" ? null : library,
			pause_reason: "unsupported-image-result",
			expires_at: now,
		};
		const summary = (time: number) =>
			summarizeJob(job, true, time, library === "unavailable" ? "unavailable" : null);
		expect(summary(now - 1)).toMatchObject({
			library,
			retryable: false,
			message: expect.stringContaining("Refresh"),
		});
		expect(summary(now)).toMatchObject({
			library,
			retryable: false,
			message: "The provider's last reported image expiry has passed.",
		});
	},
);

test("a held result with more than one image says why nothing was saved", () => {
	const job = {
		...h3,
		id: "multi",
		model: "flux-dev",
		operation: "text-to-image",
		video_terms: null,
		state: "completed",
		pause_reason: "multiple-image-result",
		save_hold: "unsupported",
		save_due: null,
	} as const;
	expect(summarizeJob(job, true, now)).toMatchObject({
		library: "unsupported",
		retryable: false,
		message:
			"The provider returned more than one image for a one-image request, so Siluet saved none of them. Check provider history.",
	});
});

test("a set Gallery cannot save keeps the Kling series' panel wording and names images elsewhere", () => {
	const held = {
		...h3,
		video_terms: null,
		state: "completed",
		pause_reason: "unsupported-image-set",
		save_hold: "unsupported",
		save_due: null,
	} as const;
	const kling = {
		...held,
		id: "kling",
		model: "kling-4.0-image",
		operation: "sequential-image-set",
	};
	const ideogramKey = {
		provider: "poyo",
		model: "ideogram-v4.6",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	} as const;
	const ideogram = {
		...held,
		id: "ideogram",
		model: ideogramKey.model,
		operation: ideogramKey.operation,
		contract: imageJobContract(ideogramKey, null, undefined, undefined, 3),
	};
	expect(summarizeJob(kling, true, now)).toMatchObject({
		library: "unsupported",
		unsupportedImageResult: true,
		message:
			"The provider returned an unexpected set of panels. Gallery could not save the series.",
	});
	// A single image outside the Gallery profile is no set: Jobs names the profile instead.
	const profile = summarizeJob(
		{ ...ideogram, contract: imageJobContract(ideogramKey, null, undefined), pause_reason: null },
		true,
		now,
	);
	expect(profile).toMatchObject({ library: "unsupported" });
	expect(profile).not.toHaveProperty("unsupportedImageResult");
	expect(summarizeJob(ideogram, true, now)).toMatchObject({
		library: "unsupported",
		unsupportedImageResult: true,
		message:
			"The provider's result does not match the requested set: more images than requested, a file that is not an image, unexpected image positions or no images at all. Gallery saved nothing from it. Check provider history.",
	});
});

test("a held set keeps its reason after a later read or a key change overwrites the note", () => {
	const key = {
		provider: "toapis",
		model: "minimax-h3-image",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	} as const;
	const set = {
		...h3,
		id: "toapis-set",
		provider: "toapis",
		model: key.model,
		operation: key.operation,
		video_terms: null,
		contract: imageJobContract(key, null, "jpeg", undefined, 3),
		state: "completed",
		pause_reason: "unsupported-image-set",
		save_hold: "unsupported",
		save_due: null,
	} as const;
	const reason =
		"The provider's result does not match the requested set: more images than requested, a file that is not an image, unexpected image positions or no images at all. Gallery saved nothing from it. Check provider history.";
	// A Refresh that met an authorization error replaced the note; the Save hold stays.
	for (const [job, readable] of [
		[{ ...set, pause_reason: "authorization" }, true],
		// A key change: no read can change a completed, held set, so its reason comes first.
		[set, false],
	] as const)
		expect(summarizeJob(job, readable, now)).toMatchObject({
			library: "unsupported",
			unsupportedImageResult: true,
			message: reason,
		});
	// The same hold on one image is outside the Gallery profile, not an unsupported set.
	const single = summarizeJob(
		{ ...set, contract: imageJobContract(key, null, "jpeg"), pause_reason: null },
		true,
		now,
	);
	expect(single).toMatchObject({ library: "unsupported" });
	expect(single).not.toHaveProperty("unsupportedImageResult");
});

test("permission rejection message", () => {
	const job = { ...h3, state: "rejected", task_id: null, rejection: "permission" } as const;
	expect(summarizeJob(job, true, now)).toMatchObject({
		state: "rejected",
		video: true,
		message: "Poyo.ai refused this model for this key. The saved key is unchanged.",
	});
	expect(summarizeJob({ ...job, rejection: "authorization" }, true, now).message).toBe(
		"The provider rejected the API key or its permissions.",
	);
	expect(
		summarizeJob(
			{ ...job, provider: "toapis", business_id: "siluet-1", rejection: "authorization" },
			true,
			now,
		).message,
	).toBe("ToAPIs denied this submission.");
});

test("an unsent video job reports when the next submission is available", () => {
	const unsent = {
		...h3,
		state: "rejected",
		task_id: null,
		skipped: "cooldown",
		retry_at: now + 60_000,
	} as const;
	expect(summarizeJob(unsent, true, now)).toMatchObject({
		state: "unsent",
		video: true,
		submitAfter: now + 60_000,
		wallet: null,
	});
	expect(summarizeJob({ ...unsent, skipped: "interrupted" }, true, now).submitAfter).toBeNull();
	expect(summarizeJob(unsent, true, now).message).toBe(
		"Not submitted. A provider cooldown was active. Review again before queuing.",
	);
	expect(summarizeJob(unsent, true, now + 60_000).submitAfter).toBeNull();
});

test("a throttled video job reports its cooldown and stays uncertain", () => {
	const throttled = {
		...h3,
		state: "unknown",
		task_id: null,
		throttle: 1,
		retry_at: now + 60_000,
	} as const;
	expect(summarizeJob(throttled, true, now)).toMatchObject({
		state: "unknown",
		submitAfter: now + 60_000,
		message: expect.stringContaining("Check provider history"),
	});
	expect(summarizeJob(throttled, true, now + 60_000).submitAfter).toBeNull();
});

test("every video job uses the video window, retry gate and expiry wording", () => {
	expect(summarizeJob({ ...h3, state: "running" }, true, 300_000)).toMatchObject({
		tracking: "automatic",
		checksResumeAt: null,
	});
	expect(summarizeJob({ ...h3, state: "running" }, true, 600_005)).toMatchObject({
		tracking: "resting",
		checksResumeAt: 900_005,
	});
	const failed = { ...h3, save_hold: "failed" } as const;
	expect(summarizeJob(failed, true, now)).toMatchObject({ retryable: true, video: true });
	expect(summarizeJob({ ...failed, pause_reason: "authorization" }, true, now).retryable).toBe(
		false,
	);
	const expired = { ...failed, expires_at: now - 1 };
	expect(summarizeJob(expired, true, now)).toMatchObject({
		retryable: false,
		message: "The provider's last reported video expiry has passed.",
	});
	expect(summarizeJob({ ...h3, pause_reason: "result-unavailable" }, true, now).message).toBe(
		"No usable video result was available. Check provider history or Retry download.",
	);
	expect(
		summarizeJob({ ...h3, save_hold: "webm", pause_reason: "result-unavailable" }, true, now),
	).toMatchObject({
		retryable: false,
		message: "The provider did not return a video result Gallery can save. Check provider history.",
	});
	expect(summarizeJob({ ...h3, model: "seedream-5.5", video_terms: null }, true, now).video).toBe(
		false,
	);
});

test("legacy video terms identify the job without exposing their wording or changing its quote", () => {
	const legacyNotice = "Anyone with the uploaded link may access the image.";
	const quote = {
		status: "known",
		unit: "poyo_credit",
		perRequest: "17",
		batch: "17",
		maxAttempts: 1,
		sourceDate: "2026-10-01",
		revision: "historic",
		expiresAt: "2026-10-31",
	};
	const billing = { status: "reported", credits: "13" };
	const job = summarizeJob(
		{
			...h3,
			video_terms: JSON.stringify([legacyNotice]),
			quote: JSON.stringify(quote),
			billing: JSON.stringify(billing),
			expires_at: now + 60_000,
			save_hold: "failed",
		},
		true,
		now,
	);
	expect(job).toMatchObject({
		video: true,
		quote,
		billing,
		expiresAt: now + 60_000,
		library: "failed",
		retryable: true,
	});
	expect(JSON.stringify(job)).not.toContain(legacyNotice);
});

const image = {
	...h3,
	id: "image",
	provider: "toapis",
	model: "doubao-seedream-5-5",
	operation: null,
	video_terms: null,
	save_seconds: null,
	state: "running",
	poll_deadline: 5 + imagePollWindowMs.toapis,
} as const;
const d0 = 300_005;

test("a ToAPIs image tracks automatically in a span and rests in a pause, with Refresh", () => {
	expect(summarizeJob(image, true, d0 - 1)).toMatchObject({
		tracking: "automatic",
		checksResumeAt: null,
		trackingEnd: null,
	});
	expect(summarizeJob(image, true, d0)).toMatchObject({
		tracking: "resting",
		checksResumeAt: d0 + 300_000,
		trackingEnd: null,
		canRefresh: true,
	});
	// The next span tracks automatically again.
	expect(summarizeJob(image, true, d0 + 300_000)).toMatchObject({ tracking: "automatic" });
});

test("a held next read past the next span's start, or at or past an open span's end, rests until it", () => {
	// A Retry-After past the next span's start keeps the later time.
	expect(summarizeJob({ ...image, next_read_at: d0 + 330_000 }, true, d0 + 10)).toMatchObject({
		tracking: "resting",
		checksResumeAt: d0 + 330_000,
	});
	// A hold into the following pause waits for the span after it.
	expect(summarizeJob({ ...image, next_read_at: d0 + 610_000 }, true, d0 + 10)).toMatchObject({
		tracking: "resting",
		checksResumeAt: d0 + 900_000,
	});
	// In an open span, a hold at its end rests too.
	expect(summarizeJob({ ...image, next_read_at: d0 }, true, d0 - 10_000)).toMatchObject({
		tracking: "resting",
		checksResumeAt: d0 + 300_000,
	});
	expect(summarizeJob({ ...image, next_read_at: d0 - 1 }, true, d0 - 10_000)).toMatchObject({
		tracking: "automatic",
		checksResumeAt: null,
	});
});

test("no timer, no promise: a hold to or past the end is manual with what ends it", () => {
	const endAt = 5 + 30 * 86_400_000;
	expect(summarizeJob({ ...image, next_read_at: endAt }, true, d0 + 10)).toMatchObject({
		tracking: "manual",
		checksResumeAt: null,
		trackingEnd: "retention",
		canRefresh: true,
	});
	expect(summarizeJob(image, true, endAt)).toMatchObject({
		tracking: "manual",
		checksResumeAt: null,
		trackingEnd: "retention",
	});
	expect(summarizeJob({ ...image, expires_at: d0 + 10 }, true, d0 + 10)).toMatchObject({
		tracking: "manual",
		trackingEnd: "expiry",
	});
	expect(summarizeJob({ ...image, poll_deadline: null }, true, d0 - 1)).toMatchObject({
		tracking: "manual",
		checksResumeAt: null,
		trackingEnd: null,
		canRefresh: true,
	});
});

test("library shows one Save state in precedence order with a separate retry flag", () => {
	const pending = { ...h3, save_due: now };
	type Case = [string, Partial<ImageJob>, Gallery, boolean, string, boolean];
	type Gallery = "saved" | "unavailable" | "unavailable-set" | null;
	const cases: Case[] = [
		["saved beats a stale hold", { save_hold: "failed" }, "saved", true, "saved", false],
		["unavailable", {}, "unavailable", true, "unavailable", true],
		["unavailable after expiry", { expires_at: now }, "unavailable", true, "unavailable", false],
		["ordinary missing file with a due time", pending, "unavailable", true, "unavailable", true],
		["idle missing pair", {}, "unavailable-set", true, "unavailable", true],
		["replacement backoff", pending, "unavailable-set", true, "waiting", false],
		[
			"replacement in progress",
			{ ...pending, save_attempt: "a" },
			"unavailable-set",
			true,
			"saving",
			false,
		],
		[
			"unsupported replacement",
			{ save_hold: "unsupported" },
			"unavailable-set",
			true,
			"unsupported",
			false,
		],
		["removed", { save_hold: "removed" }, null, true, "removed", true],
		["unsupported", { save_hold: "unsupported" }, null, true, "unsupported", false],
		["webm", { save_hold: "webm" }, null, true, "webm", false],
		["failed", { save_hold: "failed" }, null, true, "failed", true],
		["failed without the key", { save_hold: "failed" }, null, false, "failed", false],
		[
			"failed while paused",
			{ save_hold: "failed", pause_reason: "missing-task" },
			null,
			true,
			"failed",
			false,
		],
		[
			"failed while saving",
			{ save_hold: "failed", save_attempt: "a" },
			null,
			true,
			"failed",
			false,
		],
		["expired", { ...pending, expires_at: now }, null, false, "expired", false],
		["needs key", pending, null, false, "needs-key", false],
		["paused", { ...pending, pause_reason: "unknown-status" }, null, true, "paused", true],
		["held contract", { ...pending, pause_reason: "held-contract" }, null, true, "paused", false],
		[
			"active claim",
			{ ...pending, pause_reason: "authorization", save_attempt: "a" },
			null,
			true,
			"paused",
			false,
		],
		[
			"expired pause",
			{ ...pending, pause_reason: "missing-task", expires_at: now },
			null,
			true,
			"expired",
			false,
		],
		["saving", { ...pending, save_attempt: "a" }, null, true, "saving", false],
		["waiting", pending, null, true, "waiting", false],
		[
			"waiting after a link-less read",
			{ ...pending, pause_reason: "result-unavailable" },
			null,
			true,
			"waiting",
			false,
		],
		["none after expiry was cleared", {}, null, true, "none", false],
		["none before completion", { state: "running" }, null, true, "none", false],
	];
	for (const [name, change, gallery, readable, library, retryable] of cases) {
		expect(summarizeJob({ ...h3, ...change }, readable, now, gallery), name).toMatchObject({
			library,
			retryable,
		});
		// Batch attempts use the same projection.
		expect(
			summarizeJob(
				{ ...h3, ...change, batch_id: "batch", slot: 1, attempt: 1 },
				readable,
				now,
				gallery,
			),
			name,
		).toMatchObject({ library, retryable });
	}
});

const fileJob = (overrides: Partial<ImageJob>): ImageJob => ({
	...h3,
	id: "file",
	model: "seedream-5.5",
	operation: "reference-image-edit",
	state: "rejected",
	task_id: null,
	file_owner: "runtime",
	file_phase: "stored",
	file_references: 3,
	...overrides,
});

test("a file job reports each file slot and its stop", () => {
	const job = summarizeJob(
		fileJob({ file_stop: "duplicate", file_stop_slot: 1, file_other_slot: 2 }),
		false,
		now,
		null,
		[
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
			{ position: 3, outcome: "unsent", attempts: 0, uncertain: 0 },
		],
	);
	expect(job.file).toEqual({
		references: 3,
		slots: [
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0, label: "reference 1" },
			{ position: 3, outcome: "unsent", attempts: 0, uncertain: 0, label: "reference 3" },
		],
	});
	expect(job.message).toBe(
		"The upload for reference 1 returned the same link as reference 2, so the edit was not sent.",
	);
	const unsent = summarizeJob(
		fileJob({ file_phase: "unsent", file_stop: "stage-changed", file_stop_slot: 1 }),
		false,
		now,
		null,
		[{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 }],
	);
	expect(unsent.wallet).toBeNull();
	expect(unsent.file?.slots).toEqual([
		{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0, label: "reference 1" },
	]);
	expect(unsent.message).toBe(
		"Reference 1 changed or could not be read after Review, so nothing more was sent.",
	);
	const unknown = summarizeJob(
		fileJob({ file_phase: "upload-unknown", state: "unknown" }),
		false,
		now,
		null,
		[
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
			{ position: 2, outcome: "unknown", attempts: 1, uncertain: 1 },
		],
	);
	expect(unknown.file?.slots).toEqual([
		{ position: 1, outcome: "stored", attempts: 1, uncertain: 0, label: "reference 1" },
		{ position: 2, outcome: "unknown", attempts: 1, uncertain: 1, label: "reference 2" },
	]);
	expect(unknown.message).toBeNull();
	expect(unknown.wallet).toEqual({ status: "unavailable", reason: "upload-uncertain" });
});

test("a completed edit can have an uncertain upload without an uncertain submission", () => {
	const job = fileJob({
		state: "completed",
		file_phase: "edit-recorded",
		task_id: "edit-task",
		uncertain_from: 1,
		uncertain_until: 600_001,
	});
	expect(summarizeJob(job, true, now).wallet).toEqual({
		status: "unavailable",
		reason: "upload-uncertain",
	});
});

test("a later rejected video reference does not erase an earlier upload uncertainty", () => {
	const job = fileJob({
		model: "h3-max",
		operation: "reference-to-video",
		file_phase: "upload-rejected",
		file_references: 2,
		uncertain_from: 1,
		uncertain_until: 600_001,
	});
	const slots = [
		{ position: 1, outcome: "stored", attempts: 2, uncertain: 1 },
		{ position: 2, outcome: "rejected", attempts: 1, uncertain: 0 },
	] as const;
	expect(summarizeJob(job, true, now, null, [...slots]).wallet).toEqual({
		status: "unavailable",
		reason: "upload-uncertain",
	});
});

test("an uncertain model submission still warns about credits and provider history", () => {
	const summary = summarizeJob(
		fileJob({ file_phase: "edit-unknown", state: "unknown" }),
		true,
		now,
	);
	expect(summary.message).toBe(
		"This attempt may still cost credits. Check provider history before authorizing another request.",
	);
	expect(summary.wallet).toEqual({ status: "unavailable", reason: "uncertain" });
});

test("a second-role job names each slot by role, and a contract it cannot read names positions", () => {
	const contract = (sources: unknown) =>
		JSON.stringify({ v: 1, adapter: "poyo-image-v1", ...(sources !== undefined && { sources }) });
	const ideogram = (sources: unknown, overrides: Partial<ImageJob> = {}) =>
		summarizeJob(
			fileJob({ model: "ideogram-v4.6-edit", contract: contract(sources), ...overrides }),
			false,
			now,
			null,
			[
				{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
				{ position: 3, outcome: "unsent", attempts: 0, uncertain: 0 },
			],
		);
	const roles = ideogram(
		{ references: 1, guides: 2 },
		{
			file_stop: "duplicate",
			file_stop_slot: 3,
			file_other_slot: 1,
		},
	);
	expect(roles.file).toEqual({
		references: 3,
		sources: { references: 1, guides: 2 },
		slots: [
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0, label: "source image" },
			{ position: 3, outcome: "unsent", attempts: 0, uncertain: 0, label: "reference image 2" },
		],
	});
	expect(roles.message).toBe(
		"The upload for reference image 2 returned the same link as the source image, so the edit was not sent.",
	);
	const changed = ideogram(
		{ references: 1, guides: 2 },
		{
			file_phase: "unsent",
			file_stop: "stage-changed",
			file_stop_slot: 1,
		},
	);
	expect(changed.message).toBe(
		"Source image changed or could not be read after Review, so nothing more was sent.",
	);
	// No sources, a malformed value, or counts that miss file_references: positions, never a throw.
	for (const sources of [
		undefined,
		"1,2",
		{ references: 1, guides: 1 },
		{ references: 0, guides: 3 },
		{ references: 1, guides: 9 },
	]) {
		const job = ideogram(sources, {
			file_stop: "duplicate",
			file_stop_slot: 3,
			file_other_slot: 1,
		});
		expect(job.file?.sources).toBeUndefined();
		expect(job.file?.slots.map(({ label }) => label)).toEqual(["reference 1", "reference 3"]);
		expect(job.message).toBe(
			"The upload for reference 3 returned the same link as reference 1, so the edit was not sent.",
		);
	}
	expect(
		summarizeJob(fileJob({ contract: "not json" }), false, now, null, [
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
		]).file?.slots,
	).toEqual([{ position: 1, outcome: "stored", attempts: 1, uncertain: 0, label: "reference 1" }]);
});

test("a cooldown stop, including an R1b one, reports the next allowed time", () => {
	for (const phase of ["unsent", "stored"] as const) {
		const job = summarizeJob(
			fileJob({
				file_phase: phase,
				file_stop: "cooldown",
				file_stop_slot: phase === "unsent" ? 1 : null,
				retry_at: 5_000,
				file_references: 1,
			}),
			false,
			now,
			null,
			[
				{
					position: 1,
					outcome: phase === "unsent" ? "unsent" : "stored",
					attempts: phase === "unsent" ? 0 : 1,
					uncertain: 0,
				},
			],
		);
		expect(job.message).toBe(
			`Provider cooldown until ${new Date(5_000).toISOString()}. Review again before queuing.`,
		);
	}
	// A rejection's `retry_at` without a cooldown stop is no cooldown.
	expect(
		summarizeJob(fileJob({ retry_at: 5_000 }), false, now, null, [
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
		]).message ?? "",
	).not.toContain("cooldown");
});

test("interrupted and expired stops name their slot, or the edit", () => {
	const message = (overrides: Partial<ImageJob>) =>
		summarizeJob(fileJob(overrides), false, now, null, []).message;
	expect(message({ file_stop: "interrupted", file_stop_slot: 3 })).toBe(
		"Siluet stopped before reference 3 was sent.",
	);
	expect(message({ file_stop: "interrupted" })).toBe("Siluet stopped before the edit was sent.");
	expect(message({ file_stop: "expired-link", file_stop_slot: 2 })).toBe(
		"The hosted link for reference 2 expired before the edit was sent.",
	);
	expect(message({ file_stop: "unusable", file_stop_slot: 2 })).toBe(
		"The upload for reference 2 returned a link the edit cannot use.",
	);
	// A filled request that fails the model's schemas names no slot.
	expect(message({ file_stop: "unusable" })).toBe(
		"The uploaded links do not fit this model's request, so the edit was not sent.",
	);
	expect(message({ file_stop: "destination" })).toBe(
		"The provider address could not be verified, so the edit was not sent.",
	);
});

test("media input wording follows the job's operation", () => {
	const seedance = {
		...h3,
		provider: "toapis",
		model: "seedance-2-5",
		business_id: "siluet-1",
		task_id: null,
	} as const;
	const image = {
		...h3,
		provider: "toapis",
		model: "doubao-seedream-5-5",
		video_terms: null,
	} as const;
	const publicFrame =
		"ToAPIs refused a frame before creating a task. Check that each frame link is public and points to a readable still image.";
	const frame =
		"ToAPIs refused a frame before creating a task. Check that each URL is publicly reachable, points to a readable still image within 30 MB, and has no credentials.";
	const reference =
		"The provider refused a reference image before creating a task. Check that each URL is public and readable.";
	const generic = "The provider rejected the request's media input.";
	for (const [job, expected] of [
		[{ ...seedance, model: "happywan", operation: "first-frame-to-video" }, publicFrame],
		[{ ...seedance, model: "kling-v2-6", operation: "first-frame-to-video" }, publicFrame],
		[{ ...seedance, model: "kling-v3-omni", operation: "image-reference-to-video" }, reference],
		[{ ...seedance, model: "kling-v3", operation: "first-frame-to-video" }, publicFrame],
		[{ ...seedance, model: "kling-v3", operation: "first-and-last-frame-to-video" }, publicFrame],
		[{ ...seedance, model: "kling-3.0-turbo", operation: "first-frame-to-video" }, publicFrame],
		[{ ...seedance, operation: "first-frame-to-video" }, frame],
		[{ ...seedance, operation: "first-and-last-frame-to-video" }, frame],
		[{ ...seedance, operation: "text-to-video" }, generic],
		[{ ...seedance, operation: null }, generic],
		[{ ...image, operation: "reference-image-edit" }, reference],
		[{ ...image, operation: null }, reference],
	] as const)
		expect(
			summarizeJob({ ...job, state: "rejected", rejection: "media-input" }, true, now).message,
		).toBe(expected);
});

test("an unreadable input on a failed task is worded by operation", () => {
	const failed = {
		...h3,
		provider: "toapis",
		model: "seedance-2-5",
		business_id: "siluet-1",
		state: "failed",
		failure_reason: "reference_media_unreadable",
	} as const;
	const image = { ...failed, model: "doubao-seedream-5-5", business_id: null, video_terms: null };
	for (const [job, expected] of [
		[
			{ ...failed, operation: "first-and-last-frame-to-video" },
			"The provider could not read a frame image.",
		],
		[{ ...failed, operation: "text-to-video" }, "The provider reported that the job failed."],
		[{ ...failed, operation: null }, "The provider reported that the job failed."],
		[
			{ ...image, operation: "reference-image-edit" },
			"The provider could not read one or more reference images.",
		],
		[{ ...image, operation: null }, "The provider could not read one or more reference images."],
		[
			{ ...failed, operation: "first-frame-to-video", failure_reason: null },
			"The provider reported that the job failed.",
		],
	] as const)
		expect(summarizeJob(job, true, now).message).toBe(expected);
});

test("a source-video edit names the source clip in every failure and refusal", () => {
	const edit = {
		...h3,
		provider: "toapis",
		model: "seedance-2-5",
		operation: "video-edit",
		business_id: "siluet-1",
	} as const;
	const checkSource = "Check the source clip against the limits shown at Review.";
	const failed = (change: Partial<ImageJob>, readable = true) =>
		summarizeJob({ ...edit, state: "failed", ...change }, readable, now).message;
	const uploaded = {
		...edit,
		task_id: null,
		state: "rejected",
		rejection: "media-input",
		file_phase: "edit-recorded",
		file_references: 1,
	} as const;
	const slot = { position: 1, outcome: "stored", attempts: 1, uncertain: 0 } as const;
	expect(summarizeJob(uploaded, true, now, null, [slot])).toMatchObject({
		file: { slots: [{ ...slot, label: "Source clip" }] },
		message:
			"ToAPIs refused the uploaded clip before creating a task. Check the video limits shown in Review.",
	});
	expect(failed({ file_phase: "unsent", file_stop: "stage-changed", file_stop_slot: 1 })).toContain(
		"Source clip changed or could not be read",
	);
	expect(
		summarizeJob({ ...edit, task_id: null, state: "rejected", rejection: "media-input" }, true, now)
			.message,
	).toBe(
		"ToAPIs refused the source clip before creating a task. Check that the URL is publicly reachable, points to a readable MP4 or MOV video within the official 50 MB per-file limit (100 MiB platform preparation ceiling), and has no credentials. ToAPIs lists 2–30 seconds per clip and 30 seconds total.",
	);
	expect(
		failed({
			model: "seedance-2-5-flash",
			task_id: null,
			state: "rejected",
			rejection: "media-input",
		}),
	).toContain("2–15 seconds");
	expect(failed({ failure_reason: "reference_media_unreadable" })).toBe(
		"The provider could not read the source clip.",
	);
	expect(failed({ failure_reason: null })).toBe(
		`The provider reported that the job failed. ${checkSource}`,
	);
	// A later Refresh that cannot read status keeps the source guidance beside its note.
	expect(failed({ failure_reason: null, pause_reason: "temporary" })).toBe(
		`${checkSource} The provider status is temporarily unavailable.`,
	);
	expect(failed({ failure_reason: null }, false)).toBe(
		`${checkSource} Status and downloads of unsaved results require the original API key for this job.`,
	);
	// Other operations and legacy rows keep their wording.
	for (const operation of ["text-to-video", "first-frame-to-video", null] as const)
		expect(failed({ operation })).toBe("The provider reported that the job failed.");
	expect(
		summarizeJob({ ...edit, state: "rejected", rejection: "validation" }, true, now).message,
	).toBe("The provider rejected the request parameters.");
});

test("a valid edit outside the Gallery profile is held, not retryable, with billing kept", () => {
	const held = summarizeJob(
		{
			...h3,
			provider: "toapis",
			model: "seedance-2-5",
			operation: "video-edit",
			business_id: "siluet-1",
			save_hold: "unsupported",
			billing: JSON.stringify({ status: "settled", credits: "40", usd: "0.2" }),
		},
		true,
		now,
	);
	expect(held).toMatchObject({
		library: "unsupported",
		retryable: false,
		billing: { status: "settled", credits: "40", usd: "0.2" },
	});
});

test("a local-frame video job names its frames by role and says video (G8c)", () => {
	const frameContract = (extra: Record<string, unknown> = {}) =>
		JSON.stringify({ v: 1, adapter: "poyo-video-v1", frames: ["start", "end"], ...extra });
	const frameJob = (overrides: Partial<ImageJob>) =>
		fileJob({
			model: "h3-max",
			operation: "first-and-last-frame-to-video",
			file_references: 2,
			contract: frameContract(),
			...overrides,
		});
	const two = summarizeJob(
		frameJob({ file_phase: "stored", file_stop: "unusable", file_stop_slot: 2 }),
		false,
		now,
		null,
		[
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
			{ position: 2, outcome: "unusable", attempts: 1, uncertain: 0 },
		],
	);
	expect(two.file).toEqual({
		references: 2,
		sources: { frames: ["start", "end"] },
		slots: [
			{ position: 1, outcome: "stored", attempts: 1, uncertain: 0, label: "starting frame" },
			{ position: 2, outcome: "unusable", attempts: 1, uncertain: 0, label: "ending frame" },
		],
	});
	expect(two.message).toBe("The upload for the ending frame returned a link the video cannot use.");
	expect(
		summarizeJob(
			frameJob({ file_stop: "duplicate", file_stop_slot: 2, file_other_slot: 1 }),
			false,
			now,
			null,
			[],
		).message,
	).toBe(
		"The upload for the ending frame returned the same link as the starting frame, so the video was not sent.",
	);
	expect(
		summarizeJob(frameJob({ file_stop: "interrupted", file_stop_slot: null }), false, now).message,
	).toBe("Siluet stopped before the video was sent.");
	expect(
		summarizeJob(frameJob({ file_stop: "stage-changed", file_stop_slot: 2 }), false, now).message,
	).toBe("Ending frame changed or could not be read after Review, so nothing more was sent.");
	// One file in both frames, read back from the stored contract after a restart.
	const shared = summarizeJob(
		frameJob({
			contract: frameContract({ shared: { "2": 1 } }),
			file_phase: "edit-recorded",
			state: "waiting",
		}),
		true,
		now,
		null,
		[{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 }],
	);
	expect(shared.file?.slots).toEqual([
		{
			position: 1,
			outcome: "stored",
			attempts: 1,
			uncertain: 0,
			label: "starting frame and ending frame",
		},
	]);
	// An unreadable contract names positions, as an image job does.
	const unread = summarizeJob(frameJob({ contract: "{" }), false, now, null, [
		{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 },
	]);
	expect(unread.file?.slots[0].label).toBe("reference 1");
});

test("the contract's share map is read defensively", () => {
	const job = (shared: unknown) =>
		summarizeJob(
			fileJob({
				model: "h3-max",
				operation: "first-and-last-frame-to-video",
				file_references: 2,
				contract: JSON.stringify({
					v: 1,
					adapter: "poyo-video-v1",
					frames: ["start", "end"],
					shared,
				}),
			}),
			false,
			now,
			null,
			[{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 }],
		).file?.slots[0].label;
	for (const malformed of [null, [], { 2: "1" }, { 3: 1 }, { 2: 2 }, { 1: 1 }, "x"])
		expect(job(malformed)).toBe("starting frame");
	expect(job({ 2: 1 })).toBe("starting frame and ending frame");
});

test("an unreadable Poyo.ai frame names a local file or a link (G8c)", () => {
	const rejected = (overrides: Partial<ImageJob>) =>
		summarizeJob(
			{
				...h3,
				operation: "first-and-last-frame-to-video",
				state: "rejected",
				rejection: "media-input",
				contract: JSON.stringify({ v: 1, adapter: "poyo-video-v1", frames: ["start", "end"] }),
				...overrides,
			},
			true,
			now,
		).message;
	expect(rejected({ file_phase: "edit-recorded", file_owner: "runtime", file_references: 2 })).toBe(
		"Poyo.ai could not read a frame image and created no task. Use a JPEG or PNG still.",
	);
	expect(rejected({})).toBe(
		"Poyo.ai could not read a frame image and created no task. Check that each frame link is public and points to a readable still image.",
	);
	// A Poyo.ai text video keeps the generic wording.
	expect(rejected({ operation: "text-to-video", contract: null })).toBe(
		"The provider rejected the request's media input.",
	);
});

test.each([
	{ operation: "first-frame-to-video" },
	{ model: "kling-4.0-flash" },
	{ provider: "toapis" },
] as const)("Jobs omits all Kling reference roles on a different job %j", (change) => {
	const contract = videoJobContract(klingReferenceKey, "b".repeat(64), {
		frames: ["start"],
		references: 2,
		subjectViews: [2, 3],
	});
	const job = { ...h3, ...klingReferenceKey, ...change, contract };
	const { frames, references } = summarizeJob(job, true, now);
	expect({ frames, references }).toEqual({ frames: undefined, references: undefined });
});

test("ToAPIs HappyWan Jobs never borrow the roles of a different reference contract", () => {
	const job = {
		...h3,
		provider: "toapis",
		model: "happywan",
		operation: "multimodal-reference-to-video",
	} as const;
	for (const contract of [
		toapisVideoJobContract(
			{ ...miniImageAudioKey, model: "muse-video", operation: "image-reference-to-video" },
			"f".repeat(64),
			"fixture",
			"mp4",
			{ references: 2 },
		),
		toapisVideoJobContract(miniImageAudioKey, "f".repeat(64), "fixture", undefined, {
			mediaCounts: { image: 1, audio: 1 },
		}),
		toapisVideoJobContract(
			{ ...miniImageAudioKey, model: "happywan", operation: "first-frame-to-video" },
			"f".repeat(64),
			"fixture",
		),
	]) {
		const { frames, references } = summarizeJob({ ...job, contract }, true, now);
		expect({ frames, references }).toEqual({ frames: undefined, references: undefined });
	}
});

test("Mini Jobs labels and refuses video references using the stored operation and count", () => {
	const operation = "video-reference-to-video";
	const job = {
		...h3,
		provider: "toapis",
		model: "seedance-2-mini",
		operation,
		state: "rejected",
		task_id: null,
		business_id: "siluet-job",
		rejection: "media-input",
		contract: JSON.stringify({
			operationKey: {
				provider: "toapis",
				model: "seedance-2-mini",
				route: "POST /v1/videos/generations",
				operation,
			},
			references: 1,
		}),
	} as const;
	expect(summarizeJob(job, true, now)).toMatchObject({
		references: ["Video reference"],
		message:
			"ToAPIs refused the video reference before creating a task. Check that the URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.",
	});
	for (const count of [2, 3]) {
		const contract = JSON.stringify({ ...JSON.parse(job.contract), references: count });
		expect(summarizeJob({ ...job, contract }, true, now)).toMatchObject({
			references: Array.from({ length: count }, (_, index) => `Video reference ${index + 1}`),
			message:
				"ToAPIs refused the video references before creating a task. Check that each URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.",
		});
	}
});

test("Mini Jobs names a confirmed refusal after the local WAV was uploaded", () => {
	const job = {
		...h3,
		...miniImageAudioKey,
		state: "rejected",
		rejection: "media-input",
		task_id: null,
		business_id: "siluet-job",
		file_owner: "fixture",
		file_phase: "edit-recorded",
		file_references: 2,
		contract: toapisVideoJobContract(miniImageAudioKey, "fixture", "fixture", undefined, {
			mediaCounts: { image: 1, audio: 1 },
		}),
	} as const;
	const slot = { position: 2, outcome: "stored", attempts: 1, uncertain: 0 } as const;
	expect(summarizeJob(job, true, now, null, [slot])).toMatchObject({
		references: ["Reference image", "Audio reference"],
		file: { slots: [{ ...slot, label: "Audio reference" }] },
		message:
			"The WAV uploaded successfully. ToAPIs refused the reference image or the uploaded audio before creating a task. Check the image and audio limits shown in Review.",
	});
	expect(summarizeJob({ ...job, file_phase: null }, true, now).message).toContain("both URLs");
	const stopped = { ...job, file_phase: "unsent", rejection: null, file_stop_slot: 2 } as const;
	expect(summarizeJob({ ...stopped, file_stop: "stage-changed" }, true, now).message).toBe(
		"Audio reference changed or could not be read after Review, so nothing more was sent.",
	);
	expect(
		summarizeJob({ ...stopped, file_phase: "stored", file_stop: "expired-link" }, true, now)
			.message,
	).toBe("The hosted link for the audio reference expired before the video was sent.");
});

test("Mini Jobs numbers stored audio references independently of images and excludes W1", () => {
	const job = {
		...h3,
		...miniImageAudioKey,
		state: "rejected",
		rejection: "media-input",
		task_id: null,
		business_id: "siluet-job",
		contract: toapisVideoJobContract(miniImageAudioKey, "d".repeat(64), "old", undefined, {
			mediaCounts: { image: 1, audio: 3 },
		}),
	} as const;
	const linked = summarizeJob(job, true, now);
	expect(linked.references).toEqual([
		"Reference image",
		"Audio reference 1",
		"Audio reference 2",
		"Audio reference 3",
	]);
	expect(linked.message).toContain("each audio");
	const invalid = summarizeJob(
		{ ...job, file_phase: "edit-recorded", file_references: 4 },
		true,
		now,
	);
	expect(invalid.references).toBeUndefined();
	expect(invalid.message).toBe("The provider rejected the request's media input.");
});

test("Mini Jobs locates a WAV after all stored images and never guesses roles from bad counts", () => {
	const job = {
		...h3,
		...miniImageAudioKey,
		state: "rejected",
		rejection: "media-input",
		task_id: null,
		business_id: "siluet-job",
		contract: toapisVideoJobContract(miniImageAudioKey, "d".repeat(64), "old", undefined, {
			mediaCounts: { image: 9, audio: 1 },
		}),
	} as const;
	const references = [
		...Array.from({ length: 9 }, (_, i) => `Reference image ${i + 1}`),
		"Audio reference",
	];
	const linked = summarizeJob(job, true, now);
	expect(linked.references).toEqual(references);
	expect(linked.message).toContain("each URL");
	const wav = {
		...job,
		file_owner: "fixture",
		file_phase: "edit-recorded",
		file_references: 10,
	} as const;
	const slot = { position: 10, outcome: "stored", attempts: 1, uncertain: 0 } as const;
	const uploaded = summarizeJob(wav, true, now, null, [slot]);
	expect(uploaded.file?.slots[0].label).toBe("Audio reference");
	expect(uploaded.message).toContain("a reference image or the uploaded audio");
	const stopped = { ...wav, file_phase: "stored", rejection: null, file_stop_slot: 10 } as const;
	expect(
		summarizeJob({ ...stopped, file_stop: "duplicate", file_other_slot: 2 }, true, now).message,
	).toBe(
		"The upload for the audio reference returned the same link as reference image 2, so the video was not sent.",
	);
	const contract = JSON.stringify({
		...JSON.parse(job.contract),
		references: 2,
		mediaCounts: { image: 10, audio: 1 },
	});
	const invalid = summarizeJob({ ...job, contract }, true, now);
	expect(invalid.references).toBeUndefined();
	expect(invalid.message).toBe("The provider rejected the request's media input.");
});

test("an unavailable set's old revision never stands in for a failed or running Download again", () => {
	const job: ImageJob = {
		...h3,
		id: "set",
		model: "kling-4.0-image",
		operation: "image-generation",
		save_seconds: null,
	};
	const old = {
		requested: 2,
		delivered: 2,
		saved: 2,
		members: [
			{ position: 1, state: "saved" as const },
			{ position: 2, state: "saved" as const },
		],
	};
	const outcome = {
		requested: 2,
		delivered: 2,
		saved: 0,
		members: [
			{ position: 1, state: "unavailable" as const, reason: "transfer" as const },
			{ position: 2, state: "unavailable" as const, reason: "transfer" as const },
		],
	};
	const failed = { ...job, save_hold: "failed" as const, save_outcome: JSON.stringify(outcome) };
	expect(summarizeJob(failed, true, now, "unavailable-set", [], old)).toMatchObject({
		library: "failed",
		set: outcome,
	});
	const saving = { ...job, save_due: now, save_attempt: "claim" };
	const summary = summarizeJob(saving, true, now, "unavailable-set", [], old);
	expect(summary.library).toBe("saving");
	expect(summary.set).toBeUndefined();
	expect(summarizeJob(job, true, now, "saved", [], old).set).toEqual(old);
});

test("removed sets keep the retry decision without displaying old outcomes", () => {
	const removed = (state: "refused" | "unavailable") =>
		summarizeJob(
			{
				...h3,
				model: "kling-4.0-image",
				operation: "image-generation",
				video_terms: null,
				save_seconds: null,
				save_hold: "removed",
				save_outcome: JSON.stringify({
					requested: 2,
					delivered: 2,
					saved: 0,
					members: [
						{ position: 1, state: "refused" },
						{ position: 2, state },
					],
				}),
			},
			true,
			now,
		);
	const final = removed("refused");
	expect(final).toMatchObject({ library: "removed", retryable: false });
	expect(final.set).toBeUndefined();
	expect(removed("unavailable").retryable).toBe(true);
});

test("only failed Save with a disk hold tells Jobs to free space", () => {
	const job = {
		...h3,
		save_hold: "failed",
		save_outcome: '{ "reason": "disk" }',
	} as const;
	expect(summarizeJob(job, true, now)).toMatchObject({ diskFull: true, retryable: true });
	expect(summarizeJob({ ...job, save_outcome: null }, true, now).diskFull).toBeUndefined();
	expect(summarizeJob(job, true, now, "saved").diskFull).toBeUndefined();
});

test("set capture reports space separately from member outcomes and only during the relevant retry", () => {
	const job = {
		...h3,
		model: "kling-4.0-image",
		operation: "image-generation",
		save_seconds: null,
		save_hold: null,
		save_due: null,
	};
	const saved = {
		requested: 2,
		delivered: 2,
		saved: 1,
		members: [
			{ position: 1, state: "saved" as const },
			{ position: 2, state: "unavailable" as const, reason: "transfer" as const },
		],
	};
	const failed = {
		...saved,
		saved: 0,
		members: [
			{ position: 1, state: "refused" as const, reason: "mime" as const },
			saved.members[1],
		],
	};
	const summary = summarizeJob(
		{ ...job, save_hold: "failed", save_outcome: JSON.stringify({ ...failed, reason: "disk" }) },
		true,
		now,
	);
	expect(summary).toMatchObject({ diskFull: true, retryable: true, set: failed });
	expect(summary.set).not.toHaveProperty("reason");
	expect(
		summarizeJob({ ...job, save_outcome: '{"reason":"disk"}' }, true, now, "saved", [], saved),
	).toMatchObject({ diskFull: true, missingRetryable: true, set: saved });
	const unsupported = {
		...failed,
		members: [failed.members[0], { ...failed.members[0], position: 2 }],
	};
	expect(
		summarizeJob(
			{ ...job, save_hold: "unsupported", save_outcome: JSON.stringify(unsupported) },
			true,
			now,
		),
	).toMatchObject({ library: "unsupported", retryable: false, set: unsupported });
	const pending = {
		...job,
		save_outcome: '{"captureSet":"private-token","reasons":["transfer","transfer"]}',
	};
	expect(summarizeJob(pending, true, now, "verifying").library).toBe("saving");
	const recovering = summarizeJob(pending, true, now, "saved", [], saved);
	expect(recovering.missingRetryable).toBe(false);
	expect(JSON.stringify(recovering)).not.toContain("private-token");
});

test("a local preview disk hold offers only local retry, even after expiry and key loss", () => {
	const job = {
		...h3,
		save_hold: "failed" as const,
		save_outcome: '{"reason":"disk","preview":true}',
	};
	for (const result of [
		summarizeJob(job, true, now),
		summarizeJob({ ...job, expires_at: now }, false, now),
	])
		expect(result).toMatchObject({
			library: "failed",
			diskFull: true,
			retryPreview: true,
			retryable: false,
		});
});

test("Jobs names localized links in order even without a file phase", () => {
	const key = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		operation: "localized-mask-image-edit",
		route: "POST /api/generate/submit",
	} as const;
	for (const guides of [0, 3]) {
		const contract = imageJobContract(
			key,
			"a".repeat(64),
			undefined,
			{ references: 1, masks: 1, guides },
			1,
			2 + guides,
		);
		const job = { ...h3, ...key, contract, video_terms: null, save_seconds: null };
		const summary = summarizeJob(job, true, now);
		expect(summary.file).toBeUndefined();
		expect(summary.references).toEqual(
			["Source image", "Mask", "Guide 1", "Guide 2", "Guide 3"].slice(0, 2 + guides),
		);
		expect(
			summarizeJob({ ...job, model: "ideogram-v4.5-edit" }, true, now).references,
		).toBeUndefined();
	}
});
