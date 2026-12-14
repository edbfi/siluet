import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledToapis from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { declareAvcSize, h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { hailuo02Key, hailuo23Key } from "../../../shared/media-catalog/hailuo";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { videoByteLimit } from "../../../shared/video-studio/frame-limits";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import sibling from "../../providers/toapis/MiniMax-Hailuo-2.3.check.json";
import check from "../../providers/toapis/MiniMax-Hailuo-02.retry.check.json";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const model = hailuo02Key.model;
const credential = "fixture-key";
const origin = "https://api.toapis.com";
const endpoint = `${origin}/v1/videos/generations`;
const recordedAcknowledgement = check.acknowledgement.body;
const taskId = recordedAcknowledgement.id;
const prompt = "A quiet pier [Push in]";
const options = { duration: 6, resolution: "1080P" };
const requestFor = (key: typeof hailuo02Key | typeof hailuo23Key) => ({
	operationKey: key,
	draft: { model: key.model, operation: key.operation, prompt: ` ${prompt} `, options },
	count: 1,
	retryLimit: 0,
});
const expectedPost = JSON.stringify({ ...options, disable_nsfw: false, model, prompt });
// Only the task response supplies a charge. The recorded check supplies no rate.
const billing = { credits: "26", usd: "0.13", status: "settled" };
const feeds = decodePricingFeeds(bundledToapis);

let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let now: number;
let posts: string[];
let reads: string[];
let transfers: number;
let submit: () => Response;
let status: () => Response;
let download: () => Response;

const acknowledgement = (edit: object = {}) =>
	Response.json({ ...recordedAcknowledgement, ...edit });
const finish = (formats = ["mp4"], expiresAt = Math.floor(now / 1000) + 3600, edit: object = {}) =>
	Response.json({
		id: taskId,
		object: "generation.task",
		model,
		status: "completed",
		billing: { credits: billing.credits, cost_usd: billing.usd, status: billing.status },
		expires_at: expiresAt,
		result: {
			type: "video",
			data: formats.map((format) => ({
				url: "https://cdn.example.net/hailuo.mp4?sig=private",
				format,
			})),
		},
		...edit,
	});

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-14T12:00:00Z");
	posts = [];
	reads = [];
	transfers = 0;
	submit = acknowledgement;
	status = finish;
	download = () => new Response(new Uint8Array(h264Aac()));
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((conn) =>
		conn.run(sql`INSERT INTO provider_inventory VALUES
		('toapis',${origin},'video',1,1,${now},'succeeded',${JSON.stringify([model, hailuo23Key.model])})`),
	);
});

afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows) {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				posts.push(String(init.body));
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
		{ rows, now: () => now, feeds: async () => feeds },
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

async function restart(rows = derivedVideoRows) {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open(rows);
	return runtime;
}

async function reviewRequest(key: typeof hailuo02Key | typeof hailuo23Key = hailuo02Key) {
	const request = requestFor(key);
	if (!runtime) throw new Error("Missing Hailuo runtime.");
	const draft = parseDerivedVideoRequest({ ...request, acceptUnknown: false }, "review");
	if (!draft) throw new Error("Missing Hailuo draft.");
	const review = await runtime.queue.review("owner", draft);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	const click = parseDerivedVideoRequest(
		{ ...request, acceptUnknown: true, token: review.token },
		"submit",
	);
	if (!click) throw new Error("Missing Hailuo claim.");
	return { draft, review, click };
}

async function claim() {
	runtime = await open();
	const { click } = await reviewRequest();
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	expect(posts).toEqual([expectedPost]);
	return { ...runtime, jobId: job.jobId, click };
}

async function refresh(api: Awaited<ReturnType<typeof claim>>) {
	now += 10_000;
	await api.jobs.refresh(api.jobId);
	await api.autoSave.idle();
}

test("saves an 11-second MP4 and keeps prompts and links out of Jobs", async () => {
	expect(recordedAcknowledgement.status).toBe("");
	download = () => new Response(retimeClip(h264Aac(), 11, 2));
	const api = await claim();
	await refresh(api);
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(transfers).toBe(1);
	expect(await createGallery(db).list()).toHaveLength(1);
	const jobs = await api.jobs.list();
	expect(jobs).toMatchObject([{ library: "saved", billing }]);
	expect(JSON.stringify(jobs)).not.toContain(prompt);
	expect(JSON.stringify(jobs)).not.toContain("sig=private");
});

test("2.3 names 02 as representative and uses only its own recorded acknowledgement", async () => {
	runtime = await open();
	const { review, click } = await reviewRequest(hailuo23Key);
	const wording = JSON.stringify(review);
	expect(wording).toContain("Same request path as verified MiniMax-Hailuo-02");
	expect(wording).toContain("2026-12-14");
	expect(wording).toContain("only with one paid check of its file format");
	expect(wording).not.toMatch(/fallback pricing|standard route|aspect_ratio/i);
	submit = () => Response.json(sibling.acknowledgement.body);
	expect(sibling.acknowledgement.body.status).toBe("");
	const result = await runtime.queue.submit("owner", click);
	expect(result).toHaveProperty("jobId");
	expect(posts.map((body) => JSON.parse(body))).toEqual([
		{ model: sibling.model, prompt, ...options, disable_nsfw: false },
	]);
	expect(await runtime.jobs.list()).toMatchObject([
		{ state: "waiting", taskId: sibling.acknowledgement.body.id },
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
	["mismatched task ID", () => acknowledgement({ task_id: "video_fixture_other" })],
	["poll object at submission", () => acknowledgement({ object: "generation.task" })],
	["wrong acknowledgement model", () => acknowledgement({ model: sibling.model })],
	["missing acknowledgement ID", () => acknowledgement({ id: "" })],
] as const)("%s stays uncertain across restart and replay", async (_, response) => {
	submit = response;
	const { jobId, click } = await claim();
	const runtime = await restart();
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
		await api.autoSave.idle();
	}
	expect(await api.jobs.list()).toMatchObject([{ library: "failed", retryable: true }]);
	expect(transfers).toBe(3);
	download = () => new Response(new Uint8Array(h264Aac()));
	expect(await api.autoSave.retry(api.jobId)).toBe(true);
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
		expect(await api.jobs.list()).toMatchObject([
			{ state: "completed", library: "unsupported", retryable: false, billing },
		]);
		expect(transfers).toBe(0);
		expect(await createGallery(db).list()).toEqual([]);
		expect(posts).toEqual([expectedPost]);
	},
);

test.each([
	["object", { object: "video" }],
	["task ID", { id: "video_fixture_other" }],
	["task_id", { task_id: "video_fixture_other" }],
	["model", { model: sibling.model }],
] as const)("a mismatched status %s pauses the acknowledged task", async (_, edit) => {
	status = () => finish(["mp4"], undefined, edit);
	const api = await claim();
	await refresh(api);
	const job = await db.use((conn) =>
		conn.get<{ pause_reason: string; task_id: string }>(sql`
			SELECT pause_reason, task_id FROM image_job WHERE id=${api.jobId}`),
	);
	expect(job).toMatchObject({ pause_reason: "unknown-status", task_id: taskId });
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(transfers).toBe(0);
	expect(await createGallery(db).list()).toEqual([]);
	expect(posts).toEqual([expectedPost]);
});

test("an acknowledged job preserves its contract and replays after its page is re-pinned and its credential removed", async () => {
	const { jobs, jobId, click } = await claim();
	expect(await jobs.list()).toMatchObject([{ state: "waiting", taskId }]);
	const savedJob = () =>
		db.use((conn) =>
			conn.get<{ business_id: string | null; contract: string; save_seconds: number }>(sql`
				SELECT business_id, contract, save_seconds FROM image_job WHERE id=${jobId}`),
		);
	const job = await savedJob();
	if (!job) throw new Error("Missing Hailuo job.");
	expect(job).toMatchObject({ business_id: null, save_seconds: 10 });
	expect(JSON.parse(job.contract)).toMatchObject({
		operationKey: hailuo02Key,
		result: { responseModel: model },
		recovery: "uncorrelated",
		submitObjects: ["video"],
		container: "checked",
	});
	await providerStore(db).remove("toapis");
	const row = toapisVideoQueueRowFor(hailuo02Key);
	if (!row?.page) throw Error("Missing row");
	const page = { ...row.page, sha256: "0".repeat(64) };
	const reopened = await restart({
		...derivedVideoRows,
		row: () => ({ ...row, page }),
	});
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId });
	expect(await reopened.jobs.list()).toMatchObject([{ taskId }]);
	expect(await savedJob()).toEqual(job);
	expect(posts).toEqual([expectedPost]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test("stale or crossed notes block fresh claims and invalidate earlier Review", async () => {
	runtime = await open();
	const { draft, click } = await reviewRequest();
	const row = toapisVideoQueueRowFor(hailuo02Key);
	const other = toapisVideoQueueRowFor(hailuo23Key);
	if (!row?.refusedTier || !row.page || !other) throw Error("Missing Hailuo notes");
	const { refusedTier } = row;
	const stale = "0".repeat(64);
	for (const edit of [
		{ page: { ...row.page, sha256: stale } },
		{ countNote: undefined },
		{ countNote: other.countNote },
		{ containerNote: undefined },
		{ containerNote: other.containerNote },
		{ refusedTier: undefined },
		...["page", "statusGuide", "record"].map((pin) => ({
			refusedTier: { ...refusedTier, [pin]: stale },
		})),
	]) {
		const reopened = await restart({ ...derivedVideoRows, row: () => ({ ...row, ...edit }) });
		const held = await reopened.queue.review("owner", draft);
		if (!("token" in held)) throw Error("Missing held Review");
		expect(held.blockers.length).toBeGreaterThan(0);
		for (const token of [held.token, click.token])
			expect(await reopened.queue.submit("owner", { ...click, token })).toMatchObject({
				error: "stale",
			});
		expect(await reopened.jobs.list()).toEqual([]);
	}
	expect(posts).toEqual([]);
});

test("Review blocks forged fields, media and 512P at 6 s before signing", async () => {
	runtime = await open();
	const request = requestFor(hailuo02Key);
	for (const edit of [
		{ resolution: "512P" },
		{ aspect_ratio: "16:9" },
		{ metadata: {} },
		{ disable_nsfw: true },
		{ image_urls: ["https://example.net/f.png"] },
	]) {
		const forged = parseDerivedVideoRequest(
			{
				...request,
				draft: { ...request.draft, options: { ...options, ...edit } },
				acceptUnknown: false,
			},
			"review",
		);
		if ("metadata" in edit || "image_urls" in edit) {
			expect(forged).toBeNull();
		} else {
			if (!forged) throw Error("Expected a scalar option to reach Review");
			expect(await runtime.queue.review("owner", forged)).toEqual({ error: "invalid" });
		}
	}
	expect(posts).toEqual([]);
});

test("Queue requires consent, binds the reviewed tier and rechecks account access", async () => {
	runtime = await open();
	const { review, click } = await reviewRequest();
	expect(feeds.toapis).toBeDefined();
	expect(review).toMatchObject({
		blockers: [],
		quote: { status: "unknown", reason: "unsupported-model" },
		requiresConsent: true,
	});
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(posts).toEqual([]);
	const draft = { ...click.draft, options: { ...options, resolution: "768P" } };
	expect(await runtime.queue.submit("owner", { ...click, draft })).toEqual({ error: "invalid" });
	now += inventoryFreshMs;
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" } },
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
});

const item = { url: "https://cdn.example.net/hailuo.mp4?sig=private" };
test.each([
	{ data: [item] },
	{ type: "video", data: [item, null] },
	{ type: "video", data: [{ fallback_url: item.url }] },
])("holds invalid raw result %j before transfer", async (result) => {
	status = () => finish([], undefined, { result });
	const api = await claim();
	await refresh(api);
	expect(await api.jobs.list()).toMatchObject([{ library: "unsupported", billing }]);
	expect(transfers).toBe(0);
});
test.each([
	["11.001 seconds", () => new Response(retimeClip(h264Aac(), 11001, 2000))],
	["an oversized frame", () => new Response(declareAvcSize(h264Aac(), 1922, 1080))],
	[
		"an oversized transfer",
		() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
	],
] as const)("D6 refuses %s without losing billing", async (_, clip) => {
	download = clip;
	const api = await claim();
	await refresh(api);
	expect(transfers).toBe(1);
	expect(await api.jobs.list()).toMatchObject([
		{ library: "unsupported", billing, retryable: false },
	]);
	expect(await createGallery(db).list()).toEqual([]);
});
