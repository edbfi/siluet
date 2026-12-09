// Rule 3: HappyHorse 1.1's seven D2 fixtures on its `aspect_ratio` wire with the fixed text action,
// uncorrelated recovery (decision 2), a `video` acknowledgement with a matching `task_id`, and
// open-absent D4. The acknowledgement and status reads are happyhorse-1.1's redacted paid-check
// responses; only the result link is replaced by a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import {
	checkedContainerDisclosure,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "../../../shared/video-studio/derived-video-review";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import happyhorseCheck from "../../providers/toapis/happyhorse-1.1.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const credential = "fixture-happyhorse-key";
const endpoint = "https://toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/happyhorse.mp4?sig=happyhorse-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const happyhorse = "happyhorse-1.1";
const prompt = "A paper boat drifts across a still pond at dawn.";

// The recorded responses: the acknowledgement, then queued, in-progress and completed reads.
const recorded = happyhorseCheck;
const taskId = recorded.acknowledgement.body.id;
const recordedRead = (index: number) => {
	const { body, usage, billing } = recorded.reads[index] as (typeof recorded.reads)[number] & {
		usage?: unknown;
	};
	return { ...body, ...(usage !== undefined && { usage }), billing };
};
const completedIndex = recorded.reads.length - 1;
const inProgressIndex = recorded.reads.findIndex(({ body }) => body.status === "in_progress");

const key = (model: string) => ({
	provider: "toapis",
	model,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
});
const textRequest = (model: string, options: Record<string, unknown>) => ({
	operationKey: key(model),
	draft: { model, operation: "text-to-video", prompt: `  ${prompt}  `, options },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
// The composer's starting values (G16): 1080P at 16:9, the page's 5 s and no watermark.
const start = { duration: 5, resolution: "1080P", aspect_ratio: "16:9", watermark: false } as const;
const happyhorseRequest = textRequest(happyhorse, start);
type Request = ReturnType<typeof textRequest>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let readKeys: string[];
let requests: string[];
let transfers: number;
let model: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const acknowledgement = (edit: Record<string, unknown> = {}) =>
	Response.json({ ...recorded.acknowledgement.body, model, ...edit });
const read = (index: number, edit: Record<string, unknown> = {}) =>
	Response.json({ ...recordedRead(index), model, ...edit });
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
/** The recorded completion, its link a fixture CDN link and its expiry around `now`. */
const finished = ({
	expired = false,
	data = [{ url: resultUrl, format: "mp4" }],
}: {
	expired?: boolean;
	data?: unknown[];
} = {}) =>
	read(completedIndex, {
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		result: { type: "video", data },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-09T12:00:00Z");
	posts = [];
	rawPosts = [];
	reads = [];
	readKeys = [];
	requests = [];
	transfers = 0;
	model = happyhorse;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([happyhorse])})`),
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
			requests.push(`${init.method} ${url}`);
			const authorization = new Headers(init.headers).get("authorization") ?? "";
			if (init.method === "POST") {
				expect(authorization).toBe(`Bearer ${credential}`);
				expect(url).toBe(endpoint);
				rawPosts.push(String(init.body));
				posts.push(JSON.parse(String(init.body)));
				return submit();
			}
			readKeys.push(authorization);
			reads.push(url.split("/").at(-1) ?? "");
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
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				expect(url.pathname + url.search).toBe(resultPath);
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds: async () => price },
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

async function review(api: Awaited<ReturnType<typeof open>>, draft: Request) {
	model = draft.operationKey.model;
	const input = parseDerivedVideoRequest(draft, "review");
	if (!input) throw new Error("Missing draft.");
	const reviewed = await api.queue.review("owner", input);
	if (!("token" in reviewed)) throw new Error(`Missing Review: ${JSON.stringify(reviewed)}`);
	const click = parseDerivedVideoRequest(
		{ ...draft, token: reviewed.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Missing claim.");
	return { reviewed, click };
}

async function queueOnce(draft: Request = happyhorseRequest) {
	runtime = await open();
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
}

async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

async function restart() {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open();
	return runtime;
}

const jobRow = (id: string) =>
	db.use((c) =>
		c.get<{
			business_id: string | null;
			video_poll_deadline: number | null;
			task_id: string | null;
			submission_recorded_at: number | null;
			contract: string;
			video_terms: string;
			save_seconds: number;
		}>(sql`SELECT business_id, video_poll_deadline, task_id, submission_recorded_at, contract,
			video_terms, save_seconds FROM image_job WHERE id=${id}`),
	);

const wording = {
	samePath:
		"happyhorse-1.1 is the verified ToAPIs representative for text-to-video with an action, a video acknowledgement and no request lookup, reading the clip by its task ID. Options from ToAPIs’ API reference read 2026-12-09 (6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093).",
	routing: uncorrelatedDisclosure,
	d4: [d4Disclosure("toapis")],
	output: `${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
	evidence: {
		url: "https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation",
		date: "2026-12-09",
		title: "HappyHorse 1.1 API reference",
	},
};
const sentBody = (options: Record<string, unknown> = start) => ({
	...options,
	action: "text-to-video",
	disable_nsfw: false,
	model: happyhorse,
	prompt,
});

// 1. Acceptance.
test("happyhorse-1.1 sends its text-action body once without a business ID, reads only its task ID and saves the clip", async () => {
	runtime = await open();
	const { reviewed, click } = await review(runtime, happyhorseRequest);
	expect(reviewed.preview as Record<string, unknown>).toEqual(sentBody());
	expect(reviewed.wording).toMatchObject(wording);
	expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 15 seconds.*1 second/);
	expect(reviewed.wording.scalarOptions).toEqual([
		"Seed unset.",
		"Watermark is off. ToAPIs does not document the watermark style.",
	]);
	expect(reviewed).toMatchObject({
		requiresConsent: true,
		acceptUnknown: false,
		requiresAcknowledgement: false,
		blockers: [],
		quote: { status: "unknown" },
	});
	// Unchecked consent sends nothing.
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(requests).toEqual([]);

	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing claim.");
	// The check's body shape at this cell: no business, callback or trace field.
	expect(rawPosts).toEqual([JSON.stringify(sentBody())]);
	const job = await jobRow(claim.jobId);
	expect(job).toMatchObject({ business_id: null, video_poll_deadline: null, task_id: taskId });
	expect(job?.save_seconds).toBe(15);
	expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
		expect.arrayContaining([
			d4Disclosure("toapis"),
			uncorrelatedDisclosure,
			`${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
		]),
	);
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		operationKey: key(happyhorse),
		result: { responseModel: happyhorse },
		formats: { sent: null, expected: "video/mp4" },
		recovery: "uncorrelated",
		submitObjects: ["video"],
		container: "checked",
	});
	expect((await runtime.jobs.list())[0]).toMatchObject({
		state: "waiting",
		taskId,
		canLookup: false,
	});
	// The recorded reads, in order: queued, in progress, then the settled completion.
	for (const response of [() => read(0), () => read(inProgressIndex), () => finished()]) {
		status = response;
		now += 10_000;
		await runtime.jobs.refresh(claim.jobId);
	}
	await settle(runtime);
	expect((await runtime.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "saved",
		billing: { status: "settled", credits: "38.5712", usd: "0.192856" },
	});
	expect(await createGallery(db).list()).toHaveLength(1);
	expect(reads).toEqual([taskId, taskId, taskId]);
	expect(readKeys).toEqual(Array(3).fill(`Bearer ${credential}`));
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
});

test("the first status span runs 600 s from the durable acknowledgement", async () => {
	const { id } = await queueOnce();
	const job = await jobRow(id);
	const { jobPollDeadline } = await import("../../db/image-job-store");
	expect(
		jobPollDeadline({
			business_id: job?.business_id ?? null,
			video_terms: job?.video_terms ?? null,
			video_poll_deadline: job?.video_poll_deadline ?? null,
			poll_deadline: null,
			submission_recorded_at: job?.submission_recorded_at ?? null,
			task_id: job?.task_id ?? null,
		}),
	).toBe(now + 600_000);
});

// 2. Confirmed rejection: the open-absent `disable_nsfw` refused after one POST.
test("a disable_nsfw rejection is confirmed after one POST and replays without a second", async () => {
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "disable_nsfw",
					message: "Unknown parameter",
				},
			},
			{ status: 400 },
		);
	const { jobs, queue, id, click } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(posts).toEqual([
		expect.objectContaining({ action: "text-to-video", disable_nsfw: false }),
	]);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

// 3. Uncertain submission, with decision 2's lost acknowledgement.
test("a lost acknowledgement stays uncertain with zero reads across restart and replay, never resubmitted", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id, click } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
	now += 10_000;
	await jobs.lookup(id);
	await jobs.refresh(id);
	const reopened = await restart();
	now += 60_000;
	await reopened.jobs.refresh(id);
	await reopened.jobs.lookup(id);
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
	expect((await reopened.jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
	expect(await jobRow(id)).toMatchObject({ business_id: null, task_id: null });
	expect(reads).toEqual([]);
	expect(posts).toHaveLength(1);
});

test.each([
	// The page documents only `video` on submit (222).
	["object generation.task", { object: "generation.task" }],
	["no object", { object: undefined }],
	["another model", { model: "happyhorse-1.0" }],
	["no task ID", { id: undefined, task_id: undefined }],
	["a different task_id", { task_id: "tsk_vid_other" }],
])(
	"an acknowledgement with %s is uncertain: zero reads and zero resubmissions",
	async (_, edit) => {
		submit = () => acknowledgement(edit);
		const { jobs, id, click, queue } = await queueOnce();
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		now += 10_000;
		await jobs.refresh(id);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
	},
);

test("reads stay under the submitting credential revision: a rotated key reads nothing", async () => {
	const api = await queueOnce();
	expect(await providerStore(db).save("toapis", "fixture-rotated-key", now, false, 1)).toBe(true);
	now += 10_000;
	status = () => finished();
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(reads).toEqual([]);
	expect(readKeys).toEqual([]);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
});

// 4. Throttling.
test("async-submit throttling records a provider cooldown", async () => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ throttled: true });
	const gate = await db.use((c) =>
		c.get<{ submit_after: number }>(
			sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
		),
	);
	expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
});

// 5. Expiry.
test("an expired result makes no download request", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ expired: true });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
test("a failed CDN transfer retries on the same task and saves once the clip is reachable", async () => {
	media = () => new Response(null, { status: 404 });
	const api = await queueOnce();
	status = () => finished();
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		api.autoSave.start();
		await settle(api);
	}
	expect(transfers).toBe(3);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
	media = clip;
	expect(await api.autoSave.retry(api.id)).toBe(true);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
	expect(transfers).toBe(4);
	expect(reads).toEqual([taskId, taskId]);
	expect(posts).toHaveLength(1);
});

// 7. Replay across restart.
test("a claimed request replays after restart without its credential or row", async () => {
	const { id, click, jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	await providerStore(db).remove("toapis");
	const reopened = await restart();
	const store = providerStore(db);
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		reopened.jobs.dispatchVideo,
		{ rows: { row: () => undefined, schemas: () => undefined }, now: () => now },
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toEqual([expect.not.objectContaining({ client_business_id: expect.anything() })]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test("a status read with object video pauses the job as unknown-status: video is only a submit object", async () => {
	const api = await queueOnce();
	status = () => read(0, { object: "video" });
	now += 10_000;
	await api.jobs.refresh(api.id);
	const paused = await db.use((c) =>
		c.get<{ pause_reason: string }>(sql`SELECT pause_reason FROM image_job WHERE id=${api.id}`),
	);
	expect(paused?.pause_reason).toBe("unknown-status");
	expect(transfers).toBe(0);
});

test("the composer starts on 1080P 16:9, 5 s and no watermark", () => {
	const row = videoQueueRowFor(key(happyhorse) as never);
	if (!row) throw new Error(`Missing ${happyhorse}.`);
	expect(createDerivedVideoDraft(row).options).toEqual(start);
});

test.each([
	["1080P at 21:9", { aspect_ratio: "21:9" }],
	["1080P at 9:21", { aspect_ratio: "9:21" }],
	["16 seconds", { duration: 16 }],
	["2 seconds", { duration: 2 }],
	["an undocumented ratio", { aspect_ratio: "3:2" }],
	["an undocumented tier", { resolution: "480P" }],
	["another action", { action: "image-to-video" }],
	["a first frame", { image_urls: ["https://example.com/first.jpg"] }],
	["reference images", { reference_images: ["https://example.com/a.jpg"] }],
	["a forged D4 value", { disable_nsfw: true }],
	["seed 0", { seed: 0 }],
	["a seed past 2^31-1", { seed: 2_147_483_648 }],
	["a metadata seed", { metadata: { seed: 0 } }],
	["the seconds alias", { duration: undefined, seconds: 5 }],
])("refuses %s with zero POSTs", async (_, edit) => {
	runtime = await open();
	const options: Record<string, unknown> = { ...start, ...edit };
	for (const [wire, value] of Object.entries(edit)) if (value === undefined) delete options[wire];
	const input = parseDerivedVideoRequest(textRequest(happyhorse, options), "review");
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("21:9 and 9:21 queue at 720P, with a seed and a watermark", async () => {
	for (const aspect_ratio of ["21:9", "9:21"]) {
		posts = [];
		rawPosts = [];
		// In field order: the body sends the seed before the watermark.
		const options = { duration: 5, resolution: "720P", aspect_ratio, seed: 42, watermark: true };
		await queueOnce(textRequest(happyhorse, options));
		expect(rawPosts).toEqual([JSON.stringify(sentBody(options))]);
		await runtime?.close();
		runtime = undefined;
	}
});

test.each(["A horse <|gallops", "A horse gallops|>"])(
	"a prompt with a refused sequence (%s) sends nothing",
	async (text) => {
		runtime = await open();
		const input = parseDerivedVideoRequest(
			{ ...happyhorseRequest, draft: { ...happyhorseRequest.draft, prompt: text } },
			"review",
		);
		expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
		expect(requests).toEqual([]);
	},
);

test("a two-clip result is held: nothing downloads or saves, and its billing is kept", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () =>
		finished({
			data: [
				{ url: resultUrl, format: "mp4" },
				{ url: `${resultUrl}&second`, format: "mp4" },
			],
		});
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "38.5712", usd: "0.192856" },
	});
	expect(transfers).toBe(0);
	expect(await createGallery(db).list()).toHaveLength(0);
});

test.each([
	["mov", "mov"],
	["a blank format", ""],
])("a %s result is held before download, with its billing kept", async (_, format) => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [{ url: resultUrl, format }] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "38.5712", usd: "0.192856" },
	});
	expect(transfers).toBe(0);
});

test("a stale container or count note leaves the row Review-only", async () => {
	const edited = (change: Record<string, unknown>) => ({
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			return row ? ({ ...row, ...change } as typeof row) : row;
		},
	});
	const row = derivedVideoRows.row(key(happyhorse) as never);
	if (!row?.containerNote || !row.countNote) throw new Error("Missing HappyHorse's notes.");
	for (const change of [
		{ containerNote: { ...row.containerNote, record: "0".repeat(64) } },
		{ containerNote: null },
		{ countNote: { ...row.countNote, statusGuide: "f".repeat(64) } },
	]) {
		runtime = await open(edited(change));
		const { reviewed, click } = await review(runtime, happyhorseRequest);
		expect(reviewed.blockers).toContain(
			"containerNote" in change ? containerNoteBlocker : countNoteBlocker,
		);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await runtime.close();
		runtime = undefined;
	}
	expect(requests).toEqual([]);
});
