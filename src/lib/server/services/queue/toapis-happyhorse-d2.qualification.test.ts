// Rule 3: HappyHorse 1.1's seven D2 fixtures on its `aspect_ratio` wire with text and image-reference actions,
// uncorrelated recovery (decision 2), a `video` acknowledgement with a matching `task_id`, and
// open-absent D4. The acknowledgement and status reads are happyhorse-1.1's redacted paid-check
// responses; only the result link is replaced by a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import { errorGuide } from "../../providers/toapis/error-guide";
import happyhorseCheck from "../../providers/toapis/happyhorse-1.1.check.json";
import videoInventory from "../../providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../providers/toapis/video-status-guide";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { loadRunAgain } from "../prompts/run-again";
import { createPromptStore } from "../prompts/store";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import {
	checkedContainerDisclosure,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";

const credential = "fixture-happyhorse-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/happyhorse.mp4?sig=happyhorse-result-fixture";
const fallbackPath = "/backup.mp4";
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
// Only the text wire was checked live. Exercise the reference action with synthetic
// links and the same response shapes, including recovery without a business ID.
const links = [
	"https://rain.example.org/a?sig=private-one#crop",
	"https://trees.example.org/b?sig=private-two",
];
const references = [links[0], links[1], links[0]];
const referenceRequest = {
	...happyhorseRequest,
	operationKey: { ...key(happyhorse), operation: "image-reference-to-video" },
	draft: { ...happyhorseRequest.draft, operation: "image-reference-to-video", references },
};
type Request = ReturnType<typeof textRequest> | typeof referenceRequest;
function bothActions(name: string, run: (draft: Request) => Promise<void>) {
	for (const request of [happyhorseRequest, referenceRequest])
		test(`${request.operationKey.operation} · ${name}`, () => run(request));
}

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
let media: (path: string) => Response;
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
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([happyhorse])})`),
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
			expect(url).toBe(`${endpoint}/${taskId}`);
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
				expect([resultPath, fallbackPath]).toContain(url.pathname + url.search);
				return media(url.pathname + url.search);
			},
		},
	});
	const prompts = createPromptStore(db, { now: () => now });
	const queueFor = (
		rows = derivedVideoRows,
		wording?: DerivedVideoOptions["wording"],
		feeds: DerivedVideoOptions["feeds"] = async () => price,
	) =>
		createDerivedVideoQueue(db, createVideoAccess(db, store), jobs.dispatchVideo, {
			rows,
			wording,
			now: () => now,
			feeds,
			prompts: promptClaims(createClaimAdmission(), prompts),
		});
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		prompts,
		queueFor,
		queue: await queueFor(rows),
		autoSave,
		async close() {
			await prompts.close();
			await jobs.close();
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
		"happyhorse-1.1 is the verified ToAPIs representative for text-to-video with an action, a video acknowledgement and no request lookup, reading the clip by its task ID. Options from ToAPIs’ API reference read 2026-12-09 (6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093). Siluet ran its check on toapis.com. New requests go to api.toapis.com.",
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

bothActions(
	"the first status span runs 600 s from the durable acknowledgement",
	async (request) => {
		const { id } = await queueOnce(request);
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
	},
);

// 2. Confirmed rejection: the open-absent `disable_nsfw` refused after one POST.
bothActions(
	"a disable_nsfw rejection is confirmed after one POST and replays without a second",
	async (request) => {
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
		const { jobs, queue, id, click } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
		expect(posts).toEqual([
			expect.objectContaining({
				action: request === referenceRequest ? "reference-to-video" : "text-to-video",
				disable_nsfw: false,
			}),
		]);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

// 3. Uncertain submission, with decision 2's lost acknowledgement.
bothActions(
	"a lost acknowledgement stays uncertain with zero reads across restart and replay, never resubmitted",
	async (request) => {
		submit = () => new Response(null, { status: 502 });
		const { jobs, id, click } = await queueOnce(request);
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
	},
);

for (const [reason, edit] of [
	// The page documents only `video` on submit (222).
	["object generation.task", { object: "generation.task" }],
	["no object", { object: undefined }],
	["another model", { model: "happyhorse-1.0" }],
	["no task ID", { id: undefined, task_id: undefined }],
	["a different task_id", { task_id: "tsk_vid_other" }],
] as const)
	bothActions(
		`an acknowledgement with ${reason} is uncertain with no reads or resubmissions`,
		async (request) => {
			submit = () => acknowledgement(edit);
			const { jobs, id, click, queue } = await queueOnce(request);
			expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
			now += 10_000;
			await jobs.refresh(id);
			expect(await queue.submit("owner", click)).toEqual({ jobId: id });
			expect(reads).toEqual([]);
			expect(posts).toHaveLength(1);
		},
	);

bothActions(
	"reads stay under the submitting credential revision: a rotated key reads nothing",
	async (request) => {
		const api = await queueOnce(request);
		expect(await providerStore(db).save("toapis", "fixture-rotated-key", now, false, 1)).toBe(true);
		now += 10_000;
		status = () => finished();
		await api.jobs.refresh(api.id);
		await settle(api);
		expect(reads).toEqual([]);
		expect(readKeys).toEqual([]);
		expect(transfers).toBe(0);
		expect(posts).toHaveLength(1);
	},
);

// 4. Throttling.
bothActions("async-submit throttling records a provider cooldown", async (request) => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await queueOnce(request);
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
bothActions("an expired result makes no download request", async (request) => {
	const api = await queueOnce(request);
	now += 10_000;
	status = () => finished({ expired: true });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
bothActions(
	"a failed CDN transfer retries on the same task and saves once the clip is reachable",
	async (request) => {
		media = () => new Response(null, { status: 404 });
		const api = await queueOnce(request);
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
	},
);

// 7. Replay across restart.
bothActions(
	"a claimed request replays after restart without its credential or row",
	async (request) => {
		const { id, click, jobs } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		await providerStore(db).remove("toapis");
		const reopened = await restart();
		const queue = await reopened.queueFor({ row: () => undefined, schemas: () => undefined });
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toEqual([expect.not.objectContaining({ client_business_id: expect.anything() })]);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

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

bothActions(
	"a two-clip result is held: nothing downloads or saves, and its billing is kept",
	async (request) => {
		const api = await queueOnce(request);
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
	},
);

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

const secret = /rain\.example|trees\.example|private-one|private-two|#crop|private-echo/;
test("HappyHorse image links bind order, consent, disclosures and settings and remain transient through restart", async () => {
	using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
	runtime = await open();
	const { reviewed, click } = await review(runtime, referenceRequest);
	expect(reviewed.blockers).toEqual([]);
	expect(reviewed.requiresConsent).toBeTrue();
	expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "unsupported-model" });
	const labels = references.map((_, i) => `Reference image ${i + 1}`);
	expect(reviewed.references).toEqual(
		labels.map((label, i) => `${label} · ${new URL(references[i]).hostname}`),
	);
	const body = { ...sentBody(), action: "reference-to-video", reference_images: references };
	expect(reviewed.preview).toEqual({
		...body,
		reference_images: labels.map((label) => `[${label} URL hidden]`),
	});
	expect(reviewed.wording).toMatchObject({
		routing: uncorrelatedDisclosure,
		d4: wording.d4,
		evidence: { ...wording.evidence, date: "2026-12-14" },
	});
	expect(reviewed.wording.samePath).toMatch(/offline.*6d7f96c2.*toapis\.com.*api\.toapis\.com/i);
	expect(reviewed.wording.output).toContain(unstatedCountDisclosure);
	expect(reviewed.wording.output).toContain(checkedContainerDisclosure);
	expect(reviewed.wording.framing).toContain("1080P · 16:9 · 3 reference images.");
	expect(reviewed.wording.framing).not.toMatch(/×|unconfirmed|unknown|unspecified/);
	expect(reviewed.wording.scalarOptions).toEqual([
		"Seed unset.",
		"Watermark is off. ToAPIs does not document the watermark style.",
	]);
	expect(reviewed.wording.acceptance).toBe("I accept the unknown total charge.");
	expect(reviewed.acceptUnknown).toBeFalse();
	expect(reviewed.requiresAcknowledgement).toBeFalse();
	expect(reviewed.wording.terms).toBeUndefined();
	expect(reviewed.wording.references?.join(" ")).toMatch(/order.*repeat.*never opens/i);
	for (const change of [
		{ acceptUnknown: false },
		{ draft: { ...click.draft, references: [links[1], links[0], links[0]] } },
		{ draft: { ...click.draft, references: [`${links[0]}changed`, ...references.slice(1)] } },
		{ draft: { ...click.draft, options: { ...start, watermark: true } } },
		{ draft: { ...click.draft, options: { ...start, aspect_ratio: "4:5" } } },
		{ draft: { ...click.draft, options: { ...start, resolution: "720P" } } },
		{ draft: { ...click.draft, references: links } },
	])
		expect(await runtime.queue.submit("owner", { ...click, ...change })).toEqual({
			error: "invalid",
		});
	expect(requests).toEqual([]);
	expect(transfers).toBe(0);
	expect(await imageJobStore(db).list()).toEqual([]);
	const result = await runtime.queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	expect(posts).toEqual([body]);
	const stored = await jobRow(result.jobId);
	expect(JSON.parse(stored?.contract ?? "{}")).toMatchObject({
		operationKey: referenceRequest.operationKey,
		references: 3,
		container: "checked",
		recovery: "uncorrelated",
		submitObjects: ["video"],
	});
	expect(stored?.save_seconds).toBe(15);
	expect(JSON.parse(stored?.video_terms ?? "[]")).toContain(reviewed.wording.framing);
	expect(JSON.stringify(stored)).not.toMatch(secret);
	const app = await restart();
	now += 10_000;
	const attempts: string[] = [];
	media = (path) => {
		attempts.push(path);
		return path === fallbackPath
			? new Response(retimeClip(h264Aac(), 16, 2))
			: new Response(null, { status: 404 });
	};
	status = () =>
		finished({
			data: [{ url: resultUrl, fallback_url: `https://${cdnHost}${fallbackPath}`, format: "MP4" }],
		});
	await app.jobs.refresh(result.jobId);
	await settle(app);
	expect(attempts).toEqual([resultPath, fallbackPath]);
	expect((await app.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "saved",
		references: labels,
		billing: { status: "settled", credits: "38.5712" },
	});
	expect(JSON.stringify(await app.jobs.list())).not.toMatch(secret);
	expect(direct).not.toHaveBeenCalled();
	expect(posts).toHaveLength(1);
});

test.each([
	[400, {}, "rejected"],
	[400, { task_id: taskId }, "unknown"],
	[400, { success: true }, "unknown"],
	[403, {}, "unknown"],
] as const)("HappyHorse reference refusal %d %j yields %s", async (status, extra, state) => {
	using errors = spyOn(console, "error");
	using warnings = spyOn(console, "warn");
	using logs = spyOn(console, "log");
	await db.use((tx) => writePromptStorageIn(tx, true));
	submit = () =>
		Response.json(
			{
				...extra,
				error: {
					code: "invalid_private_assets",
					param: "reference_images",
					message: `private-echo ${links[0]}`,
				},
			},
			{ status },
		);
	const app = await queueOnce(referenceRequest);
	const { jobs, id, click, queue } = app;
	const job = (await jobs.list())[0];
	expect(job.state).toBe(state);
	if (state === "rejected") expect(job.message).toMatch(/reference image/);
	const again = await loadRunAgain(app, "video", new URLSearchParams({ from: id }));
	if (state === "rejected")
		expect(again).toMatchObject({
			prompt,
			draft: { operation: referenceRequest.operationKey.operation },
		});
	const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
	expect(JSON.stringify([job, await imageJobStore(db).get(id), again, messages])).not.toMatch(
		secret,
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
});

test.each(
	[
		[],
		[{ url: resultUrl, format: "mov" }],
		[{ url: resultUrl, format: " mp4" }],
		[{ url: resultUrl, format: 1 }],
		[{ url: resultUrl }, { url: resultUrl }],
		[{ url: resultUrl }, null],
	].map((data) => [data] as const),
)("HappyHorse reference result %j is held before media transfer", async (data) => {
	const api = await queueOnce(referenceRequest);
	status = () => finished({ data });
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		library: "unsupported",
		billing: { status: "settled" },
	});
	expect(transfers).toBe(0);
});

test("HappyHorse reference Review names the changed source and prevents new claims, preserving replay", async () => {
	const generation = videoInventory.text.find((item) => item.model === happyhorse);
	if (!generation?.sha256) throw new Error("Missing generation page");
	const pins: [{ sha256: string }, string][] = [
		[sources.pages.catalog, "catalog"],
		[generation, "generation guide"],
		[videoStatusGuide, "status guide"],
		[errorGuide, "error guide"],
		[happyhorseCheck.page, "MP4 check record"],
	];
	const app = await queueOnce(referenceRequest);
	const { click } = await review(app, referenceRequest);
	for (const [pin, source] of pins) {
		const previous = pin.sha256;
		try {
			pin.sha256 = "a".repeat(64);
			const held = await review(app, referenceRequest);
			expect(held.reviewed.blockers).toEqual([
				expect.stringMatching(new RegExp(`HappyHorse.*${source}`)),
			]);
			for (const unused of [click, held.click]) {
				expect(await app.queue.submit("owner", unused)).toMatchObject({ error: "stale" });
			}
			expect(await app.queue.submit("owner", app.click)).toEqual({ jobId: app.id });
		} finally {
			pin.sha256 = previous;
		}
	}
	expect(await imageJobStore(db).list()).toHaveLength(1);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test("HappyHorse reference Review names mismatched one-output and container evidence", async () => {
	runtime = await open();
	const { click } = await review(runtime, referenceRequest);
	const row = derivedVideoRows.row(click.key);
	if (!row?.countNote || !row.containerNote) throw new Error("Missing HappyHorse evidence");
	const stale = "0".repeat(64);
	for (const [change, blocker] of [
		[{ contract: stale }, /HappyHorse.*operation contract/],
		[{ countNote: undefined }, /HappyHorse.*count note/],
		[
			{ countNote: { ...row.countNote, key: { ...row.key, operation: "text-to-video" } } },
			/HappyHorse.*count note/,
		],
		[{ recoveryNote: undefined }, /HappyHorse.*recovery note/],
		[
			{ recoveryNote: { ...row.countNote, key: { ...row.key, operation: "text-to-video" } } },
			/HappyHorse.*recovery note/,
		],
		[{ countNote: { ...row.countNote, page: stale } }, /HappyHorse.*count note/],
		[{ containerNote: null }, /HappyHorse.*container note/],
		[{ containerNote: { ...row.containerNote, statusGuide: stale } }, /HappyHorse.*container note/],
		[{ containerNote: { ...row.containerNote, record: stale } }, /HappyHorse.*MP4 check record/],
	] as const) {
		const queue = await runtime.queueFor({
			...derivedVideoRows,
			row: () => ({ ...row, ...change }),
		});
		expect(await queue.review("owner", click)).toMatchObject({
			blockers: [expect.stringMatching(blocker)],
		});
		expect(await queue.submit("owner", click)).toEqual({ error: "stale" });
	}
	expect(requests).toEqual([]);
	expect(await imageJobStore(db).list()).toEqual([]);
});

test("HappyHorse checks evidence again after reading prices at Review and claim", async () => {
	runtime = await open();
	const { click } = await review(runtime, referenceRequest);
	const pin = sources.pages.catalog;
	const previous = pin.sha256;
	const queue = await runtime.queueFor(derivedVideoRows, undefined, async () => {
		pin.sha256 = "a".repeat(64);
		return price;
	});
	try {
		expect(await queue.review("owner", click)).toMatchObject({
			blockers: [expect.stringContaining("catalog")],
		});
		pin.sha256 = previous;
		expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
		expect(transfers).toBe(0);
		expect(await imageJobStore(db).list()).toEqual([]);
	} finally {
		pin.sha256 = previous;
	}
});

for (const stage of ["Review", "claim"] as const) {
	test(`HappyHorse refuses inventory expiring during the ${stage} price read`, async () => {
		runtime = await open();
		const { click } = await review(runtime, referenceRequest);
		const expires = now + inventoryFreshMs;
		now = expires - 1;
		const queue = await runtime.queueFor(derivedVideoRows, undefined, async () => {
			now = expires;
			return price;
		});
		if (stage === "Review") {
			expect(await queue.review("owner", click)).toMatchObject({
				access: { state: "stale" },
				blockers: [expect.stringContaining("24 hours")],
			});
		} else {
			expect(await queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { access: { state: "stale" } },
			});
		}
		expect(requests).toEqual([]);
		expect(await imageJobStore(db).list()).toEqual([]);
	});
}

test("HappyHorse rolls back a job if its listing expires during the final writes", async () => {
	runtime = await open();
	const { click } = await review(runtime, referenceRequest);
	const expires = now + inventoryFreshMs;
	now = expires - 1;
	const connection = await db.use(async (tx) => tx);
	const transaction = connection.transaction.bind(connection);
	using _claim = spyOn(connection, "transaction").mockImplementation((work, options) =>
		transaction(async (tx) => {
			const run = tx.run.bind(tx);
			using _write = spyOn(tx, "run").mockImplementation((statement) => {
				// The first write is the job insert. Expire while the claim awaits it.
				queueMicrotask(() => {
					now = expires;
				});
				return run(statement);
			});
			return await work(tx);
		}, options),
	);
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" } },
	});
	expect(requests).toEqual([]);
	expect(await imageJobStore(db).list()).toEqual([]);
});

test("HappyHorse image references require current signed evidence and listing at claim", async () => {
	runtime = await open();
	const app = runtime;
	const { click } = await review(app, referenceRequest);
	const row = derivedVideoRows.row(click.key);
	if (!row) throw new Error("Missing row");
	let current = true;
	const removed = await app.queueFor({
		...derivedVideoRows,
		row: () => {
			if (!current) return undefined;
			current = false;
			return row;
		},
	});
	expect(await removed.submit("owner", click)).toMatchObject({ error: "stale" });
	const changed = await app.queueFor(derivedVideoRows, (candidate, body) => ({
		...derivedVideoWording(candidate, body),
		references: ["Revised link disclosure."],
	}));
	expect(await changed.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { acceptUnknown: false },
	});
	now += inventoryFreshMs;
	expect(await app.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" } },
	});
	now -= inventoryFreshMs;
	await db.use((tx) => tx.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
	expect(await app.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "absent" } },
	});
	await db.use((tx) =>
		tx.run(
			sql`UPDATE provider_inventory SET models=${JSON.stringify([happyhorse])} WHERE scope='video'`,
		),
	);
	expect(await providerStore(db).save("toapis", "fixture-rotated-key", now, false, 1)).toBeTrue();
	expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(requests).toEqual([]);
	expect(transfers).toBe(0);
});

test("HappyHorse image references reject legacy-origin inventory at Review and at claim", async () => {
	runtime = await open();
	const app = runtime;
	const { click } = await review(app, referenceRequest);
	await db.use((tx) =>
		tx.run(sql`UPDATE provider_inventory SET origin='https://toapis.com' WHERE scope='video'`),
	);
	expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	const { reviewed } = await review(app, referenceRequest);
	expect(reviewed.blockers.length).toBeGreaterThan(0);
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(requests).toEqual([]);
});

test("HappyHorse reference identity conflicts never dispatch twice or download", async () => {
	const api = await queueOnce(referenceRequest);
	for (const conflict of [
		{ model: "happyhorse-1.0" },
		{ object: "video" },
		{ id: "other" },
		{ task_id: "other" },
	]) {
		now += 15_000;
		status = () => read(completedIndex, conflict);
		await api.jobs.refresh(api.id);
		expect((await api.jobs.list())[0].message).toContain("identity");
	}
	expect(reads).toEqual(Array(4).fill(taskId));
	expect(posts).toHaveLength(1);
	expect(transfers).toBe(0);
});

const edit = "moov/trak#0/edts/elst";
const edge = retimeClip(h264Aac(), 16, 2);
test.each([
	["16 seconds", () => new Response(edge), "saved"],
	[
		"one tick past 16 seconds",
		() => new Response(setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1)),
		"unsupported",
	],
	[
		"excess width",
		() => new Response(Bun.file("tests/fixtures/video/h3-max-widescreen.mp4")),
		"unsupported",
	],
	[
		"excess pixels",
		() => new Response(Bun.file("tests/fixtures/video/text-frames/1920x1088-24.mp4")),
		"unsupported",
	],
	["HEVC", () => new Response(Bun.file("tests/fixtures/video/c2-main10-bt709.mp4")), "unsupported"],
	[
		"in-limit landscape clip for a portrait request",
		() => new Response(Bun.file("tests/fixtures/video/text-frames/1920x1080-24.mp4")),
		"saved",
	],
] as const)("HappyHorse reference Save preserves billing for %s", async (_, response, library) => {
	const api = await queueOnce({
		...referenceRequest,
		draft: { ...referenceRequest.draft, options: { ...start, duration: 3, aspect_ratio: "3:4" } },
	});
	expect((await jobRow(api.id))?.save_seconds).toBe(15);
	status = () => finished({ data: [{ url: resultUrl, format: null }] });
	media = response;
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(transfers).toBe(1);
	expect((await api.jobs.list())[0]).toMatchObject({
		library,
		billing: { status: "settled", credits: "38.5712" },
	});
	expect(await createGallery(db).list()).toHaveLength(library === "saved" ? 1 : 0);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([taskId]);
});
