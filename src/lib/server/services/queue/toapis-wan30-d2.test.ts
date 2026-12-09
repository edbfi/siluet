// G11a Wan 3.0 amendment: the `ratio` wire's seven D2 fixtures and decision 2's uncorrelated
// recovery on the representative `wan3.0-video`, then Prime's descriptor fixtures. The
// acknowledgement and status reads are wan3.0-video's redacted paid-check responses; only the
// result link is replaced by a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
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
import standardCheck from "../../providers/toapis/wan3.0-video.check.json";
import primeCheck from "../../providers/toapis/wan3.0-video-prime.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const credential = "fixture-wan-key";
const endpoint = "https://toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/wan.mp4?sig=wan-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const wan = "wan3.0-video";
const prime = "wan3.0-video-prime";
const prompt = "A paper boat drifts across a still pond at dawn.";

// The recorded responses: the acknowledgement, then queued, in-progress and completed reads.
const recorded = standardCheck;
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
// The composer's starting values (G16): 1080p at 4:3, 5 s, audio on, watermark off, rewriting on.
const start = {
	duration: 5,
	resolution: "1080p",
	ratio: "4:3",
	audio: true,
	watermark: false,
	prompt_extend: true,
} as const;
const wanRequest = textRequest(wan, start);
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
	model = wan;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([wan, prime])})`),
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

async function queueOnce(draft: Request = wanRequest) {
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

const wording = (model: string) => ({
	samePath:
		model === wan
			? "wan3.0-video is the verified ToAPIs representative for text-to-video with a ratio, prompt rewriting and no request lookup, reading the clip by its task ID. Options from ToAPIs’ API reference read 2026-12-09 (1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89)."
			: "Same request path as verified wan3.0-video on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89). Siluet tested this model only with one paid check of its file format.",
	routing: uncorrelatedDisclosure,
	d4: [seedreamEligibilityNote],
	output: `${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
	evidence: {
		url: "https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation",
		date: "2026-12-09",
		title: "Wan 3.0 API reference",
	},
});

// 1. Acceptance.
test("wan3.0-video sends the recorded ratio-wire body once without a business ID, reads only its task ID and saves the clip", async () => {
	runtime = await open();
	const { reviewed, click } = await review(runtime, wanRequest);
	const body = { ...start, disable_nsfw: false, model: wan, prompt };
	expect(reviewed.preview as Record<string, unknown>).toEqual(body);
	expect(reviewed.wording).toMatchObject(wording(wan));
	expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 30 seconds.*1 second/);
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
	// The paid check's body at this cell: no business, callback or trace field, no alias.
	expect(rawPosts).toEqual([JSON.stringify(body)]);
	const job = await jobRow(claim.jobId);
	expect(job).toMatchObject({ business_id: null, video_poll_deadline: null, task_id: taskId });
	expect(job?.save_seconds).toBe(30);
	expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
		expect.arrayContaining([
			seedreamEligibilityNote,
			uncorrelatedDisclosure,
			`${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
		]),
	);
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		operationKey: key(wan),
		result: { responseModel: wan },
		formats: { sent: null, expected: "video/mp4" },
		recovery: "uncorrelated",
		submitObjects: ["video", "generation.task"],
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
		billing: { status: "settled", credits: "13.16", usd: "0.0658" },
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

// 2. Confirmed rejection.
test("a validation rejection is confirmed after one POST and replays without a second", async () => {
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "ratio",
					message: "Unsupported ratio",
				},
			},
			{ status: 400 },
		);
	const { jobs, queue, id, click } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(posts).toEqual([expect.objectContaining({ ratio: "4:3", disable_nsfw: false })]);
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
	// No lookup exists: Check submission reads nothing.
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
	["another object", { object: "task" }],
	["no object", { object: undefined }],
	["another model", { model: prime }],
	["no task ID", { id: undefined }],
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

test("an acknowledgement with generation.task is accepted too", async () => {
	submit = () => acknowledgement({ object: "generation.task" });
	const { jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(posts).toHaveLength(1);
});

test("a status read with object video pauses the job as unknown-status: video is only a submit object", async () => {
	const api = await queueOnce();
	status = () => read(0, { object: "video" });
	now += 10_000;
	await api.jobs.refresh(api.id);
	expect(await jobRow(api.id)).toMatchObject({ task_id: taskId });
	const paused = await db.use((c) =>
		c.get<{ pause_reason: string }>(sql`SELECT pause_reason FROM image_job WHERE id=${api.id}`),
	);
	expect(paused?.pause_reason).toBe("unknown-status");
	expect(reads).toEqual([taskId]);
	expect(transfers).toBe(0);
});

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
	// Retry reads the same task again for a fresh link; nothing is resubmitted.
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

test("the composer starts on 1080p 4:3, 5 s, audio on, watermark off and rewriting on", () => {
	for (const target of [wan, prime]) {
		const row = videoQueueRowFor(key(target) as never);
		if (!row) throw new Error(`Missing ${target}.`);
		expect(createDerivedVideoDraft(row).options).toEqual(start);
	}
});

test.each([
	["adaptive", { ratio: "adaptive" }],
	["smart duration", { duration: -1 }],
	["1080p at 21:9", { ratio: "21:9" }],
	["1080p at 16:9", { ratio: "16:9" }],
	["1080p at 9:16", { ratio: "9:16" }],
	["31 seconds", { duration: 31 }],
	["1 second", { duration: 1 }],
	["the seconds alias", { duration: undefined, seconds: 5 }],
	["the aspect_ratio alias", { ratio: undefined, aspect_ratio: "4:3" }],
	["the generate_audio alias", { audio: undefined, generate_audio: true }],
	["a negative prompt", { "metadata.negative_prompt": "blur" }],
	["metadata", { metadata: { negative_prompt: "blur" } }],
	["a pixel size", { size: "1920*1080" }],
	["a forged D4 value", { disable_nsfw: true }],
	["a fractional seed", { seed: 1.5 }],
	["an unsafe seed", { seed: 2 ** 53 }],
	["a null watermark", { watermark: null }],
])("both rows refuse %s with zero POSTs", async (_, edit) => {
	runtime = await open();
	for (const target of [wan, prime]) {
		const options: Record<string, unknown> = { ...start, ...edit };
		for (const [wire, value] of Object.entries(edit)) if (value === undefined) delete options[wire];
		const input = parseDerivedVideoRequest(textRequest(target, options), "review");
		expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	}
	expect(requests).toEqual([]);
});

test("21:9, 16:9 and 9:16 queue below 1080p", async () => {
	for (const [ratio, resolution] of [
		["21:9", "720p"],
		["16:9", "720p"],
		["9:16", "480p"],
	] as const) {
		posts = [];
		const { id } = await queueOnce(textRequest(wan, { ...start, ratio, resolution }));
		expect(posts).toEqual([expect.objectContaining({ ratio, resolution })]);
		expect(await jobRow(id)).toMatchObject({ task_id: taskId });
		await runtime?.close();
		runtime = undefined;
	}
});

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
		retryable: false,
		billing: { status: "settled", credits: "13.16", usd: "0.0658" },
	});
	expect(transfers).toBe(0);
	expect(await createGallery(db).list()).toHaveLength(0);
	expect(posts).toHaveLength(1);
});

test.each([
	["mov", "mov"],
	["a blank format", ""],
	["a numeric format", 4],
])("a %s result is held before download, with its billing kept", async (_, format) => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [{ url: resultUrl, format }] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "13.16", usd: "0.0658" },
	});
	expect(await api.jobs.readForSave(api.id)).toEqual({
		kind: "paused",
		note: "unsupported-video-result",
	});
	expect(transfers).toBe(0);
	expect(await createGallery(db).list()).toHaveLength(0);
});

test.each([
	["without format", { url: resultUrl }],
	["with a null format", { url: resultUrl, format: null }],
	["with an upper-case MP4", { url: resultUrl, format: "MP4" }],
])("a result %s downloads, and D6 decides", async (_, item) => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [item] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
	expect(transfers).toBe(1);
});

test("an mp4-labelled file D6 refuses saves nothing, and its billing is kept", async () => {
	media = () =>
		new Response(new TextEncoder().encode("not an mp4 file".repeat(64)), {
			headers: { "content-type": "video/mp4" },
		});
	const api = await queueOnce();
	now += 10_000;
	status = () => finished();
	await api.jobs.refresh(api.id);
	await settle(api);
	const [job] = await api.jobs.list();
	expect(job).toMatchObject({
		state: "completed",
		billing: { status: "settled", credits: "13.16", usd: "0.0658" },
	});
	expect(job.library).not.toBe("saved");
	expect(await createGallery(db).list()).toHaveLength(0);
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
});

test("Prime sends its exact body and binds its response model, disclosures and path", async () => {
	submit = () => Response.json({ ...primeCheck.acknowledgement.body, id: taskId, model: prime });
	const draft = textRequest(prime, { ...start, duration: 30, ratio: "3:4", seed: -7 });
	const { id, reviewed, jobs } = await queueOnce(draft);
	expect(reviewed.wording).toMatchObject(wording(prime));
	expect(reviewed.wording.scalarOptions).toEqual([
		"Seed -7 selected. ToAPIs gives no repeatability guarantee.",
		"Watermark is off. ToAPIs does not document the watermark style.",
	]);
	expect(rawPosts).toEqual([
		JSON.stringify({ ...draft.draft.options, disable_nsfw: false, model: prime, prompt }),
	]);
	expect(JSON.parse((await jobRow(id))?.contract ?? "{}")).toMatchObject({
		operationKey: key(prime),
		result: { responseModel: prime },
		recovery: "uncorrelated",
		submitObjects: ["video", "generation.task"],
		container: "checked",
	});
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	// Its reads accept only Prime's own model.
	status = () => read(0, { model: wan });
	now += 10_000;
	await jobs.refresh(id);
	expect(
		(
			await db.use((c) =>
				c.get<{ pause_reason: string }>(sql`SELECT pause_reason FROM image_job WHERE id=${id}`),
			)
		)?.pause_reason,
	).toBe("unknown-status");
});

test("Prime accepts only its own model in the acknowledgement", async () => {
	submit = () => acknowledgement({ model: wan });
	const { jobs } = await queueOnce(textRequest(prime, start));
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
	expect(posts).toHaveLength(1);
});

test("a stale container note, or one dropped at a re-pin, leaves the row Review-only", async () => {
	const edited = (containerNote: unknown) => ({
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			return row?.containerNote ? ({ ...row, containerNote } as typeof row) : row;
		},
	});
	const note = derivedVideoRows.row(key(wan) as never)?.containerNote;
	if (!note) throw new Error("Missing Wan's container note.");
	for (const stale of [
		{ ...note, record: "0".repeat(64) },
		{ ...note, statusGuide: "f".repeat(64) },
		null,
	]) {
		for (const draft of [wanRequest, textRequest(prime, start)]) {
			runtime = await open(edited(stale));
			const { reviewed, click } = await review(runtime, draft);
			expect(reviewed.blockers).toContain(containerNoteBlocker);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			await runtime.close();
			runtime = undefined;
		}
	}
	expect(requests).toEqual([]);
});
