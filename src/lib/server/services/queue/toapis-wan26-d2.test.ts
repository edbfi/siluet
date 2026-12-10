import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { wan26TextKey } from "../../../shared/media-catalog/toapis-video-rows";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";

const model = wan26TextKey.model;
const credential = "fixture-key";
const origin = "https://toapis.com";
const endpoint = `${origin}/v1/videos/generations`;
const taskId = "video_fixture_wan26";
const prompt = "A quiet pier";
const options = {
	duration: 2,
	size: "1280*720",
	audio: true,
	watermark: false,
	prompt_extend: true,
};
const request = {
	operationKey: wan26TextKey,
	draft: { model, operation: wan26TextKey.operation, prompt, options },
	count: 1,
	retryLimit: 0,
};
const expectedBody = { ...options, model, prompt, disable_nsfw: false };

let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let now: number;
let posts: unknown[];
let reads: string[];
let transfers: number;
let submit: () => Response;
let status: () => Response;
let download: () => Response;

const acknowledgement = (object = "video", task_id = taskId) =>
	Response.json({ id: taskId, task_id, object, model, status: "" });
const finish = (formats = ["mp4"], expiresAt = Math.floor(now / 1000) + 3600) =>
	Response.json({
		id: taskId,
		object: "generation.task",
		model,
		status: "completed",
		billing: { credits: "26", cost_usd: "0.13", status: "settled" },
		expires_at: expiresAt,
		result: {
			type: "video",
			data: formats.map((format) => ({ url: "https://cdn.example.net/wan.mp4", format })),
		},
	});

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-10T12:00:00Z");
	posts = [];
	reads = [];
	transfers = 0;
	submit = acknowledgement;
	status = finish;
	download = () => new Response(new Uint8Array(h264Aac()));
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((conn) =>
		conn.run(sql`INSERT INTO provider_inventory VALUES
		('toapis',${origin},'video',1,1,${now},'succeeded',${JSON.stringify([model])})`),
	);
});

afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open() {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				posts.push(JSON.parse(String(init.body)));
				return submit();
			}
			reads.push(url);
			return status();
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(db, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				transfers++;
				return download();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => ({}),
		},
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}

async function claim() {
	runtime = await open();
	const draft = parseDerivedVideoRequest({ ...request, acceptUnknown: false }, "review");
	if (!draft) throw new Error("Missing Wan 2.6 draft.");
	const review = await runtime.queue.review("owner", draft);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	const click = parseDerivedVideoRequest(
		{ ...request, acceptUnknown: true, token: review.token },
		"submit",
	);
	if (!click) throw new Error("Missing Wan 2.6 claim.");
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	expect(posts).toEqual([expectedBody]);
	return { ...runtime, jobId: job.jobId, click };
}

async function refresh(api: Awaited<ReturnType<typeof claim>>) {
	now += 10_000;
	await api.jobs.refresh(api.jobId);
	await Bun.sleep(5);
	await api.autoSave.idle();
}

test.each(["video", "generation.task"])("accepts %s and saves the task once", async (object) => {
	submit = () => acknowledgement(object);
	const api = await claim();
	await refresh(api);
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(transfers).toBe(1);
	expect(await createGallery(db).list()).toHaveLength(1);
	expect(await api.jobs.list()).toMatchObject([
		{ library: "saved", billing: { status: "settled", credits: "26", usd: "0.13" } },
	]);
});

test("records a D4 rejection without retrying", async () => {
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "disable_nsfw",
					message: "Field refused",
				},
			},
			{ status: 400 },
		);
	const { jobs, queue, jobId, click } = await claim();
	expect(await jobs.list()).toMatchObject([{ state: "rejected" }]);
	expect(await queue.submit("owner", click)).toEqual({ jobId });
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
});

test.each([
	["lost acknowledgement", () => new Response(null, { status: 502 })],
	["mismatched task ID", () => acknowledgement("video", "video_fixture_other")],
] as const)("%s stays uncertain across restart and replay", async (_, response) => {
	submit = response;
	const { jobId, click } = await claim();
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open();
	await runtime.jobs.lookup(jobId);
	await runtime.jobs.refresh(jobId);
	expect(await runtime.jobs.list()).toMatchObject([{ state: "unknown", canLookup: false }]);
	expect(await runtime.queue.submit("owner", click)).toEqual({ jobId });
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
});

test("records submission throttling", async () => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await claim();
	expect(await jobs.list()).toMatchObject([{ throttled: true }]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test("never downloads an expired result", async () => {
	status = () => finish(["mp4"], Math.floor(now / 1000) - 1);
	const api = await claim();
	await refresh(api);
	expect(await api.jobs.list()).toMatchObject([{ library: "expired" }]);
	expect(transfers).toBe(0);
});

test("leaves a failed transfer retryable and retries the same task", async () => {
	download = () => new Response(null, { status: 404 });
	const api = await claim();
	await refresh(api);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		api.autoSave.start();
		await Bun.sleep(5);
		await api.autoSave.idle();
	}
	expect(await api.jobs.list()).toMatchObject([{ library: "failed", retryable: true }]);
	expect(transfers).toBe(3);
	download = () => new Response(new Uint8Array(h264Aac()));
	expect(await api.autoSave.retry(api.jobId)).toBe(true);
	await Bun.sleep(5);
	await api.autoSave.idle();
	expect(await api.jobs.list()).toMatchObject([{ library: "saved" }]);
	expect(reads).toEqual([`${endpoint}/${taskId}`, `${endpoint}/${taskId}`]);
	expect(posts).toHaveLength(1);
});

test.each([[["mov"]], [["mp4", "mp4"]]])(
	"holds a result with reported formats %j before download",
	async (formats) => {
		status = () => finish(formats);
		const api = await claim();
		await refresh(api);
		expect(transfers).toBe(0);
		expect(await createGallery(db).list()).toEqual([]);
	},
);
