import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import bundledToapis from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { wan26TextKey } from "../../../shared/media-catalog/toapis-video-rows";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import check from "../../providers/toapis/wan2.6.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { seedVideoAccess, settle } from "./toapis-video.fixture";

import { videoAction } from "./video-http";

const model = wan26TextKey.model;
const credential = "fixture-key";
const origin = "https://api.toapis.com";
const endpoint = `${origin}/v1/videos/generations`;
const recordedAcknowledgement = check.acknowledgement.body;
const taskId = recordedAcknowledgement.id;
const prompt = "A quiet pier";
const options = {
	duration: 2,
	size: "1280*720",
	audio: true,
	watermark: false,
	prompt_extend: true,
};
const textRequest = {
	operationKey: wan26TextKey,
	draft: { model, operation: wan26TextKey.operation, prompt, options },
	count: 1,
	retryLimit: 0,
};
const expectedPost = JSON.stringify({ ...options, disable_nsfw: false, model, prompt });
const textPrompt = "Copper lanterns https://harbor.example.org/lantern-key";
const textNegative = "No ripples https://water.example.org/ripple-key";
const textTemplate = "Amber wash https://paint.example.org/amber-key";
const textLinks = /harbor\.example|water\.example|paint\.example|lantern-key|ripple-key|amber-key/;
const textContents = /Copper lanterns|No ripples|Amber wash|refusal-echo|accepted-echo|poll-echo/;
const configuredText = {
	...textRequest,
	draft: {
		...textRequest.draft,
		prompt: textPrompt,
		options: {
			...options,
			"metadata.negative_prompt": `  ${textNegative}  `,
			"metadata.shot_type": "multi",
			"metadata.template": `  ${textTemplate}  `,
		},
	},
};
const configuredPost = {
	...options,
	disable_nsfw: false,
	model,
	prompt: textPrompt,
	metadata: { negative_prompt: textNegative, shot_type: "multi", template: textTemplate },
};
const frame = "http://pier.example.org/still.jpg?sig=private-frame%2B1#crop";
const upgraded = frame.replace("http:", "https:").split("#")[0];
const imagePrompt = "Pull back https://example.net/private-prompt";
const negative = "Avoid haze https://example.net/private-negative";
const template = "Nightfall https://example.net/private-template";
const privateData = /pier\.example|still\.jpg|private-|#crop|Pull back|Avoid haze|Nightfall/;
const imageSettings = {
	duration: 15,
	resolution: "720p",
	aspect_ratio: "3:4",
	audio: false,
	watermark: true,
	prompt_extend: false,
	seed: -1,
};
const imageKey = { ...wan26TextKey, operation: "first-frame-to-video" } as const;
const imageRequest = {
	...textRequest,
	operationKey: imageKey,
	draft: {
		model,
		operation: imageKey.operation,
		prompt: `  ${imagePrompt}  `,
		frames: [`  ${frame}  `],
		options: {
			...imageSettings,
			"metadata.negative_prompt": `  ${negative}  `,
			"metadata.template": `  ${template}  `,
		},
	},
};
const imagePost = {
	model,
	prompt: imagePrompt,
	...imageSettings,
	image_urls: [frame],
	metadata: { negative_prompt: negative, template },
	disable_nsfw: false,
};
type WanRequest = typeof textRequest | typeof imageRequest;
const resultPath = "/wan.mp4?sig=wan-result";
const resultUrl = `https://cdn.example.net${resultPath}`;
const backupPath = "/backup.mp4?sig=wan-backup";
const backup = `https://cdn.example.net${backupPath}`;
// The redacted text check supplies the acknowledgement shape only. Settlement is synthetic.
const billing = { credits: "26", usd: "0.13", status: "settled" };
const feeds = decodePricingFeeds(bundledToapis);

let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let now: number;
let posts: string[];
let reads: string[];
let transfers: string[];
let resolvedHosts: string[];
let submit: () => Response;
let status: () => Response;
let download: () => Response;

const acknowledgement = (edit: object = {}) =>
	Response.json({ ...recordedAcknowledgement, ...edit });
const item = { url: resultUrl, format: "mp4" };
const videoResult = { type: "video", data: [item] };
const completion = (edit: object = {}) => ({
	id: taskId,
	object: "generation.task",
	model,
	status: "completed",
	billing: { credits: billing.credits, cost_usd: billing.usd, status: billing.status },
	expires_at: Math.floor(now / 1000) + 3600,
	result: videoResult,
	...edit,
});
const finish = (edit: object = {}) => Response.json(completion(edit));

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-10T12:00:00Z");
	posts = [];
	reads = [];
	transfers = [];
	resolvedHosts = [];
	submit = acknowledgement;
	status = finish;
	download = () => new Response(new Uint8Array(h264Aac()));
	await seedVideoAccess(db, credential, now, [model]);
});

afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows, pricing = async () => feeds) {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			if (init.method === "POST") posts.push(String(init.body));
			else reads.push(url);
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				return submit();
			}
			expect(init.method).toBe("GET");
			return status();
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(db, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async (host) => {
				resolvedHosts.push(host);
				return "93.184.216.34";
			},
			request: async (url) => {
				transfers.push(url.pathname + url.search);
				return download();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds: pricing },
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		async close() {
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

async function reviewRequest(request: WanRequest = textRequest) {
	if (!runtime) throw new Error("Missing Wan 2.6 runtime.");
	const draft = parseDerivedVideoRequest({ ...request, acceptUnknown: false }, "review");
	if (!draft) throw new Error("Missing Wan 2.6 draft.");
	const review = await runtime.queue.review("owner", draft);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	const click = parseDerivedVideoRequest(
		{ ...request, acceptUnknown: true, token: review.token },
		"submit",
	);
	if (!click) throw new Error("Missing Wan 2.6 claim.");
	return { draft, review, click };
}

async function claim(request: WanRequest = textRequest) {
	runtime = await open();
	const { review, click } = await reviewRequest(request);
	expect(feeds.toapis).toBeDefined();
	expect(review).toMatchObject({
		blockers: [],
		quote: { status: "unknown", reason: "unsupported-model" },
		acceptUnknown: false,
		requiresConsent: true,
	});
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(posts).toEqual([]);
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	if (request === textRequest) expect(posts).toEqual([expectedPost]);
	else if (request === configuredText)
		expect(posts.map((body) => JSON.parse(body))).toEqual([configuredPost]);
	else expect(posts.map((body) => JSON.parse(body))).toEqual([imagePost]);
	return { ...runtime, jobId: job.jobId, click };
}

async function refresh(api: Awaited<ReturnType<typeof open>>, jobId: string) {
	now += 10_000;
	await api.jobs.refresh(jobId);
	await settle(api);
}

describe.each([
	["text", textRequest],
	["image", imageRequest],
] as const)("%s mode", (_, request) => {
	test.each(["video", "generation.task"])("accepts %s and saves the task once", async (object) => {
		submit = () => acknowledgement({ object });
		const api = await claim(request);
		await refresh(api, api.jobId);
		expect(reads).toEqual([`${endpoint}/${taskId}`]);
		expect(transfers).toEqual([resultPath]);
		expect(await createGallery(db).list()).toHaveLength(1);
		expect(await api.jobs.list()).toMatchObject([{ library: "saved", billing }]);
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
		const { jobs, queue, jobId, click } = await claim(request);
		expect(await jobs.list()).toMatchObject([{ state: "rejected" }]);
		expect(await queue.submit("owner", click)).toEqual({ jobId });
		expect(reads).toEqual([]);
		expect(transfers).toEqual([]);
		expect(posts).toHaveLength(1);
	});

	test.each([
		["lost acknowledgement", () => new Response(null, { status: 502 })],
		["mismatched task ID", () => acknowledgement({ task_id: "video_fixture_other" })],
		["unrecognized acknowledgement object", () => acknowledgement({ object: "task" })],
	] as const)("%s stays uncertain across restart and replay", async (_, response) => {
		submit = response;
		const { jobId, click } = await claim(request);
		const runtime = await restart();
		await runtime.jobs.lookup(jobId);
		await runtime.jobs.refresh(jobId);
		expect(await runtime.jobs.list()).toMatchObject([{ state: "unknown", canLookup: false }]);
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId });
		expect(reads).toEqual([]);
		expect(transfers).toEqual([]);
		expect(posts).toHaveLength(1);
	});

	test("records submission throttling", async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
			);
		const { jobs } = await claim(request);
		expect(await jobs.list()).toMatchObject([{ throttled: true }]);
		expect(reads).toEqual([]);
		expect(transfers).toEqual([]);
	});

	test("never downloads an expired result", async () => {
		status = () => finish({ expires_at: Math.floor(now / 1000) - 1 });
		const api = await claim(request);
		await refresh(api, api.jobId);
		expect(await api.jobs.list()).toMatchObject([{ library: "expired", billing }]);
		expect(transfers).toEqual([]);
	});

	test("leaves a failed transfer retryable and retries the same task", async () => {
		download = () => new Response(null, { status: 404 });
		const api = await claim(request);
		await refresh(api, api.jobId);
		for (const wait of [30_000, 120_000]) {
			now += wait;
			api.autoSave.start();
			await settle(api);
		}
		expect(await api.jobs.list()).toMatchObject([{ library: "failed", retryable: true }]);
		expect(transfers).toHaveLength(3);
		download = () => new Response(new Uint8Array(h264Aac()));
		expect(await api.autoSave.retry(api.jobId)).toBe(true);
		await settle(api);
		expect(await api.jobs.list()).toMatchObject([{ library: "saved" }]);
		expect(reads).toEqual([`${endpoint}/${taskId}`, `${endpoint}/${taskId}`]);
		expect(posts).toHaveLength(1);
	});
});

test.each([[["mov"]], [["mp4", "mp4"]]])(
	"holds a result with reported formats %j before download",
	async (formats) => {
		status = () =>
			finish({
				result: { type: "video", data: formats.map((format) => ({ url: resultUrl, format })) },
			});
		const api = await claim();
		await refresh(api, api.jobId);
		expect(await api.jobs.list()).toMatchObject([
			{ state: "completed", library: "unsupported", retryable: false, billing },
		]);
		expect(transfers).toEqual([]);
		expect(await createGallery(db).list()).toEqual([]);
		expect(posts).toEqual([expectedPost]);
	},
);

test.each([
	["object", { object: "video" }],
	["task ID", { id: "video_fixture_other" }],
] as const)("a mismatched status %s pauses the acknowledged task", async (_, edit) => {
	status = () => finish(edit);
	const api = await claim();
	await refresh(api, api.jobId);
	const job = await db.use((conn) =>
		conn.get<{ pause_reason: string; task_id: string }>(sql`
			SELECT pause_reason, task_id FROM image_job WHERE id=${api.jobId}`),
	);
	expect(job).toMatchObject({ pause_reason: "unknown-status", task_id: taskId });
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(transfers).toEqual([]);
	expect(await createGallery(db).list()).toEqual([]);
	expect(posts).toEqual([expectedPost]);
});

test("an acknowledged job preserves its contract and replays after its row and credential are removed", async () => {
	const { jobs, jobId, click } = await claim();
	expect(await jobs.list()).toMatchObject([{ state: "waiting", taskId }]);
	const savedJob = () =>
		db.use((conn) =>
			conn.get<{ business_id: string | null; contract: string; save_seconds: number }>(sql`
				SELECT business_id, contract, save_seconds FROM image_job WHERE id=${jobId}`),
		);
	const job = await savedJob();
	if (!job) throw new Error("Missing Wan 2.6 job.");
	expect(job).toMatchObject({ business_id: null, save_seconds: 15 });
	expect(JSON.parse(job.contract)).toMatchObject({
		operationKey: wan26TextKey,
		result: { responseModel: model },
		recovery: "uncorrelated",
		submitObjects: ["video", "generation.task"],
		container: "checked",
	});
	await providerStore(db).remove("toapis");
	const reopened = await restart({ ...derivedVideoRows, row: () => undefined });
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId });
	expect(await reopened.jobs.list()).toMatchObject([{ taskId }]);
	expect(await savedJob()).toEqual(job);
	expect(posts).toEqual([expectedPost]);
	expect(reads).toEqual([]);
	expect(transfers).toEqual([]);
});

test.each([
	["page", "page"],
	["status guide", "statusGuide"],
	["record", "record"],
] as const)("a stale %s binding leaves Wan 2.6 Review-only", async (_, pin) => {
	runtime = await open();
	const { draft, click } = await reviewRequest();
	const row = toapisVideoQueueRowFor(wan26TextKey);
	if (!row?.page || !row.containerNote) throw new Error("Missing Wan 2.6 evidence.");
	const stale = "0".repeat(64);
	const staleRow =
		pin === "page"
			? { ...row, page: { ...row.page, sha256: stale } }
			: { ...row, containerNote: { ...row.containerNote, [pin]: stale } };
	const reopened = await restart({ ...derivedVideoRows, row: () => staleRow });
	const held = await reopened.queue.review("owner", draft);
	if (!("token" in held)) throw new Error("Missing held Wan 2.6 Review.");
	expect(held.blockers).toContain(containerNoteBlocker);
	expect(await reopened.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await reopened.queue.submit("owner", { ...click, token: held.token })).toMatchObject({
		error: "stale",
	});
	expect(await reopened.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(reads).toEqual([]);
	expect(transfers).toEqual([]);
});

test("text Review hides links, masks the preview and signs all three settings", async () => {
	runtime = await open();
	const { review, click } = await reviewRequest(configuredText);
	expect(review.wording.scalarOptions).toEqual(
		expect.arrayContaining([
			"Prompt: Copper lanterns [URL hidden]",
			"Negative prompt: No ripples [URL hidden]",
			"Effect template: Amber wash [URL hidden]",
			expect.stringContaining("Shot type multi (cinematic cuts)"),
		]),
	);
	expect(JSON.stringify(review)).not.toMatch(textLinks);
	expect(review.preview as Record<string, unknown>).toEqual({
		...configuredPost,
		prompt: "[Prompt hidden]",
		metadata: {
			negative_prompt: "[Negative prompt hidden]",
			shot_type: "multi",
			template: "[Effect template hidden]",
		},
	});
	const { draft } = click;
	const chosen = configuredText.draft.options;
	for (const edit of [
		{ prompt: textPrompt.replace("lantern-key", "changed") },
		...Object.entries({
			"metadata.negative_prompt": chosen["metadata.negative_prompt"].replace("ripple-key", "new"),
			"metadata.template": chosen["metadata.template"].replace("amber-key", "changed"),
			"metadata.shot_type": "single",
		}).map(([name, value]) => ({ options: { ...draft.options, [name]: value } })),
		{ options },
	]) {
		const altered = { ...click, draft: { ...draft, ...edit } };
		expect(await runtime.queue.submit("owner", altered)).toEqual({ error: "invalid" });
	}
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
});

test("text Review discloses omissions and blank text preserves the earlier POST bytes", async () => {
	runtime = await open();
	const blankOptions = { ...options, "metadata.negative_prompt": "  ", "metadata.template": "  " };
	const { review, click } = await reviewRequest({
		...textRequest,
		draft: { ...textRequest.draft, options: blankOptions },
	});
	expect(review.preview).not.toHaveProperty("metadata");
	const wording = review.wording.scalarOptions?.join(" ");
	for (const label of ["Negative prompt", "Shot type", "Effect template"])
		expect(wording).toContain(`${label} omitted`);
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ jobId: expect.any(String) });
	expect(posts).toEqual([expectedPost]);
});

test("text Review blocks a listing replaced during pricing", async () => {
	runtime = await open(derivedVideoRows, async () => {
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_inventory SET models='["wan2.6-flash"]' WHERE scope='video'`),
		);
		return feeds;
	});
	const { review } = await reviewRequest(configuredText);
	expect(review.access).toMatchObject({ state: "absent" });
	expect(review.blockers.length).toBeGreaterThan(0);
	expect(posts).toEqual([]);
});

test.each(["Review", "submit"])("text %s catches access expiry during pricing", async (phase) => {
	let expire = false;
	runtime = await open(derivedVideoRows, async () => {
		if (expire) now += inventoryFreshMs;
		expire = false;
		return feeds;
	});
	const { review, click, draft } = await reviewRequest(configuredText);
	expect(review.access).toMatchObject({ state: "listed" });
	expire = true;
	const blocked = {
		access: { state: "stale" },
		acceptUnknown: false,
		blockers: expect.arrayContaining([expect.any(String)]),
	};
	if (phase === "Review") {
		expect(await runtime.queue.review("owner", draft)).toMatchObject(blocked);
	} else {
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: blocked,
		});
	}
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(reads).toEqual([]);
});

test("Wan text refuses rounded integers on creation and replay but accepts exact exponents", async () => {
	runtime = await open();
	const { click } = await reviewRequest(textRequest);
	const raw = JSON.stringify({ ...textRequest, acceptUnknown: true, token: click.token }).replace(
		'"duration":2',
		'"duration":2.0000000000000001',
	);
	const submitRaw = (body: string) =>
		videoAction(
			{
				request: new Request("https://studio.test/video/queue", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				}),
				locals: { owner: "owner", studio: { derivedVideoQueue: runtime?.queue } },
			} as unknown as Parameters<typeof videoAction>[0],
			"submit",
		);
	expect((await submitRaw(raw)).status).toBe(400);
	expect(posts).toHaveLength(0);
	const job = await runtime.queue.submit("owner", click);
	expect(job).toHaveProperty("jobId");
	expect((await submitRaw(raw)).status).toBe(400);
	const replay = await submitRaw(raw.replace("2.0000000000000001", "2e0"));
	expect(await replay.json()).toEqual(job);
	expect(posts).toHaveLength(1);
});

const privateMarker = "private-wan-effect";
test.each([
	["prompt", privateMarker, privateMarker],
	["metadata.negative_prompt", privateMarker, privateMarker],
	["metadata.template", privateMarker, privateMarker],
	["metadata.template", privateMarker, "tsk_vid_private-wan-effect"],
	["metadata.negative_prompt", privateMarker, "tsk_vid_PRIVATE-WAN-EFFECT"],
	["metadata.template", "Secret", "tsk_vid_SECRET"],
	["metadata.template", "Dawn", "tsk_vid_DAWN_42"],
	["prompt", "Secret", "video_sEcReT"],
])("Wan text keeps an echoed %s (%s) out of the task ID %s", async (field, marker, id) => {
	const draft = {
		...textRequest.draft,
		...(field === "prompt" ? { prompt: marker } : { options: { ...options, [field]: marker } }),
	};
	runtime = await open();
	const { click } = await reviewRequest({ ...textRequest, draft });
	submit = () => acknowledgement({ id });
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	const reopened = await restart();
	expect(await reopened.queue.submit("owner", click)).toEqual(job);
	await reopened.jobs.refresh(job.jobId);
	expect(await imageJobStore(db).get(job.jobId)).toMatchObject({
		state: "unknown",
		task_id: null,
	});
	expect(JSON.stringify(await reopened.jobs.list()).toLowerCase()).not.toContain(
		marker.toLowerCase(),
	);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
});

test("Wan text keeps a legitimate ID containing an unrelated short substring", async () => {
	runtime = await open();
	const draft = { ...textRequest.draft, options: { ...options, "metadata.template": "Secret" } };
	const { click } = await reviewRequest({ ...textRequest, draft });
	const id = "tsk_vid_SECRETARY";
	submit = () => acknowledgement({ id });
	const job = await runtime.queue.submit("owner", click);
	if (!("jobId" in job)) throw new Error(JSON.stringify(job));
	expect(await imageJobStore(db).get(job.jobId)).toMatchObject({ state: "waiting", task_id: id });
});

test.each(["refusal", "acknowledgement"])(
	"text %s keeps provider echoes private through restart and replay",
	async (outcome) => {
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		const echo = JSON.stringify(configuredPost);
		const refused = outcome === "refusal";
		submit = () =>
			refused
				? Response.json(
						{ error: { code: "unsupported_value", message: `refusal-echo ${echo}` } },
						{ status: 400 },
					)
				: acknowledgement({ message: `accepted-echo ${echo}` });
		const { jobId, jobs, click } = await claim(configuredText);
		const initial = await jobs.list();
		expect(initial).toMatchObject([
			refused ? { state: "rejected", taskId: null } : { state: "waiting", taskId },
		]);
		const stored = await imageJobStore(db).get(jobId);
		status = () =>
			finish({
				status: "failed",
				result: undefined,
				error: { message: `poll-echo ${echo}` },
			});
		const reopened = await restart();
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId });
		await refresh(reopened, jobId);
		const final = await reopened.jobs.list();
		expect(final).toMatchObject([{ state: refused ? "rejected" : "failed" }]);
		expect(reads).toEqual(refused ? [] : [`${endpoint}/${taskId}`]);
		expect(posts).toHaveLength(1);
		expect(transfers).toEqual([]);
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		const durable = await imageJobStore(db).get(jobId);
		const observed = inspect([initial, stored, final, durable, messages], { depth: null });
		expect(observed).not.toMatch(textLinks);
		expect(observed).not.toMatch(textContents);
	},
);

const linksFor = (id: string) =>
	db.use((tx) => tx.all(sql`SELECT * FROM job_result_link WHERE job_id=${id}`));
const disclose = (id: string, role: "primary" | "alternate" = "primary") =>
	db.use((tx) =>
		tx.transaction((t) => resultLinkStore(db, () => now).disclose(t, id, { position: 1, role })),
	);

test("image Review masks outgoing text and links and signs each setting and the complete URL", async () => {
	using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
	runtime = await open();
	const { review, click } = await reviewRequest(imageRequest);
	expect(review).toMatchObject({
		access: { state: "listed" },
		requiresAcknowledgement: false,
		requiresConsent: true,
		acceptUnknown: false,
		frames: ["Starting frame · pier.example.org"],
	});
	expect(review.preview as Record<string, unknown>).toEqual({
		...imagePost,
		prompt: "[Prompt hidden]",
		image_urls: review.frames,
		metadata: {
			negative_prompt: "[Negative prompt hidden]",
			template: expect.stringMatching(/hidden/i),
		},
	});
	expect(JSON.stringify(review)).not.toMatch(/still\.jpg|private-|#crop/);
	expect(JSON.stringify(review.preview)).not.toMatch(/Pull back|Avoid haze|Nightfall/);
	const { draft } = click;
	for (const edit of [
		{ prompt: "Move slowly" },
		{ frames: [imageRequest.draft.frames[0].replace("private-frame", "new")] },
		{ frames: [imageRequest.draft.frames[0].replace("#crop", "#new")] },
		...Object.entries({
			duration: 5,
			resolution: "1080p",
			aspect_ratio: "9:16",
			seed: 0,
			watermark: false,
			audio: true,
			prompt_extend: true,
			"metadata.negative_prompt": "Avoid fog",
			"metadata.template": "Sunrise",
		}).map(([name, value]) => ({ options: { ...draft.options, [name]: value } })),
	]) {
		const altered = { ...click, draft: { ...draft, ...edit } };
		expect(await runtime.queue.submit("owner", altered)).toEqual({ error: "invalid" });
	}
	const text = await reviewRequest();
	expect(await runtime.queue.submit("owner", { ...text.click, token: review.token })).toEqual({
		error: "invalid",
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(direct).not.toHaveBeenCalled();
});

test("image Review and claim recheck guide evidence and exact access after pricing", async () => {
	const guide = inventory.text.find((entry) => entry.model === model);
	if (!guide) throw Error(model);
	const digest = guide.sha256;
	const label = recordedAcknowledgement.object;
	let withdraw: (() => void | Promise<void>) | undefined;
	runtime = await open(derivedVideoRows, async () => {
		await withdraw?.();
		return feeds;
	});
	const { click } = await reviewRequest(imageRequest);
	const { queue } = runtime;
	const restore = () => {
		guide.sha256 = digest;
		recordedAcknowledgement.object = label;
	};
	for (const change of [
		() => {
			guide.sha256 = "0".repeat(64);
		},
		() => {
			recordedAcknowledgement.object = "image";
		},
	]) {
		try {
			withdraw = change;
			const blocked = { blockers: expect.arrayContaining([expect.any(String)]) };
			expect(await queue.review("owner", click)).toMatchObject(blocked);
			restore();
			expect(await queue.submit("owner", click)).toMatchObject({ error: "stale", review: blocked });
		} finally {
			restore();
		}
	}
	// The listing crosses its deadline during the locked claim.
	withdraw = () => {
		withdraw = undefined;
		now += inventoryFreshMs;
	};
	expect(await queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" }, acceptUnknown: false },
	});
	now -= inventoryFreshMs;
	withdraw = async () => {
		withdraw = undefined;
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_inventory SET models='["wan2.6-flash"]' WHERE scope='video'`),
		);
	};
	const { review } = await reviewRequest(imageRequest);
	expect(review.access).toMatchObject({ state: "absent" });
	expect(review.blockers.length).toBeGreaterThan(0);
	expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
	await providerStore(db).save("toapis", "rotated", now, false, 1);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO provider_inventory VALUES
		('toapis',${origin},'video',2,2,${now},'succeeded',${JSON.stringify([model])})`),
	);
	expect(await queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "listed" }, acceptUnknown: false },
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	expect(reads).toEqual([]);
});

test.each([
	["invalid_private_assets", {}, "rejected"],
	["unsupported_value", {}, "rejected"],
	["content_policy_violation", {}, "rejected"],
	["invalid_private_assets", { task_id: taskId }, "unknown"],
] as const)("image refusal %s with %j masks the echoed request", async (code, extra, state) => {
	using errors = spyOn(console, "error");
	using warnings = spyOn(console, "warn");
	using logs = spyOn(console, "log");
	submit = () =>
		Response.json(
			{
				...extra,
				error: { code, param: "image_urls", message: `private-echo ${JSON.stringify(imagePost)}` },
			},
			{ status: 400 },
		);
	const { jobs, jobId, queue, click } = await claim(imageRequest);
	const [job] = await jobs.list();
	expect(job).toMatchObject({ state, canLookup: false, taskId: null });
	const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
	expect(JSON.stringify([job, await imageJobStore(db).get(jobId), messages])).not.toMatch(
		privateData,
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId });
	expect(reads).toEqual([]);
	expect(posts).toHaveLength(1);
	expect(transfers).toEqual([]);
});

test.each([
	["video without status", { status: undefined }],
	["generation.task without status", { object: "generation.task", status: undefined }],
	["empty status", { status: "" }],
	["unknown status", { object: "generation.task", status: "accepted" }],
	["null status", { status: null }],
	["no ID", { id: undefined }],
	["another model", { model: "wan2.6-flash" }],
	["conflicting model ID", { model_id: "wan2.6-flash" }],
	["unexpected correlation", { client_business_id: "unexpected" }],
	["nested request ID", { result: { client_request_id: "other" } }],
	["item business ID", { result: { data: [{ client_business_id: null }] } }],
	["unsuccessful envelope", { success: false }],
	["unsuccessful result", { result: { success: false } }],
	["nested business error", { result: { data: [{ code: 2013 }] } }],
	["non-boolean success", { success: 1 }],
	["null error", { error: null }],
	["null result error", { result: { error: null } }],
	["null item error", { result: { data: [{ error: null }] } }],
	["business error", { code: 2013, message: "Invalid request" }],
] as const)("image acknowledgement with %s cannot attach a task", async (_, edit) => {
	submit = () => acknowledgement(edit);
	const { jobs, jobId } = await claim(imageRequest);
	await jobs.refresh(jobId);
	expect(await jobs.list()).toMatchObject([{ state: "unknown", canLookup: false, taskId: null }]);
	expect(reads).toEqual([]);
	expect(posts).toHaveLength(1);
});

test.each([
	["HTTP error", () => Response.json(recordedAcknowledgement, { status: 400 })],
	[
		"duplicate ID",
		() => new Response(`{"id":"other",${JSON.stringify(recordedAcknowledgement).slice(1)}`),
	],
	["malformed JSON", () => new Response("{")],
	[
		"unclassified quota error",
		() => Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }),
	],
] as const)("image submission with %s stays uncertain", async (_, response) => {
	submit = response;
	const { jobs } = await claim(imageRequest);
	expect(await jobs.list()).toMatchObject([{ state: "unknown", canLookup: false, taskId: null }]);
	expect(reads).toEqual([]);
});

test.each(["tsk_vid_PrivateEffect", "tsk_vid_FIXTURE-KEY"])(
	"an echoed input or credential cannot become a durable Wan image task ID (%s)",
	async (id) => {
		const draft = {
			...imageRequest.draft,
			options: { ...imageRequest.draft.options, "metadata.template": "PrivateEffect" },
		};
		runtime = await open();
		const { click } = await reviewRequest({ ...imageRequest, draft });
		submit = () => acknowledgement({ id });
		const job = await runtime.queue.submit("owner", click);
		if (!("jobId" in job)) throw new Error(JSON.stringify(job));
		const reopened = await restart();
		expect(await reopened.queue.submit("owner", click)).toEqual(job);
		await reopened.jobs.refresh(job.jobId);
		expect(await imageJobStore(db).get(job.jobId)).toMatchObject({
			state: "unknown",
			task_id: null,
		});
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
	},
);

test("a failed image task can confirm failure and billing only for matching items", async () => {
	const api = await claim(imageRequest);
	const failed = (id: string) =>
		finish({
			status: "failed",
			result: { type: "video", status: "failed", data: [{ ...item, success: false, task_id: id }] },
		});
	status = () => failed("tsk_vid_other");
	await refresh(api, api.jobId);
	expect(await api.jobs.list()).toMatchObject([{ state: "waiting" }]);
	status = () => failed(taskId);
	await refresh(api, api.jobId);
	expect(await api.jobs.list()).toMatchObject([{ state: "failed", billing }]);
	expect(await linksFor(api.jobId)).toEqual([]);
	expect(transfers).toEqual([]);
});

test("image acknowledgements only permit polling and contradictory reads release nothing", async () => {
	submit = () =>
		Response.json(
			{
				...recordedAcknowledgement,
				status: "completed",
				task_id: taskId,
				model_id: model,
				success: true,
				result: videoResult,
			},
			{ status: 202 },
		);
	const api = await claim(imageRequest);
	expect(await api.jobs.list()).toMatchObject([{ state: "waiting", taskId }]);
	expect(await linksFor(api.jobId)).toEqual([]);
	const conflicts = [
		{ code: "invalid_request", message: "Request failed" },
		{ client_request_id: "unexpected" },
		{ client_business_id: null },
		{ object: "video" },
		{ id: "tsk_vid_other" },
		{ task_id: "tsk_vid_other" },
		{ status: undefined },
		{ status: "unknown" },
		{ success: false },
		{ error: { code: "invalid_request" } },
		{ model: "wan2.6-flash" },
		{ client_business_id: "unexpected" },
		{ result: { ...videoResult, model_id: "wan2.6-flash" } },
		{ result: { ...videoResult, client_request_id: "other" } },
		{ result: { ...videoResult, code: 2013, message: "Invalid request" } },
		{ result: { type: "video", data: [{ ...item, code: 2013 }] } },
		{ result: { type: "video", data: [{ ...item, success: false }] } },
		{ result: { type: "video", data: [{ ...item, client_request_id: "other" }] } },
		{ result: { type: "video", data: [{ ...item, task_id: "tsk_vid_other" }] } },
	];
	const replies = conflicts.map((edit) => () => finish(edit));
	replies.push(
		() => new Response(`{"status":"failed",${JSON.stringify(completion()).slice(1)}`),
		() =>
			new Response(
				JSON.stringify(completion()).replace('"type":"video"', '"type":"video","type":"image"'),
			),
	);
	for (const reply of replies) {
		status = reply;
		now += 15_000;
		await api.jobs.refresh(api.jobId);
		expect(await imageJobStore(db).get(api.jobId)).toMatchObject({
			state: "waiting",
			pause_reason: "unknown-status",
			task_id: taskId,
		});
	}
	expect(reads).toEqual(Array(replies.length).fill(`${endpoint}/${taskId}`));
	expect(await linksFor(api.jobId)).toEqual([]);
	expect(resolvedHosts).toEqual([]);
	expect(posts).toHaveLength(1);
});

test("image polling keeps the original revision and cooldown across replay and restart", async () => {
	const { jobId, click, jobs } = await claim(imageRequest);
	status = () => new Response(null, { status: 429, headers: { "Retry-After": "60" } });
	now += 15_000;
	await jobs.refresh(jobId);
	const reopened = await restart({ ...derivedVideoRows, row: () => undefined });
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId });
	status = () =>
		Response.json({ ...recordedAcknowledgement, object: "generation.task", status: "in_progress" });
	now += 30_000;
	await reopened.jobs.refresh(jobId);
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	now += 31_000;
	await reopened.jobs.refresh(jobId);
	expect(await reopened.jobs.list()).toMatchObject([{ state: "running", taskId }]);
	await providerStore(db).save("toapis", "rotated", now, false, 1);
	now += 15_000;
	await reopened.jobs.refresh(jobId);
	expect(reads).toEqual(Array(2).fill(`${endpoint}/${taskId}`));
	expect(posts).toHaveLength(1);
	expect(transfers).toEqual([]);
});

async function breakProof(id: string, damage: "missing" | "changed") {
	const contract = JSON.parse((await imageJobStore(db).get(id))?.contract ?? "{}");
	expect(contract.imageInput.tags).toHaveLength(1);
	if (damage === "missing") delete contract.imageInput;
	else contract.imageInput.tags[0] = "0".repeat(64);
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${id}`),
	);
}

async function completeAfterRestart(
	id: string,
	result: Record<string, unknown> | (() => Response),
) {
	status = () => (typeof result === "function" ? result() : finish({ result }));
	const reopened = await restart();
	await refresh(reopened, id);
	const [job] = await reopened.jobs.list();
	expect(job).toMatchObject({ state: "completed", billing });
	expect(JSON.stringify([job, await imageJobStore(db).get(id), await linksFor(id)])).not.toMatch(
		privateData,
	);
	expect(reads).toEqual([`${endpoint}/${taskId}`]);
	expect(posts).toHaveLength(1);
	return job;
}

function duplicateFormat(result: object, edit: object = {}) {
	return new Response(
		JSON.stringify(completion({ result, ...edit })).replace(
			'"format":"mp4"',
			'"format":"mov","format":"mp4"',
		),
	);
}

test("duplicate fields in discarded image results preserve Refresh settlement", async () => {
	const { jobId } = await claim(imageRequest);
	const result = { type: "image", data: [item] };
	const api = await restart();
	const pending = { status: "pending" };
	status = () => duplicateFormat(result, { billing: pending });
	await refresh(api, jobId);
	expect(await api.jobs.list()).toMatchObject([
		{ state: "completed", billing: pending, library: "unsupported" },
	]);
	expect(await linksFor(jobId)).toEqual([]);

	status = () => duplicateFormat(result);
	now += 10_000;
	await api.jobs.refresh(jobId, "status");
	expect(reads).toEqual(Array(2).fill(`${endpoint}/${taskId}`));
	expect(posts).toHaveLength(1);
	expect(await api.jobs.list()).toMatchObject([
		{ state: "completed", billing, library: "unsupported", retryable: false },
	]);
	expect(await linksFor(jobId)).toEqual([]);
	expect(resolvedHosts).toEqual([]);
	expect(transfers).toEqual([]);
});

test.each([
	["wrong result type", { ...videoResult, type: "image" }, null],
	[
		"wrong result type with a conflicting item ID",
		{
			type: "image",
			data: [{ ...item, task_id: "tsk_vid_other", client_request_id: "other", code: 2013 }],
		},
		null,
	],
	["zero clips", { type: "video", data: [] }, null],
	["a valid clip and a malformed second item", { type: "video", data: [item, null] }, null],
	[
		"two clips with conflicting identity",
		{
			type: "video",
			data: [{ ...item, task_id: "tsk_vid_other", client_request_id: "other", code: 2013 }, item],
		},
		null,
	],
	[
		"an upgraded input as primary",
		{ type: "video", data: [{ url: upgraded, fallback_url: resultUrl }] },
		null,
	],
	["missing input proof", videoResult, "missing"],
	["altered input tag", videoResult, "changed"],
] as const)(
	"image completion after restart keeps billing but no delivery for %s",
	async (_, result, damage) => {
		const { jobId } = await claim(imageRequest);
		if (damage) await breakProof(jobId, damage);
		expect(await completeAfterRestart(jobId, result)).toMatchObject({
			library: "unsupported",
			retryable: false,
		});
		expect(await linksFor(jobId)).toEqual([]);
		expect(await createGallery(db).list()).toEqual([]);
		expect(resolvedHosts).toEqual([]);
		expect(transfers).toEqual([]);
	},
);

test.each(["backup", "redirect"])(
	"an upgraded image echo in a %s stops before DNS after restart",
	async (path) => {
		const { jobId } = await claim(imageRequest);
		download = () =>
			path === "redirect" ? Response.redirect(upgraded, 302) : new Response(null, { status: 404 });
		await completeAfterRestart(jobId, {
			type: "video",
			data: [
				{
					...item,
					...(path === "backup" && { fallback_url: upgraded }),
				},
			],
		});
		expect(resolvedHosts).toEqual(["cdn.example.net"]);
		expect(transfers).toEqual([resultPath]);
		expect(await linksFor(jobId)).toHaveLength(1);
		expect((await disclose(jobId))?.url).toBe(resultUrl);
		expect(await createGallery(db).list()).toEqual([]);
	},
);

test("a distinct MOV link survives restart but a damaged image proof bars disclosure", async () => {
	const api = await claim(imageRequest);
	const url = upgraded.replace("private-frame", "different");
	status = () => finish({ result: { type: "video", data: [{ url, format: "mov" }] } });
	await refresh(api, api.jobId);
	const reopened = await restart();
	expect(await reopened.jobs.list()).toMatchObject([
		{ state: "completed", billing, library: "unsupported", retryable: false },
	]);
	expect((await disclose(api.jobId))?.url).toBe(url);
	await breakProof(api.jobId, "changed");
	expect(await disclose(api.jobId)).toBeNull();
	expect(resolvedHosts).toEqual([]);
	expect(transfers).toEqual([]);
});

const edge = retimeClip(h264Aac(), 16, 2);
const editList = "moov/trak#0/edts/elst";
test.each([
	["16 seconds", edge, "saved"],
	[
		"one tick over 16 seconds",
		setField(edge, editList, 8, payload(edge, editList).readUInt32BE(8) + 1),
		"unsupported",
	],
] as const)(
	"image Save checks %s and keeps encrypted result links across restart",
	async (_, bytes, library) => {
		const api = await claim(imageRequest);
		const stored = await imageJobStore(db).get(api.jobId);
		expect(stored).toMatchObject({ save_seconds: 15, business_id: null, task_id: taskId });
		expect(JSON.parse(stored?.contract ?? "{}")).toMatchObject({
			operationKey: imageKey,
			recovery: "uncorrelated",
			container: "checked",
			submitObjects: expect.arrayContaining(["video", "generation.task"]),
			imageInput: { tags: [expect.any(String)], binding: expect.any(String) },
		});
		status = () =>
			finish({
				result: { type: "video", data: [{ ...item, fallback_url: backup }] },
			});
		// Fail over only on transport failure. A clip beyond the allowance is final.
		download = () =>
			library === "saved" && transfers.length === 1
				? new Response(null, { status: 404 })
				: new Response(bytes, { headers: { "content-type": "video/mp4" } });
		await refresh(api, api.jobId);
		const reopened = await restart();
		expect(await reopened.jobs.list()).toMatchObject([{ state: "completed", library, billing }]);
		expect(await createGallery(db).list()).toHaveLength(library === "saved" ? 1 : 0);
		expect(transfers).toEqual(library === "saved" ? [resultPath, backupPath] : [resultPath]);
		expect(reads).toEqual([`${endpoint}/${taskId}`]);
		expect(posts).toHaveLength(1);
		const links = await linksFor(api.jobId);
		expect(links).toHaveLength(2);
		expect(JSON.stringify([links, stored])).not.toMatch(/cdn\.example|wan-result|wan-backup/);
		expect((await disclose(api.jobId))?.url).toBe(resultUrl);
		expect((await disclose(api.jobId, "alternate"))?.url).toBe(backup);
	},
);
