import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import bundledToapis from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { declareAvcSize, h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { hailuo02Key, hailuo23Key } from "../../../shared/media-catalog/hailuo";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { videoByteLimit } from "../../../shared/video-studio/frame-limits";
import { resultLinkStore } from "../../db/job-result-links";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import sibling from "../../providers/toapis/MiniMax-Hailuo-2.3.check.json";
import check from "../../providers/toapis/MiniMax-Hailuo-02.retry.check.json";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { loadRunAgain } from "../prompts/run-again";
import { fieldSnapshot } from "../prompts/snapshot";
import { createPromptStore } from "../prompts/store";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

const model = hailuo02Key.model;
const credential = "fixture-key";
const origin = "https://api.toapis.com";
const endpoint = `${origin}/v1/videos/generations`;
const recordedAcknowledgement = check.acknowledgement.body;
const taskId = recordedAcknowledgement.id;
const prompt = "A quiet pier [Push in]";
const options = { duration: 6, resolution: "1080P" };
const mixed = {
	"metadata.prompt_optimizer": false,
	"metadata.fast_pretreatment": true,
	"metadata.aigc_watermark": false,
};
const caution =
	"The provider does not document what faster processing does when prompt optimization is off.";
const start02 = { ...hailuo02Key, operation: "first-frame-to-video" } as const;
const start23 = { ...hailuo23Key, operation: "first-frame-to-video" } as const;
const pair = { ...hailuo02Key, operation: "first-and-last-frame-to-video" } as const;
const first = "https://pier.example.net/first.png?sig=first%2Bprivate#dawn";
const last = "https://bay.example.net/last.webp?sig=last%2Fprivate#night";
const privateFrames =
	/pier\.example|bay\.example|first\.png|last\.webp|first%2Bprivate|last%2Fprivate|#dawn|#night/;
const lifecycle = [
	["02 text", hailuo02Key],
	["02 frame pair", pair],
] as const;
type Representative = (typeof lifecycle)[number][1];
type HailuoKey = Representative | typeof hailuo23Key | typeof start02 | typeof start23;
type Choices = Record<string, boolean | string | number>;
const requestFor = (key: HailuoKey, choices: Choices = {}) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: ` ${prompt} `,
		options: {
			...options,
			...(key.operation === pair.operation && { resolution: "768P" }),
			...choices,
		},
		...(key.operation !== "text-to-video" && {
			frames: key.operation === pair.operation ? [first, last] : [first],
		}),
	},
	count: 1,
	retryLimit: 0,
});
const switches = { prompt_optimizer: false, fast_pretreatment: true, aigc_watermark: false };
const pairBody = {
	duration: 6,
	resolution: "768P",
	disable_nsfw: false,
	model,
	prompt,
	image_urls: [first],
	metadata: { ...switches, last_frame_image: last },
};
const expectedPost = JSON.stringify({
	...options,
	disable_nsfw: false,
	model,
	prompt,
	metadata: switches,
});
// Only the task response supplies a charge. The recorded check supplies no rate.
const billing = { credits: "26", usd: "0.13", status: "settled" };
const feeds = decodePricingFeeds(bundledToapis);

let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let now: number;
let posts: string[];
let reads: string[];
let mediaReads: string[];
let events: unknown[];
let submit: () => Response;
let status: () => Response;
let download: () => Response;

const acknowledgement = (edit: object = {}) =>
	Response.json({ ...recordedAcknowledgement, ...edit });
const item = { url: "https://cdn.example.net/hailuo.mp4?sig=private" };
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
				...item,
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
	mediaReads = [];
	events = [];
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

async function open(rows = derivedVideoRows, wording = derivedVideoWording) {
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
		record: (event) => events.push(event),
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (url, init) => {
				const target = new URL(url);
				target.host = new Headers(init.headers).get("host") ?? target.host;
				mediaReads.push(target.href);
				return download();
			},
		},
	});
	const prompts = createPromptStore(db, { now: () => now });
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			rows,
			wording,
			now: () => now,
			feeds: async () => feeds,
			prompts: promptClaims(createClaimAdmission(), prompts),
		},
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		prompts,
		async close() {
			await prompts.close();
			await jobs.close();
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

async function reviewRequest(key: HailuoKey = hailuo02Key, choices: Choices = mixed) {
	const request = requestFor(key, choices);
	if (!runtime) throw new Error("Missing Hailuo runtime.");
	const draft = parseDerivedVideoRequest({ ...request, acceptUnknown: false }, "review");
	if (!draft) throw new Error("Missing Hailuo draft.");
	const review = await runtime.queue.review("owner", draft);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	if (key.operation !== "text-to-video") {
		expect(review).toMatchObject({
			blockers: [],
			acceptUnknown: false,
			requiresConsent: true,
			wording: { acceptance: "I accept the unknown price and Gallery Save limitations." },
			quote: { status: "unknown", reason: "unsupported-model" },
			frames: [
				"Starting frame · pier.example.net",
				...(key.operation === pair.operation ? ["Ending frame · bay.example.net"] : []),
			],
		});
		expect(JSON.stringify(review)).not.toContain(prompt);
		expect(JSON.stringify(review)).not.toMatch(/first\.png|last\.webp|sig=|#dawn|#night/);
	}
	const click = parseDerivedVideoRequest(
		{ ...request, acceptUnknown: true, token: review.token },
		"submit",
	);
	if (!click) throw new Error("Missing Hailuo claim.");
	return { draft, review, click };
}

test("02 paired frames bind both signed links and optional metadata to consent", async () => {
	const acceptance = "Updated charge and Save terms.";
	let revised = false;
	runtime = await open(derivedVideoRows, (row, input) => {
		const terms = derivedVideoWording(row, input);
		return revised ? { ...terms, acceptance } : terms;
	});
	const { click } = await reviewRequest(pair);
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	for (const edit of [
		{ frames: [first.replace("first%2B", "changed%2B"), last] },
		{ frames: [first, last.replace("last%2F", "changed%2F")] },
		{ frames: [last, first] },
		{ options: { ...click.draft.options, duration: 10 } },
		{ options: { ...click.draft.options, "metadata.aigc_watermark": true } },
	]) {
		const draft = { ...click.draft, ...edit };
		expect(await runtime.queue.submit("owner", { ...click, draft })).toEqual({ error: "invalid" });
	}
	revised = true;
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: {
			blockers: [],
			requiresConsent: true,
			acceptUnknown: false,
			wording: { acceptance },
		},
	});
	revised = false;
	now += inventoryFreshMs;
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" }, acceptUnknown: false },
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(reads).toEqual([]);
	expect(mediaReads).toEqual([]);
});

test("02 paired frames reject insecure, repeated and missing links, injected metadata and forbidden tiers before POST", async () => {
	runtime = await open();
	const { draft, click } = await reviewRequest(pair);
	const changed = (extra: Choices) => ({ options: { ...click.draft.options, ...extra } });
	for (const edit of [
		{ frames: [first.replace("https:", "http:"), last] },
		{ frames: [first, last.replace("https:", "http:")] },
		{ frames: [first, ` ${first}`] },
		{ frames: [first] },
		changed({ resolution: "1080P" }),
		changed({ resolution: "512P" }),
		changed({ "metadata.last_frame_image": last }),
		changed({ "metadata.callback_url": last }),
	]) {
		const forged = { ...click.draft, ...edit };
		expect(await runtime.queue.review("owner", { ...draft, draft: forged })).toEqual({
			error: "invalid",
		});
		expect(await runtime.queue.submit("owner", { ...click, draft: forged })).toEqual({
			error: "invalid",
		});
	}
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(reads).toEqual([]);
	expect(mediaReads).toEqual([]);
});

test.each([
	[start02, "512P", 6, true],
	[start02, "512P", 10, false],
	[start02, "768P", 6, false],
	[start23, "1080P", 6, false],
	[pair, "768P", 10, false],
] as const)(
	"%j at %s for %i s limits the earlier text refusal notice to the affected starting frame",
	async (key, resolution, duration, notice) => {
		runtime = await open();
		const { review, click } = await reviewRequest(key, { duration, resolution });
		const words = JSON.stringify(review.wording);
		if (notice) {
			expect(words).toMatch(/refused[^.]*text|text[^.]*refused/i);
			expect(words).toMatch(
				/no (?:reason|cause)|without (?:a )?(?:reason|cause)|did not (?:say|explain)/i,
			);
			expect(words).toMatch(/may have (?:been )?charged|may have incurred a charge/i);
			expect(words).toMatch(/unconfirmed|unknown whether|not confirmed|do not know whether/i);
		} else expect(words).not.toMatch(/refused[^.]*text|text[^.]*refused|2013/i);
		if (key.model === sibling.model) submit = () => Response.json(sibling.acknowledgement.body);
		expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
		expect(posts.map((body) => JSON.parse(body))).toEqual([
			{
				model: key.model,
				duration,
				resolution,
				prompt,
				disable_nsfw: false,
				image_urls: [first],
				...(key.operation === pair.operation && { metadata: { last_frame_image: last } }),
			},
		]);
		expect(reads).toEqual([]);
		expect(mediaReads).toEqual([]);
	},
);

async function claim(key: Representative = hailuo02Key) {
	runtime = await open();
	const { click, review } = await reviewRequest(key);
	expect(review.wording.scalarOptions).toEqual([
		"Optimize prompt set to off.",
		"Speed up prompt optimization set to on.",
		"Add watermark set to off.",
		caution,
	]);
	if (key.operation === pair.operation) {
		const preview = {
			...pairBody,
			prompt: "[Prompt hidden]",
			image_urls: [expect.stringContaining("Starting frame")],
			metadata: { ...switches, last_frame_image: expect.stringContaining("Ending frame") },
		};
		expect(review.preview).toEqual(preview);
	} else expect(review.preview).toEqual(JSON.parse(expectedPost));
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	if (key.operation === pair.operation)
		expect(posts.map((body) => JSON.parse(body))).toEqual([pairBody]);
	else expect(posts).toEqual([expectedPost]);
	return { ...runtime, jobId: job.jobId, click };
}

async function refresh(api: Awaited<ReturnType<typeof claim>>) {
	now += 10_000;
	await api.jobs.refresh(api.jobId);
	await api.autoSave.idle();
}

test.each(lifecycle)(
	"%s saves an 11-second MP4 and keeps prompts and links out of Jobs",
	async (_, key) => {
		expect(recordedAcknowledgement.status).toBe("");
		download = () => new Response(retimeClip(h264Aac(), 11, 2));
		const api = await claim(key);
		await refresh(api);
		expect(reads).toEqual([`${endpoint}/${taskId}`]);
		expect(mediaReads).toEqual([item.url]);
		expect(await createGallery(db).list()).toHaveLength(1);
		const jobs = await api.jobs.list();
		expect(jobs).toMatchObject([{ library: "saved", billing }]);
		const durable = await db.use((c) => c.get(sql`SELECT * FROM image_job WHERE id=${api.jobId}`));
		expect(durable).toBeDefined();
		for (const value of [jobs, durable]) {
			expect(JSON.stringify(value)).not.toMatch(
				/prompt_optimizer|fast_pretreatment|aigc_watermark|Optimize prompt|Speed up prompt|Add watermark|what faster processing does|sig=private|fixture-key/,
			);
			expect(JSON.stringify(value)).not.toMatch(privateFrames);
			expect(JSON.stringify(value)).not.toContain(prompt);
		}
	},
);

test("2.3 names 02 as representative and uses only its own recorded acknowledgement", async () => {
	runtime = await open();
	const { review, click } = await reviewRequest(hailuo23Key, {});
	expect(review.wording.scalarOptions).toEqual([
		"Optimize prompt omitted (provider default on).",
		"Speed up prompt optimization omitted (provider default off).",
		"Add watermark omitted (provider default off).",
	]);
	const wording = JSON.stringify(review);
	expect(wording).toContain("Same request path as verified MiniMax-Hailuo-02");
	expect(wording).toContain("2026-12-14");
	expect(wording).toContain("only with one paid check of its file format");
	expect(wording).not.toMatch(/fallback pricing|standard route|aspect_ratio/i);
	submit = () => Response.json(sibling.acknowledgement.body);
	expect(sibling.acknowledgement.body.status).toBe("");
	const result = await runtime.queue.submit("owner", click);
	expect(result).toHaveProperty("jobId");
	expect(posts).toEqual([
		JSON.stringify({ ...options, disable_nsfw: false, model: sibling.model, prompt }),
	]);
	expect(await runtime.jobs.list()).toMatchObject([
		{ state: "waiting", taskId: sibling.acknowledgement.body.id },
	]);
});
test.each(lifecycle)("%s records a D4 rejection without retrying", async (_, key) => {
	await db.use((c) => writePromptStorageIn(c, true));
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "disable_nsfw",
					message: key.operation === pair.operation ? last : "Field refused",
				},
			},
			{ status: 400 },
		);
	const api = await claim(key);
	const { jobs, queue, jobId, click } = api;
	const rejected = await jobs.list();
	expect(rejected).toMatchObject([{ state: "rejected" }]);
	const again = await loadRunAgain(api, "video", new URLSearchParams({ from: jobId }));
	if (!again || !("draft" in again)) throw Error("Missing Hailuo Run again settings");
	expect(again.draft).toEqual({
		v: 1,
		provider: "toapis",
		model,
		operation: key.operation,
		options: click.draft.options,
		text: {},
	});
	const restored = videoPrefill(again.draft, again.prompt);
	expect(restored).toMatchObject({ derived: key, options: click.draft.options });
	expect(JSON.stringify([rejected, again, restored])).not.toMatch(privateFrames);
	expect(await queue.submit("owner", click)).toEqual({ jobId });
	expect(reads).toEqual([]);
	expect(mediaReads).toHaveLength(0);
	expect(posts).toHaveLength(1);
});

const assetError = { code: "invalid_private_assets", type: "invalid_request_error", message: last };

test("02 paired frames report a confirmed media refusal without repeating the request", async () => {
	submit = () => Response.json({ error: assetError }, { status: 400 });
	const { jobs, queue, jobId, click } = await claim(pair);
	const [job] = await jobs.list();
	expect(job).toMatchObject({
		state: "rejected",
		taskId: null,
		canLookup: false,
		retryable: false,
	});
	expect(job.message).toContain("each frame link is public and points to a readable still image");
	expect(JSON.stringify(job)).not.toMatch(privateFrames);
	expect(await queue.submit("owner", click)).toEqual({ jobId });
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
	expect(mediaReads).toHaveLength(0);
});

test.each([
	[
		"02 text asset refusal",
		() => Response.json({ error: assetError }, { status: 400 }),
		hailuo02Key,
	],
	[
		"02 paired asset refusal with task ID",
		() => Response.json({ error: assetError, id: "video_fixture_other" }, { status: 400 }),
		pair,
	],
	...lifecycle.map(
		([label, key]) =>
			[`${label} lost acknowledgement`, () => new Response(null, { status: 502 }), key] as const,
	),
	[
		"02 pair duplicate acknowledgement IDs",
		() =>
			new Response(
				JSON.stringify(recordedAcknowledgement).replace("{", '{"id":"video_fixture_other",'),
				{ headers: { "Content-Type": "application/json" } },
			),
		pair,
	],
	["mismatched task ID", () => acknowledgement({ task_id: "video_fixture_other" }), hailuo02Key],
	["poll object at submission", () => acknowledgement({ object: "generation.task" }), hailuo02Key],
	["wrong acknowledgement model", () => acknowledgement({ model: sibling.model }), hailuo02Key],
	["missing acknowledgement ID", () => acknowledgement({ id: "" }), hailuo02Key],
] as const)("%s stays uncertain across restart and replay", async (_, response, key) => {
	submit = response;
	const { jobId, click } = await claim(key);
	const runtime = await restart();
	await runtime.jobs.lookup(jobId);
	await runtime.jobs.refresh(jobId);
	expect(await runtime.jobs.list()).toMatchObject([{ state: "unknown", canLookup: false }]);
	expect(await runtime.queue.submit("owner", click)).toEqual({ jobId });
	expect(reads).toEqual([]);
	expect(mediaReads).toHaveLength(0);
	expect(posts).toHaveLength(1);
});

test.each(lifecycle)("%s records submission throttling", async (_, key) => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await claim(key);
	expect(await jobs.list()).toMatchObject([{ throttled: true }]);
	expect(reads).toEqual([]);
	expect(mediaReads).toHaveLength(0);
});

test.each(lifecycle)("%s never downloads an expired result", async (_, key) => {
	status = () => finish(["mp4"], Math.floor(now / 1000) - 1);
	const api = await claim(key);
	await refresh(api);
	expect(await api.jobs.list()).toMatchObject([{ library: "expired" }]);
	expect(mediaReads).toHaveLength(0);
});

test.each(lifecycle)(
	"%s leaves a failed transfer retryable and retries the same task",
	async (_, key) => {
		download = () => new Response(null, { status: 404 });
		const api = await claim(key);
		await refresh(api);
		for (const wait of [30_000, 120_000]) {
			now += wait;
			api.autoSave.start();
			await api.autoSave.idle();
		}
		expect(await api.jobs.list()).toMatchObject([{ library: "failed", retryable: true }]);
		expect(mediaReads).toEqual([item.url, item.url, item.url]);
		download = () => new Response(new Uint8Array(h264Aac()));
		expect(await api.autoSave.retry(api.jobId)).toBe(true);
		await api.autoSave.idle();
		expect(await api.jobs.list()).toMatchObject([{ library: "saved" }]);
		expect(reads).toEqual([`${endpoint}/${taskId}`, `${endpoint}/${taskId}`]);
		expect(posts).toHaveLength(1);
		expect(mediaReads).toHaveLength(4);
	},
);

test.each([[["mov"]], [["mp4", "mp4"]]])(
	"holds a result with reported formats %j before download",
	async (formats) => {
		status = () => finish(formats);
		const api = await claim();
		await refresh(api);
		expect(await api.jobs.list()).toMatchObject([
			{ state: "completed", library: "unsupported", retryable: false, billing },
		]);
		expect(mediaReads).toHaveLength(0);
		expect(await createGallery(db).list()).toEqual([]);
		expect(posts).toEqual([expectedPost]);
	},
);

test.each([
	[
		"clip task ID",
		{ result: { type: "video", data: [{ ...item, task_id: "video_fixture_other" }] } },
		pair,
	],
	["object", { object: "video" }, hailuo02Key],
	["task ID", { id: "video_fixture_other" }, hailuo02Key],
	["task_id", { task_id: "video_fixture_other" }, hailuo02Key],
	["model", { model: sibling.model }, hailuo02Key],
] as const)("a mismatched status %s pauses the acknowledged task", async (_, edit, key) => {
	status = () => finish(["mp4"], undefined, edit);
	const api = await claim(key);
	await refresh(api);
	expect(mediaReads).toHaveLength(0);
	const job = await db.use((conn) =>
		conn.get<{ pause_reason: string; task_id: string }>(sql`
			SELECT pause_reason, task_id FROM image_job WHERE id=${api.jobId}`),
	);
	expect(job).toMatchObject({ pause_reason: "unknown-status", task_id: taskId });
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(await createGallery(db).list()).toEqual([]);
	expect(posts).toHaveLength(1);
});

test.each(lifecycle)(
	"%s preserves its contract and replays after its page is re-pinned and its credential removed",
	async (_, key) => {
		const { jobs, jobId, click } = await claim(key);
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
			operationKey: key,
			result: { responseModel: model },
			recovery: "uncorrelated",
			submitObjects: ["video"],
			container: "checked",
		});
		await providerStore(db).remove("toapis");
		const row = toapisVideoQueueRowFor(key);
		if (!row?.page) throw Error("Missing row");
		const page = { ...row.page, sha256: "0".repeat(64) };
		const reopened = await restart({
			...derivedVideoRows,
			row: () => ({ ...row, page }),
		});
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId });
		expect(await reopened.jobs.list()).toMatchObject([{ taskId }]);
		expect(await savedJob()).toEqual(job);
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
		expect(mediaReads).toHaveLength(0);
	},
);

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
		{ contract: other.contract },
		{
			fields: row.fields.map((field) =>
				field.kind === "boolean" ? { ...field, omitted: "default unknown" } : field,
			),
		},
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
	for (const changed of [
		{ ...click.draft.options, resolution: "768P" },
		{ ...click.draft.options, "metadata.fast_pretreatment": false },
		{ ...options, "metadata.prompt_optimizer": false, "metadata.fast_pretreatment": true },
	]) {
		const draft = { ...click.draft, options: changed };
		expect(await runtime.queue.submit("owner", { ...click, draft })).toEqual({ error: "invalid" });
	}
	now += inventoryFreshMs;
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" } },
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
});

test.each([
	[hailuo02Key, { data: [item] }],
	[hailuo02Key, { type: "video", data: [{ fallback_url: item.url }] }],
	[hailuo02Key, { type: "video", data: [item, null] }],
	[pair, { type: "video", data: [item, { ...item, task_id: "video_fixture_other" }] }],
] as const)("%j holds invalid raw result %j before transfer", async (key, result) => {
	status = () => finish([], undefined, { result });
	const api = await claim(key);
	await refresh(api);
	expect(await api.jobs.list()).toMatchObject([{ library: "unsupported", billing }]);
	if (result.data.length !== 1) {
		expect(
			await db.use((c) => c.all(sql`SELECT * FROM job_result_link WHERE job_id=${api.jobId}`)),
		).toEqual([]);
		expect((await api.jobs.resultMetadata([api.jobId])).get(api.jobId)).toEqual([]);
	}
	expect(mediaReads).toHaveLength(0);
});
test.each([
	["an oversized frame", () => new Response(declareAvcSize(h264Aac(), 1922, 1080))],
	[
		"an oversized transfer",
		() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
	],
] as const)("D6 refuses %s without losing billing", async (_, clip) => {
	download = clip;
	const api = await claim();
	await refresh(api);
	expect(mediaReads).toHaveLength(1);
	expect(await api.jobs.list()).toMatchObject([
		{ library: "unsupported", billing, retryable: false },
	]);
	expect(await createGallery(db).list()).toEqual([]);
});

test.each(lifecycle)(
	"%s keeps one encrypted result and the bill across restart when D6 refuses 11.001 seconds",
	async (_, key) => {
		await db.use((c) => writePromptStorageIn(c, true));
		if (key.operation === pair.operation)
			status = () =>
				finish(["mp4"], undefined, { metadata: { last_frame_image: last }, image_urls: [first] });
		download = () => new Response(retimeClip(h264Aac(), 11001, 2000));
		const logs = [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")];
		try {
			const api = await claim(key);
			const { jobId } = api;
			await refresh(api);
			const reopened = await restart();
			const jobs = await reopened.jobs.list();
			expect(jobs).toMatchObject([
				{ state: "completed", library: "unsupported", billing, retryable: false },
			]);
			expect(await createGallery(db).list()).toEqual([]);
			const history = await reopened.prompts.read(jobId);
			expect(history).toMatchObject({ prompt });
			const metadata = (await reopened.jobs.resultMetadata([jobId])).get(jobId);
			const slot = { position: 1, role: "primary" } as const;
			expect(metadata).toMatchObject([{ ...slot, state: "available" }]);
			const durable = await db.use(async (c) => ({
				job: await c.get(sql`SELECT * FROM image_job WHERE id=${jobId}`),
				window: await c.get(sql`SELECT * FROM job_result_window WHERE job_id=${jobId}`),
				links: await c.all(sql`SELECT * FROM job_result_link WHERE job_id=${jobId}`),
			}));
			expect(durable.links).toHaveLength(1);
			expect(durable.links).toMatchObject([{ ...slot, ciphertext: expect.any(String) }]);
			const links = resultLinkStore(db, () => now);
			const disclosed = await db.use((c) => c.transaction((tx) => links.disclose(tx, jobId, slot)));
			expect(disclosed?.url).toBe(item.url);
			const diagnostics = inspect(
				logs.flatMap((log) => log.mock.calls),
				{ depth: null },
			);
			const stored = JSON.stringify([jobs, metadata, durable, history, events, diagnostics]);
			expect(stored).not.toMatch(privateFrames);
			expect(stored).not.toMatch(/sig=private|cdn\.example\.net|fixture-key/);
			expect(posts).toHaveLength(1);
			expect(reads).toEqual([`${endpoint}/${taskId}`]);
			expect(mediaReads).toEqual([item.url]);
		} finally {
			for (const log of logs) log.mockRestore();
		}
	},
);

for (const key of [hailuo02Key, hailuo23Key, start02, start23, pair]) {
	test(`${key.model} ${key.operation} requires its own live listing and current row at claim`, async () => {
		let remaining = Infinity;
		runtime = await open({
			...derivedVideoRows,
			row: (k) => (--remaining < 0 ? undefined : derivedVideoRows.row(k)),
		});
		const { click } = await reviewRequest(key);
		remaining = 1;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		remaining = Infinity;
		const sibling = key.model === hailuo02Key.model ? hailuo23Key : hailuo02Key;
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET models=${JSON.stringify([sibling.model])} WHERE scope='video'`,
			),
		);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "absent" } },
		});
		expect(posts).toEqual([]);
		expect(reads).toEqual([]);
		expect(mediaReads).toEqual([]);
		expect(await runtime.jobs.list()).toEqual([]);
	});
}

// Unclaimed omission Reviews issued by tree fa0e0bc1 with this fixture's clock,
// owner, inventory, draft and synthetic signing key. Neither had a blocker.
const previousReviews = {
	"MiniMax-Hailuo-02":
		"2c3a5454-fa06-467c-ac4f-da3c8d2e049a.93f99bfe9a6ef883d181ca061cfd22498e154740e3eef69e62ceeb5dbace6bb8.54fd25ee62a2464aa85f5060cd5d05b065cdd1162c6ebbf9bedf834353201dc8",
	"MiniMax-Hailuo-2.3":
		"8194150e-f486-416c-9991-b1cb611f686d.1070136346f7e2720706130a803543ec5192ee37a49368890914e31194ba1027.12737919d321bf4e07d58c67dc24bfbf89c465d57c014dd6d2b7c2f9241276a9",
};

for (const key of [hailuo02Key, hailuo23Key]) {
	test(`${key.model} needs new consent for an unused pre-metadata Review`, async () => {
		await db.use((c) =>
			c.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)} WHERE singleton=1`),
		);
		runtime = await open();
		const { click } = await reviewRequest(key, {});
		expect(
			await runtime.queue.submit("owner", { ...click, token: previousReviews[key.model] }),
		).toMatchObject({
			error: "stale",
			review: { blockers: [], acceptUnknown: false, requiresConsent: true },
		});
		expect(posts).toEqual([]);
	});

	const cases: Record<string, boolean>[] = [
		{},
		{ prompt_optimizer: false },
		{ fast_pretreatment: true },
		{ aigc_watermark: false },
		{ prompt_optimizer: false, aigc_watermark: true },
		{ prompt_optimizer: true, fast_pretreatment: true },
		{ prompt_optimizer: true, fast_pretreatment: false, aigc_watermark: false },
		{ prompt_optimizer: false, fast_pretreatment: true, aigc_watermark: true },
	];
	test.each(cases)(`${key.model} posts exactly the reviewed metadata %j`, async (metadata) => {
		const choices = Object.fromEntries(
			Object.entries(metadata).map(([field, value]) => [`metadata.${field}`, value]),
		);
		runtime = await open();
		const { review, click } = await reviewRequest(key, choices);
		expect(review).toMatchObject({
			requiresConsent: true,
			acceptUnknown: false,
			quote: { status: "unknown" },
			blockers: [],
		});
		const body = {
			...options,
			disable_nsfw: false,
			model: key.model,
			prompt,
			...(Object.keys(metadata).length > 0 && { metadata }),
		};
		expect(review.preview).toEqual(body);
		expect(review.wording.scalarOptions?.includes(caution)).toBe(
			metadata.prompt_optimizer === false && metadata.fast_pretreatment === true,
		);
		expect(review.wording.output).not.toContain("Siluet omits metadata");
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error(key.model);
		const saved = fieldSnapshot("video", key, body, click.draft.options, row.fields);
		expect(saved.draft).toEqual({
			v: 1,
			provider: "toapis",
			model: key.model,
			operation: key.operation,
			options: { ...options, ...choices },
			text: {},
		});
		expect(videoPrefill(saved.draft, prompt).options).toEqual({ ...options, ...choices });
		if (key === hailuo23Key) submit = () => Response.json(sibling.acknowledgement.body);
		expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
		expect(posts).toEqual([JSON.stringify(body)]);
	});

	test(`${key.model} rejects malformed metadata, media and callbacks before signing`, async () => {
		runtime = await open();
		const request = requestFor(key);
		for (const extra of [
			{ metadata: { prompt_optimizer: false } },
			{ prompt_optimizer: false },
			{ "metadata.promptOptimizer": true },
			{ "metadata.extra.prompt_optimizer": true },
			{ "metadata.last_frame_image": "https://example.net/f.png" },
			{ "metadata.extra": true },
			{ callback_url: "x" },
			{ "metadata.callback_url": "x" },
			{ "metadata.temperature": 1 },
			...Object.keys(mixed).flatMap((wire) =>
				["", null, {}, "false", 0, 1].map((value) => ({ [wire]: value })),
			),
		]) {
			const forged = parseDerivedVideoRequest({
				...request,
				draft: { ...request.draft, options: { ...options, ...extra } },
				acceptUnknown: false,
			});
			if (forged) expect(await runtime.queue.review("owner", forged)).toEqual({ error: "invalid" });
		}
		expect(posts).toEqual([]);
	});
}

test("02 paired frames can Save from a backup link without a second generation", async () => {
	const backup = "https://backup.example.net/clip.mp4?token=other";
	status = () =>
		finish([], undefined, {
			result: { type: "video", data: [{ ...item, format: "mp4", fallback_url: backup }] },
		});
	download = () =>
		mediaReads.length === 1
			? new Response(null, { status: 404 })
			: new Response(new Uint8Array(h264Aac()));
	const api = await claim(pair);
	await refresh(api);
	expect(mediaReads).toEqual([item.url, backup]);
	expect(await api.jobs.list()).toMatchObject([{ library: "saved", billing }]);
	expect(posts).toHaveLength(1);
});

test("02 paired frames keep the billed link but hold a conflicting generation format", async () => {
	status = () => finish(["mp4"], undefined, { generation: { output_format: "mov" } });
	const api = await claim(pair);
	await refresh(api);
	expect(mediaReads).toEqual([]);
	expect(await api.jobs.list()).toMatchObject([{ library: "unsupported", billing }]);
	expect((await api.jobs.resultMetadata([api.jobId])).get(api.jobId)).toMatchObject([
		{ role: "primary", state: "available" },
	]);
});

test.each([
	["primary", item.url.replace("://", ":"), "https://backup.example.net/file.mp4", []],
	["backup", item.url, "https:backup.example.net/file.mp4", [item.url]],
] as const)(
	"02 paired frames never download a malformed %s URL",
	async (_, url, fallback_url, expected) => {
		status = () =>
			finish([], undefined, {
				result: { type: "video", data: [{ url, format: "mp4", fallback_url }] },
			});
		download = () => new Response(null, { status: 404 });
		const api = await claim(pair);
		await refresh(api);
		expect(mediaReads).toEqual([...expected]);
	},
);
