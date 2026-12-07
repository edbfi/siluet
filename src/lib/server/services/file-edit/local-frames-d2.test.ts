// The seven D2 fixtures for local frames on H3 Max (G8c; catalog engine spec, Check 13): first
// frame and first-and-last frame with staged JPEG frames, through /video/file-review and
// /video/file-queue, the file dispatcher, the shipped video tracking, automatic Save and Gallery.
// Every provider answer is an offline fixture; no live call is made.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { fileAttemptStore } from "../../db/file-attempt";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import type { UploadOutcome } from "../../providers/file-upload";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";
import { sendFileVideo } from "./transfer";

const credential = "fixture-wan-key";
const taskId = "h3-local-task-1";
const resultUrl = "https://cdn.example.net/h3-local.mp4?sig=signed-result-sentinel";
const prompt = "The lantern drifts from the first frame to the last";
const scope = { owner: "creator", session: "local-frames-session" };
const hosted = (upload: number) => `https://files.poyo.ai/h3-frame-${upload}.jpg`;
type Operation = "first-frame-to-video" | "first-and-last-frame-to-video";
const keyOf = (operation: Operation) =>
	({ provider: "poyo", model: "h3-max", route: "POST /api/generate/submit", operation }) as const;

let operation: Operation;
let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: { model: string; input: Record<string, unknown> }[];
let uploads: number;
let reads: number;
let transfers: number;
let upload: (count: number) => Promise<UploadOutcome>;
let submit: () => Response;
let status: () => Response;
let media: () => Response;

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "video", file_url: resultUrl }],
		},
	});
const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	reads++;
	return status();
};
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async () => {
		transfers++;
		return media();
	},
};
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });

beforeEach(async () => {
	operation = "first-and-last-frame-to-video";
	now = Date.now();
	posts = [];
	uploads = 0;
	reads = 0;
	transfers = 0;
	upload = async (count) => ({ kind: "ready", url: hosted(count) });
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = clip;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", credential, now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(owner = "runtime") {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
	});
	const gallery = createGallery(installation);
	const files = await createFileQueue(
		installation,
		owner,
		stages,
		store.credential,
		fileDispatcher(installation, owner, jobs.schedule, {
			now: () => now,
			pin: async () => fetch,
			balance: async () => "10",
			async upload() {
				uploads++;
				return upload(uploads);
			},
			video: (key, request) => sendFileVideo(key, request, fetch),
		}),
		{ loadFeeds: async () => ({}), now: () => now },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await fileAttemptStore(installation, owner).recover(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		files,
		stages,
		async close() {
			await files.close();
			jobs.close();
			await autoSave.close();
		},
	};
}
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);
const job = (id: string) =>
	installation.use((db) =>
		db.get<Record<string, unknown>>(sql`SELECT * FROM image_job WHERE id=${id}`),
	);

/** Stage one JPEG frame of `width × height`, as preparation would, in its own draft. */
async function staged(fill: number, width = 2000, height = 2000) {
	if (!runtime) throw new Error("No runtime.");
	const bytes = new Uint8Array(64).fill(fill);
	return (await runtime.stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			bytes,
			digest: createHash("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime: "image/jpeg",
			transform: "none",
			revision: 0,
			rotated: false,
			width,
			height,
		},
	)) as StageDescriptor;
}
const settings = { duration: 5, resolution: "768p" };
const request = (frames: readonly StageDescriptor[], extra: Record<string, unknown> = {}) => ({
	draft: {
		model: "h3-max",
		operation,
		prompt,
		options: settings,
		frames: frames.map((stage) => ({ kind: "file", stage })),
	},
	operationKey: keyOf(operation),
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	...extra,
});
const parsed = (value: unknown, action: "review" | "submit") => {
	const live = parseFileRequest(value, action);
	if (!live || !("derivedVideoFile" in live) || live.referenceFiles)
		throw new Error(`Unparsed: ${JSON.stringify(live)}`);
	return live;
};
/** Review two frames (one for first frame), accept the terms, Queue, and wait for the dispatch. */
async function queueOnce() {
	if (!runtime) throw new Error("No runtime.");
	const frames =
		operation === "first-frame-to-video" ? [await staged(1)] : [await staged(1), await staged(2)];
	const reviewed = await runtime.files.frames.review(scope, parsed(request(frames), "review"));
	if (!("token" in reviewed)) throw new Error(`No Review: ${JSON.stringify(reviewed)}`);
	const click = parsed(
		request(
			reviewed.files.map(({ stage }) => stage),
			{ token: reviewed.token, acceptUnknown: true, acceptTerms: true },
		),
		"submit",
	);
	const claimed = await runtime.files.frames.submit(scope, click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	for (let wait = 0; wait < 400; wait++) {
		const phase = (await job(claimed.jobId))?.file_phase;
		if (!["claimed", "uploading", "uploaded", "editing"].includes(String(phase))) break;
		await Bun.sleep(5);
	}
	return { id: claimed.jobId, click, frames };
}
const urls = () => (operation === "first-frame-to-video" ? [hosted(1)] : [hosted(1), hosted(2)]);
const body = () => ({
	model: "h3-max",
	input: { prompt, ...settings, image_urls: urls(), enable_safety_checker: false },
});

describe.each(["first-frame-to-video", "first-and-last-frame-to-video"] as const)(
	"H3 Max %s with local frames: the seven D2 cases",
	(op) => {
		const files = op === "first-frame-to-video" ? 1 : 2;
		beforeEach(() => {
			operation = op;
		});

		test("acceptance: the uploads in role order, one POST, then Save", async () => {
			runtime = await open();
			const { id } = await queueOnce();
			expect(uploads).toBe(files);
			expect(posts).toEqual([body()]);
			expect(posts[0].input).not.toHaveProperty("aspect_ratio");
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({
				state: "completed",
				library: "saved",
				video: true,
			});
			expect(transfers).toBe(1);
		});

		test("confirmed rejection: an upload 400 sends no POST; a submit file_format_error is one POST with the local-file advice", async () => {
			upload = async () => ({ kind: "rejected", reason: "validation" });
			runtime = await open();
			const refused = await queueOnce();
			expect(await job(refused.id)).toMatchObject({
				file_phase: "upload-rejected",
				state: "rejected",
			});
			expect(posts).toEqual([]);
			upload = async (count) => ({ kind: "ready", url: hosted(count) });
			uploads = 0;
			submit = () =>
				Response.json({ code: 400, error: { type: "file_format_error" } }, { status: 400 });
			const { id, click } = await queueOnce();
			expect(await summary(id)).toMatchObject({
				state: "rejected",
				retryable: false,
				message:
					"Poyo.ai could not read a frame image and created no task. Use a JPEG or PNG still.",
			});
			expect(await runtime.files.frames.submit(scope, click)).toEqual({ jobId: id });
			expect(posts).toEqual([body()]);
		});

		test("confirmed rejection: a failed task keeps the generic failure message", async () => {
			runtime = await open();
			const { id } = await queueOnce();
			status = () =>
				Response.json({
					code: 200,
					data: {
						task_id: taskId,
						status: "failed",
						error_message: "The first frame image could not be decoded.",
					},
				});
			now += 10_000;
			await runtime.jobs.refresh(id);
			expect(await summary(id)).toMatchObject({
				state: "failed",
				message: "The provider reported that the job failed.",
			});
			expect(JSON.stringify(await summary(id))).not.toContain("decoded");
		});

		test("uncertain submission: a lost upload receipt stops before the POST; a lost acknowledgement is never resubmitted", async () => {
			upload = async () => ({ kind: "unknown" });
			runtime = await open();
			const lost = await queueOnce();
			expect(await job(lost.id)).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
			expect(posts).toEqual([]);
			upload = async (count) => ({ kind: "ready", url: hosted(count) });
			uploads = 0;
			submit = () => {
				throw new Error("connection reset after the request was written");
			};
			const { id } = await queueOnce();
			expect(await job(id)).toMatchObject({ file_phase: "edit-unknown", state: "unknown" });
			now += 60_000;
			await runtime.jobs.refresh(id);
			expect(posts).toEqual([body()]);
			expect(reads).toBe(0);
		});

		test("throttling: a full upload window answers cooldown before any upload; a submit 429 closes the gate", async () => {
			runtime = await open();
			const frames =
				op === "first-frame-to-video" ? [await staged(3)] : [await staged(3), await staged(4)];
			for (let started = 0; started < 10; started++)
				await installation.use((db) =>
					db.run(sql`INSERT INTO poyo_upload_start(started) VALUES(${now - 1000 + started})`),
				);
			const reviewed = await runtime.files.frames.review(scope, parsed(request(frames), "review"));
			if (!("token" in reviewed)) throw new Error("No Review.");
			const click = parsed(
				request(
					reviewed.files.map(({ stage }) => stage),
					{ token: reviewed.token, acceptUnknown: true, acceptTerms: true },
				),
				"submit",
			);
			expect(await runtime.files.frames.submit(scope, click)).toMatchObject({ error: "cooldown" });
			expect([uploads, posts.length]).toEqual([0, 0]);
			await installation.use((db) => db.run(sql`DELETE FROM poyo_upload_start`));
			submit = () =>
				Response.json(
					{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
					{ status: 429, headers: { "retry-after": "30" } },
				);
			const { id } = await queueOnce();
			expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
			const gate = await installation.use((db) =>
				db.get<{ submit_after: number }>(
					sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
				),
			);
			expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
			expect(posts).toEqual([body()]);
		});

		test("expiry: a hosted link expired before the POST stops with no POST; Retry download reads status only", async () => {
			upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now - 1 });
			runtime = await open();
			const expired = await queueOnce();
			expect(await job(expired.id)).toMatchObject({ file_stop: "expired-link" });
			expect(posts).toEqual([]);
			upload = async (count) => ({ kind: "ready", url: hosted(count) });
			uploads = 0;
			media = () => new Response(null, { status: 404 });
			const { id } = await queueOnce();
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			for (const wait of [30_000, 120_000]) {
				now += wait;
				runtime.autoSave.start();
				await settle();
			}
			const before = reads;
			media = clip;
			expect(await runtime.autoSave.retry(id)).toBe(true);
			await settle();
			expect(await summary(id)).toMatchObject({ library: "saved" });
			expect(reads).toBeGreaterThanOrEqual(before);
			expect(posts).toEqual([body()]);
		});

		test("failed download: three CDN failures end in Retry download, with no new POST", async () => {
			media = () => new Response(null, { status: 404 });
			runtime = await open();
			const { id } = await queueOnce();
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			for (const wait of [30_000, 120_000]) {
				now += wait;
				runtime.autoSave.start();
				await settle();
			}
			expect(transfers).toBe(3);
			expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
			expect(posts).toEqual([body()]);
		});

		test("replay across restart: the same click returns the same job; an interrupted upload recovers as unknown and is not resent", async () => {
			runtime = await open();
			const { id, click } = await queueOnce();
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			expect(await runtime.files.frames.submit(scope, click)).toEqual({ jobId: id });
			expect([uploads, posts.length]).toEqual([files, 1]);
			// An upload in flight when its runtime stops.
			const hanging = Promise.withResolvers<UploadOutcome>();
			upload = () => hanging.promise;
			uploads = 0;
			const first = runtime;
			const pending = queueOnceWithoutWaiting();
			for (let wait = 0; wait < 200 && uploads === 0; wait++) await Bun.sleep(5);
			const interrupted = await pending;
			runtime = await open("runtime-2");
			expect(await job(interrupted.id)).toMatchObject({
				file_phase: "upload-unknown",
				state: "unknown",
			});
			expect(await runtime.files.frames.submit(scope, interrupted.click)).toEqual({
				jobId: interrupted.id,
			});
			hanging.resolve({ kind: "unknown" });
			await first.close();
			expect([uploads, posts.length]).toEqual([1, 1]);
		});
	},
);

/** Review and Queue without waiting for the dispatcher. */
async function queueOnceWithoutWaiting() {
	if (!runtime) throw new Error("No runtime.");
	const frames =
		operation === "first-frame-to-video" ? [await staged(5)] : [await staged(5), await staged(6)];
	const reviewed = await runtime.files.frames.review(scope, parsed(request(frames), "review"));
	if (!("token" in reviewed)) throw new Error("No Review.");
	const click = parsed(
		request(
			reviewed.files.map(({ stage }) => stage),
			{ token: reviewed.token, acceptUnknown: true, acceptTerms: true },
		),
		"submit",
	);
	const claimed = await runtime.files.frames.submit(scope, click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	return { id: claimed.jobId, click };
}
