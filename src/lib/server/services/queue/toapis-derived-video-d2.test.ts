import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";

const model = "seedance-2-mini";
const taskId = "task_mini_1";
const credential = "fixture-mini-key";
const endpoint = "https://toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultUrl = "https://cdn.example.net/mini.mp4?sig=mini-result-fixture";
const frameHost = "mini-frames.example.com";
const firstUrl = `https://${frameHost}/first%20frame.png?sig=mini-first-fixture&order=1#start`;
const lastUrl = `https://${frameHost}/last.webp?order=2&sig=mini-last-fixture#end`;
const frameOperations = ["first-frame-to-video", "first-and-last-frame-to-video"] as const;
type FrameOperation = (typeof frameOperations)[number];
const key = {
	provider: "toapis",
	model,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
};
const request = {
	operationKey: key,
	draft: {
		model,
		operation: key.operation,
		prompt: "A pier at sunrise",
		options: {
			resolution: "720p",
			duration: 8,
			aspect_ratio: "16:9",
			generate_audio: false,
		},
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};
const scalarRequest = {
	...request,
	draft: { ...request.draft, options: { ...request.draft.options, seed: 0, watermark: false } },
};
const envelope = { id: taskId, model, object: "generation.task" };
const price = decodePricingFeeds(
	toapisFeed({
		...toapisSnapshot,
		observedAt: "2026-12-05T12:00:00Z",
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		rates: [
			...toapisSnapshot.rates,
			{
				model,
				tier: { resolution: "720p", has_video_input: "false" },
				usd: "1.88806",
			},
			{
				model,
				tier: { resolution: "720p", has_video_input: "true" },
				usd: "1.12345",
			},
		],
	}),
);
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let sent: string[];
let posts: string[];
let reads: string[];
let requests: string[];
let resolutions: string[];
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
const finished = (expired = false) =>
	Response.json({
		...envelope,
		status: "completed",
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		result: { type: "video", data: [{ url: resultUrl, format: "mp4" }] },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-06T12:00:00Z");
	sent = [];
	posts = [];
	reads = [];
	requests = [];
	resolutions = [];
	transfers = 0;
	submit = () => Response.json({ ...envelope, status: "queued" });
	status = () => Response.json({ ...envelope, status: "queued" });
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([model])})`),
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
			requests.push(`${init.method} ${url}`);
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				const json = String(init.body);
				posts.push(json);
				const body = JSON.parse(json);
				expect(body).toMatchObject({ model, generate_audio: false });
				sent.push(body.client_business_id);
				return submit();
			}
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
			resolve: async (host) => {
				resolutions.push(host);
				return "93.184.216.34";
			},
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				expect(url.pathname + url.search).toBe("/mini.mp4?sig=mini-result-fixture");
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => price,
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

async function reviewOnce(api: Awaited<ReturnType<typeof open>>, draftRequest = request) {
	const input = parseDerivedVideoRequest(draftRequest, "review");
	if (!input) throw new Error("Missing draft.");
	const review = await api.queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing Mini Review.");
	const click = parseDerivedVideoRequest(
		{ ...draftRequest, token: review.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Missing Mini claim request.");
	return { review, click };
}

async function queueOnce(draftRequest = request) {
	runtime = await open();
	const { review, click } = await reviewOnce(runtime, draftRequest);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing Mini claim.");
	return { ...runtime, id: claim.jobId, click, review };
}
async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

function frameRequest(operation: FrameOperation) {
	return {
		...request,
		operationKey: { ...key, operation },
		draft: {
			...request.draft,
			operation,
			prompt: `  ${request.draft.prompt}  `,
			frames: [
				`  ${firstUrl}  `,
				...(operation === "first-and-last-frame-to-video" ? [lastUrl] : []),
			],
		},
	};
}

const twoFrames = frameRequest("first-and-last-frame-to-video");
const frameError = {
	code: "invalid_private_assets",
	type: "invalid_request_error",
	message: `Could not read ${firstUrl}`,
};

async function restart() {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open();
	return runtime;
}

const referenceRequests = [
	{
		operation: "image-reference-to-video",
		wire: "image_with_roles",
		role: "reference_image",
		links: [firstUrl, lastUrl, firstUrl],
		label: "Reference image",
	},
	{
		operation: "video-reference-to-video",
		wire: "video_with_roles",
		role: "reference_video",
		links: [`http://${frameHost}/clip.mov?sig=mini-video-fixture#clip`],
		label: "Video reference",
	},
] as const;

function referenceRequest({
	operation,
	links,
}: Pick<(typeof referenceRequests)[number], "operation"> & {
	links: readonly string[];
}) {
	return {
		...request,
		operationKey: { ...key, operation },
		draft: {
			...request.draft,
			operation,
			references: links.map((url) => `  ${url}  `),
		},
	};
}

function expectReferenceLinksPrivate(value: unknown, links: readonly string[]) {
	const json = JSON.stringify(value);
	for (const link of links) {
		const url = new URL(link);
		for (const part of [url.hostname, url.pathname, url.searchParams.get("sig"), url.hash])
			if (part) expect(json).not.toContain(part);
	}
}

function submittedLinks(draft: { references?: readonly string[]; frames?: readonly string[] }) {
	return (draft.references ?? draft.frames ?? []).map((link) => link.trim());
}

test.each(referenceRequests)(
	"Mini $operation queues once, saves and replays without the row",
	async (entry) => {
		const draftRequest = referenceRequest(entry);
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		const api = await queueOnce(draftRequest);
		const { id, review, click } = api;
		const labels = entry.links.map((_, index) =>
			entry.role === "reference_video" ? entry.label : `${entry.label} ${index + 1}`,
		);
		expect(review.references).toEqual(labels.map((label) => `${label} · ${frameHost}`));
		expect(review.preview).toHaveProperty(
			entry.wire,
			labels.map((label) => ({
				role: entry.role,
				url: `[${label} URL hidden]`,
			})),
		);
		expect(review.frames).toEqual([]);
		expect(review.quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: {
				usd: entry.role === "reference_video" ? "1.12345" : "1.88806",
				unit: "million-total-tokens",
			},
		});
		expect(review.requiresConsent).toBe(true);
		expect(review.blockers).toEqual([]);
		const { references: _hostLabels, ...redactedReview } = review;
		expectReferenceLinksPrivate(redactedReview, entry.links);
		expect(posts.map((body) => JSON.parse(body))).toEqual([
			{
				model,
				prompt: request.draft.prompt,
				...request.draft.options,
				return_last_frame: false,
				disable_nsfw: false,
				client_business_id: `siluet-${id}`,
				[entry.wire]: entry.links.map((url) => ({ url, role: entry.role })),
			},
		]);
		expect(resolutions).toEqual([]);
		expect(transfers).toBe(0);
		status = () => finished();
		now += 10_000;
		await api.jobs.refresh(id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
		});

		await providerStore(db).remove("toapis");
		const reopened = await restart();
		const store = providerStore(db);
		const withoutRows = await createDerivedVideoQueue(
			db,
			createVideoAccess(db, store),
			reopened.jobs.dispatchVideo,
			{ rows: { row: () => undefined, schemas: () => undefined } },
		);
		expect(await withoutRows.submit("owner", click)).toEqual({ jobId: id });
		const row = await db.use((c) =>
			c.get<{ contract: string; save_seconds: number }>(
				sql`SELECT * FROM image_job WHERE id=${id}`,
			),
		);
		if (!row) throw new Error("Missing durable reference claim.");
		expect(row.save_seconds).toBe(15);
		expect(JSON.parse(row.contract)).toMatchObject({
			operationKey: draftRequest.operationKey,
			references: entry.links.length,
		});
		const jobs = await reopened.jobs.list();
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({ id, references: labels, library: "saved" });
		expectReferenceLinksPrivate({ row, jobs }, entry.links);
		const saved = await createGallery(db).openVideo(id);
		if (!saved) throw new Error("Missing saved Mini video after restart.");
		try {
			expect(await saved.handle.readFile()).toEqual(h264Aac());
		} finally {
			await saved.handle.close();
		}
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		expect(resolutions).toEqual([cdnHost]);
		expect(transfers).toBe(1);
		expectReferenceLinksPrivate(
			inspect([errors, warnings, logs].flatMap((log) => log.mock.calls)),
			entry.links,
		);
	},
);

const multiClipUrls = [
	"http://mini-amber.example.com/amber-take.mov?sig=amber-signed#amber-cut",
	"https://mini-cobalt.example.net/cobalt-take.mp4?sig=cobalt-signed#cobalt-cut",
	"https://mini-jade.example.org/jade-take.mp4?sig=jade-signed#jade-cut",
] as const;
const multiClipEntry = { ...referenceRequests[1], links: multiClipUrls };
const multiClipRequest = referenceRequest(multiClipEntry);

function expectMultiClipPrivacy(value: unknown, includeHosts = true) {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	for (const url of multiClipUrls.map((link) => new URL(link))) {
		if (includeHosts) expect(text).not.toContain(url.hostname);
		expect(text).not.toContain(url.pathname.slice(1));
		expect(text).not.toContain(url.search.slice("?sig=".length));
		expect(text).not.toContain(url.hash.slice(1));
	}
}

function expectedVideoReferencePost(jobId: string, links: readonly string[]) {
	return JSON.stringify({
		duration: 8,
		resolution: "720p",
		aspect_ratio: "16:9",
		generate_audio: false,
		disable_nsfw: false,
		return_last_frame: false,
		model,
		prompt: request.draft.prompt,
		video_with_roles: links.map((url) => ({ url, role: "reference_video" })),
		client_business_id: `siluet-${jobId}`,
	});
}

test("Mini preserves the one-video-reference request bytes", async () => {
	const entry = referenceRequests[1];
	const { id } = await queueOnce(referenceRequest(entry));
	expect(posts).toEqual([expectedVideoReferencePost(id, entry.links)]);
});

test.each([
	{ name: "distinct", links: [multiClipUrls[1], multiClipUrls[0]] },
	{ name: "repeated", links: [multiClipUrls[2], multiClipUrls[2]] },
])("Mini sends two $name video links in slot order", async ({ links }) => {
	const { id } = await queueOnce(referenceRequest({ ...multiClipEntry, links }));
	expect(posts).toEqual([expectedVideoReferencePost(id, links)]);
	const row = await db.use((c) =>
		c.get<{ contract: string }>(sql`SELECT contract FROM image_job WHERE id=${id}`),
	);
	expect(JSON.parse(row?.contract ?? "{}").references).toBe(links.length);
});

test("Mini sends three ordered video links, saves and replays once", async () => {
	const links = [multiClipUrls[2], multiClipUrls[0], multiClipUrls[1]];
	using errors = spyOn(console, "error");
	using warnings = spyOn(console, "warn");
	using logs = spyOn(console, "log");
	const draftRequest = referenceRequest({ ...multiClipEntry, links });
	const api = await open();
	runtime = api;
	const { review, click } = await reviewOnce(api, draftRequest);
	const labels = links.map((_, index) => `Video reference ${index + 1}`);
	expect(review.references).toEqual(
		links.map((link, index) => `${labels[index]} · ${new URL(link).hostname}`),
	);
	expect(review.preview).toHaveProperty(
		"video_with_roles",
		labels.map((label) => ({
			url: `[${label} URL hidden]`,
			role: "reference_video",
		})),
	);
	expectMultiClipPrivacy(review.preview);
	expectMultiClipPrivacy(review, false);
	expect(review.quote).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: {
			usd: "1.12345",
			unit: "million-total-tokens",
			sourceDate: "2026-12-05T12:00:00Z",
			source: {
				url: "https://toapis.com/model-guide/seedance-2-mini",
				scope: "public-advertised",
				region: "global-site",
			},
			expiresAt: "2027-01-04T12:00:00.000Z",
		},
	});
	expect(review.blockers).toEqual([]);
	expect(review.requiresConsent).toBe(true);
	expect(review.wording.acceptance).toBe(
		"I accept the unknown charge, sharing the complete video reference URLs with ToAPIs and its upstream processors, and Gallery’s Save limits.",
	);
	expect(await api.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(requests).toEqual([]);
	expect(await api.jobs.list()).toEqual([]);

	const claim = await api.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing Mini claim.");
	const { jobId } = claim;
	expect(posts).toEqual([expectedVideoReferencePost(jobId, links)]);
	expect(resolutions).toEqual([]);
	expect(transfers).toBe(0);

	status = () => finished();
	now += 10_000;
	await api.jobs.refresh(jobId);
	await settle(api);
	await providerStore(db).remove("toapis");
	const reopened = await restart();
	const withoutRows = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		reopened.jobs.dispatchVideo,
		{ rows: { row: () => undefined, schemas: () => undefined } },
	);
	expect(await withoutRows.submit("owner", click)).toEqual({ jobId });
	const jobs = await reopened.jobs.list();
	expect(jobs).toHaveLength(1);
	expect(jobs[0]).toMatchObject({
		id: jobId,
		state: "completed",
		library: "saved",
		references: labels,
	});
	const row = await db.use((c) =>
		c.get<{ contract: string; save_seconds: number }>(
			sql`SELECT * FROM image_job WHERE id=${jobId}`,
		),
	);
	if (!row) throw new Error("Missing durable reference claim.");
	expect(row.save_seconds).toBe(15);
	expect(JSON.parse(row.contract)).toMatchObject({
		operationKey: draftRequest.operationKey,
		references: links.length,
	});
	expectMultiClipPrivacy({ row, jobs });
	expectMultiClipPrivacy(inspect([errors, warnings, logs].flatMap((log) => log.mock.calls)));
	const saved = await createGallery(db).openVideo(jobId);
	if (!saved) throw new Error("Missing saved Mini video after restart.");
	try {
		expect(await saved.handle.readFile()).toEqual(h264Aac());
	} finally {
		await saved.handle.close();
	}
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	expect(resolutions).toEqual([cdnHost]);
	expect(transfers).toBe(1);
});

test.each([multiClipRequest, scalarRequest])(
	"Mini $operationKey.operation Save refuses a 16.1-second clip",
	async (draftRequest) => {
		const api = await queueOnce(draftRequest);
		media = () =>
			new Response(retimeClip(h264Aac(), 161, 20), {
				headers: { "content-type": "video/mp4" },
			});
		status = () => finished();
		now += 10_000;
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "unsupported",
		});
		expect(await createGallery(db).list()).toEqual([]);
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	},
);

test("Mini refuses an added video link or a changed operation under an unused Review", async () => {
	const api = await open();
	runtime = api;
	const original = referenceRequest({
		...multiClipEntry,
		links: multiClipUrls.slice(1),
	});
	const { review } = await reviewOnce(api, original);
	for (const request of [
		multiClipRequest,
		referenceRequest({
			operation: referenceRequests[0].operation,
			links: multiClipUrls.slice(1),
		}),
	]) {
		await reviewOnce(api, request);
		const switched = parseDerivedVideoRequest(
			{ ...request, token: review.token, acceptUnknown: true },
			"submit",
		);
		if (!switched) throw new Error("Missing structurally valid but changed reference claim.");
		expect(await api.queue.submit("owner", switched)).toEqual({
			error: "invalid",
		});
	}
	expect(requests).toEqual([]);
	expect(resolutions).toEqual([]);
	expect(await api.jobs.list()).toEqual([]);
});

test.each([referenceRequests[0], multiClipEntry])(
	"Mini $operation rejects changed and invalid references",
	async (entry) => {
		runtime = await open();
		const original = referenceRequest(entry);
		const { review } = await reviewOnce(runtime, original);
		const { aspect_ratio: _ratio, ...withoutRatio } = original.draft.options;
		const withLinks = (references: unknown[]) => ({
			...original.draft,
			references,
		});
		const nine = Array.from({ length: 9 }, (_, i) => `https://${frameHost}/${i}.png`);
		const invalidRequests = [
			{ draft: withLinks([]) },
			{
				draft: withLinks(
					entry.role === "reference_video"
						? [...entry.links, "https://fourth.example.com/fourth.mov"]
						: [...nine, firstUrl],
				),
			},
			{ draft: withLinks(["ftp://example.com/file.mp4"]) },
			{ draft: withLinks(["https://192.168.1.1/file.mp4"]) },
			{ draft: withLinks(["https://user@example.com/file.mp4"]) },
			{ draft: withLinks([`https://example.com/${"a".repeat(2029)}`]) },
			{ draft: withLinks([{ url: firstUrl, role: "first_frame" }]) },
			{ draft: { ...original.draft, frames: [firstUrl] } },
			{ draft: { ...original.draft, options: withoutRatio } },
			{
				draft: {
					...original.draft,
					options: { ...original.draft.options, aspect_ratio: "adaptive" },
				},
			},
			{
				draft: {
					...original.draft,
					options: { ...original.draft.options, duration: 0 },
				},
			},
			{
				draft: {
					...original.draft,
					options: { ...original.draft.options, duration: -1 },
				},
			},
			...[
				"image_with_roles",
				"video_with_roles",
				"reference_images",
				"reference_video",
				"video_operation",
				"tools",
				"output_format",
			].map((field) => ({
				draft: {
					...original.draft,
					options: { ...original.draft.options, [field]: "forged" },
				},
			})),
			{
				operationKey: key,
				draft: { ...original.draft, operation: key.operation },
			},
			{
				operationKey: twoFrames.operationKey,
				draft: { ...twoFrames.draft, references: entry.links },
			},
			{
				operationKey: seedanceEditOperation.key,
				draft: {
					...original.draft,
					model: seedanceEditOperation.key.model,
					operation: seedanceEditOperation.key.operation,
				},
			},
			{
				operationKey: {
					...original.operationKey,
					model: "seedance-2-mini-global",
				},
				draft: { ...original.draft, model: "seedance-2-mini-global" },
			},
			...(entry.role === "reference_image"
				? [{ draft: withLinks(["http://example.com/file.png"]) }]
				: [
						{ draft: withLinks([entry.links[0], "  ", entry.links[2]]) },
						{
							draft: withLinks([
								entry.links[0],
								{ url: firstUrl, role: "reference_image" },
								entry.links[2],
							]),
						},
					]),
		];
		for (const change of invalidRequests) {
			const raw = { ...original, ...change };
			const input = parseDerivedVideoRequest(raw);
			if (input)
				expect(await runtime.queue.review("owner", input)).toEqual({
					error: "invalid",
				});
			const click = parseDerivedVideoRequest(
				{ ...raw, token: review.token, acceptUnknown: true },
				"submit",
			);
			if (click)
				expect(await runtime.queue.submit("owner", click)).toEqual({
					error: "invalid",
				});
		}
		for (const links of [
			entry.links.map((link, index) => (index === 0 ? link.replace("sig=", "sig=changed-") : link)),
			[entry.links[1], entry.links[0], entry.links[2]],
			...(entry.role === "reference_video" ? [entry.links.slice(0, 2)] : []),
		]) {
			const click = parseDerivedVideoRequest(
				{
					...original,
					draft: withLinks(links),
					token: review.token,
					acceptUnknown: true,
				},
				"submit",
			);
			if (!click) throw new Error("Missing structurally valid but changed reference claim.");
			expect(await runtime.queue.submit("owner", click)).toEqual({
				error: "invalid",
			});
		}

		expect(requests).toEqual([]);
		expect(resolutions).toEqual([]);
		expect(await runtime.jobs.list()).toEqual([]);
	},
);

test.each([1, 9])("Mini sends %i image references in slot order", async (count) => {
	const links = Array.from(
		{ length: count },
		(_, i) => `https://${frameHost}/${i}.png?sig=signed-${i}`,
	);
	await queueOnce(referenceRequest({ operation: referenceRequests[0].operation, links }));
	expect(posts).toHaveLength(1);
	expect(JSON.parse(posts[0]).image_with_roles).toEqual(
		links.map((url) => ({ url, role: "reference_image" })),
	);
	expect(resolutions).toEqual([]);
	expect(transfers).toBe(0);
});

function expectFrameLinksPrivate(value: unknown) {
	const json = JSON.stringify(value);
	for (const part of [frameHost, "mini-first-fixture", "mini-last-fixture", "mini-result-fixture"])
		expect(json).not.toContain(part);
}

test.each(frameOperations)(
	"Mini %s sends its ordered frames once across replay and reopens the original clip offline",
	async (operation) => {
		const api = await queueOnce(frameRequest(operation));
		const { id, review, click } = api;
		const pair = operation === "first-and-last-frame-to-video";
		const roles = ["Starting frame", ...(pair ? ["Ending frame"] : [])];
		const business = `siluet-${id}`;
		const wireFrames = [
			{ role: "first_frame", url: firstUrl },
			...(pair ? [{ role: "last_frame", url: lastUrl }] : []),
		];
		expect(posts.map((body) => JSON.parse(body))).toEqual([
			{
				model,
				prompt: request.draft.prompt,
				...request.draft.options,
				return_last_frame: false,
				disable_nsfw: false,
				client_business_id: business,
				image_with_roles: wireFrames,
			},
		]);
		const labels = roles.map((role) => `${role} · ${frameHost}`);
		expect(review.frames).toEqual(labels);
		expect(review.preview).toMatchObject({
			image_with_roles: wireFrames.map(({ role }, index) => ({
				role,
				url: labels[index],
			})),
		});
		for (const secret of [firstUrl, lastUrl, "mini-first-fixture", "mini-last-fixture"])
			expect(JSON.stringify(review)).not.toContain(secret);
		expect(review.requiresConsent).toBe(true);
		expect(review.blockers).toEqual([]);
		expect(review.quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: { usd: "1.88806", unit: "million-total-tokens" },
		});
		const { routing, framing, save, d4 } = review.wording;
		expect(routing).toContain("including signed queries");
		expect(routing).toContain("Signed links can expire while fetched copies persist");
		expect(routing).toContain("refund only when billing confirms it");
		expect(framing).toContain("2,073,600 total pixels");
		expect(save).toContain("up to 15 seconds");
		expect(d4.join(" ")).toContain("eligible accounts and regions");
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "waiting",
			operation,
			frames: roles,
		});
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);

		now += 11 * 60_000;
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "waiting",
			canRefresh: true,
		});
		status = () => finished();
		await api.jobs.refresh(id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
		});
		expect(reads).toEqual([taskId]);
		expect(transfers).toBe(1);

		await providerStore(db).remove("toapis");
		const reopened = await restart();
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await reopened.queue.submit("different-owner", click)).toEqual({
			error: "invalid",
		});
		const row = await db.use((c) =>
			c.get<{
				business_id: string;
				contract: string;
				save_seconds: number;
				video_terms: string;
			}>(sql`SELECT * FROM image_job WHERE id=${id}`),
		);
		if (!row) throw new Error("Missing durable frame claim.");
		expect(row).toMatchObject({ business_id: business, save_seconds: 15 });
		expect(JSON.parse(row.contract)).toMatchObject({
			operationKey: { ...key, operation },
			frames: pair ? ["start", "end"] : ["start"],
		});
		expect(JSON.parse(row.video_terms)).toEqual(
			expect.arrayContaining([routing, framing, save, ...d4]),
		);
		const jobs = await reopened.jobs.list();
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({ id, frames: roles, library: "saved" });
		expectFrameLinksPrivate({ row, jobs });
		expect(JSON.stringify(row)).not.toContain(request.draft.prompt);
		expect(JSON.stringify(row)).not.toContain(credential);
		const saved = await createGallery(db).openVideo(id);
		if (!saved) throw new Error("Missing saved Mini video after restart.");
		try {
			expect(await saved.handle.readFile()).toEqual(h264Aac());
		} finally {
			await saved.handle.close();
		}
		expect(sent).toEqual([business]);
		expect(reads).toEqual([taskId]);
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		expect(resolutions).toEqual([cdnHost]);
		expect(transfers).toBe(1);
	},
);

test("Mini frame consent binds signed query values and ordered slots before Queue", async () => {
	runtime = await open();
	const { click } = await reviewOnce(runtime, twoFrames);
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	for (const frames of [
		[firstUrl.replace("order=1", "order=2"), lastUrl],
		[lastUrl, firstUrl],
	]) {
		const changed = { ...click, draft: { ...click.draft, frames } };
		expect(await runtime.queue.submit("owner", changed)).toEqual({
			error: "invalid",
		});
	}
	expect(requests).toEqual([]);
	expect(resolutions).toEqual([]);
	expect(await runtime.jobs.list()).toEqual([]);
});

test("Mini frame Review refuses invalid links, roles, keys and ratios without provider traffic", async () => {
	runtime = await open();
	const { review } = await reviewOnce(runtime, twoFrames);
	const draft = twoFrames.draft;
	const { aspect_ratio: _ratio, ...withoutRatio } = draft.options;
	const longPrefix = `https://${frameHost}/`;
	const tooLong = longPrefix + "x".repeat(2049 - longPrefix.length);
	for (const invalid of [
		{
			draft: {
				...draft,
				frames: [firstUrl.replace("https:", "http:"), lastUrl],
			},
		},
		{ draft: { ...draft, frames: ["https://127.0.0.1/first.png", lastUrl] } },
		{
			draft: {
				...draft,
				frames: [`https://user:password@${frameHost}/first.png`, lastUrl],
			},
		},
		{ draft: { ...draft, frames: [firstUrl, ` ${firstUrl} `] } },
		{ draft: { ...draft, frames: [tooLong, lastUrl] } },
		{ draft: { ...draft, frames: [longPrefix + "é".repeat(1024), lastUrl] } },
		{ draft: { ...draft, frames: [lastUrl] } },
		{
			draft: {
				...draft,
				frames: [{ role: "reference_image", url: firstUrl }, lastUrl],
			},
		},
		{
			draft: {
				...draft,
				frames: [
					{ role: "last_frame", url: lastUrl },
					{ role: "first_frame", url: firstUrl },
				],
			},
		},
		{ draft: { ...draft, references: [lastUrl] } },
		{ operationKey: key, draft: { ...draft, operation: key.operation } },
		{
			operationKey: {
				...twoFrames.operationKey,
				route: "POST /v1/images/generations",
			},
		},
		{
			operationKey: {
				...twoFrames.operationKey,
				model: "seedance-2-mini-global",
			},
			draft: { ...draft, model: "seedance-2-mini-global" },
		},
		{ draft: { ...draft, options: withoutRatio } },
		{
			draft: {
				...draft,
				options: { ...draft.options, aspect_ratio: "adaptive" },
			},
		},
	]) {
		const raw = { ...twoFrames, ...invalid };
		const input = parseDerivedVideoRequest(raw, "review");
		if (input)
			expect(await runtime.queue.review("owner", input)).toEqual({
				error: "invalid",
			});
		const click = parseDerivedVideoRequest(
			{ ...raw, token: review.token, acceptUnknown: true },
			"submit",
		);
		if (click)
			expect(await runtime.queue.submit("owner", click)).toEqual({
				error: "invalid",
			});
	}
	expect(requests).toEqual([]);
	expect(resolutions).toEqual([]);
	expect(await runtime.jobs.list()).toEqual([]);
});

const mediaRejectionRequests = [twoFrames, ...referenceRequests.map(referenceRequest)];

test.each([...mediaRejectionRequests, multiClipRequest])(
	"Mini $operationKey.operation rejection without task attributes is final and safe to replay",
	async (draftRequest) => {
		const isVideo = draftRequest.operationKey.operation === multiClipEntry.operation;
		const links = submittedLinks(draftRequest.draft);
		submit = () =>
			Response.json(
				{ error: { ...frameError, message: `Could not read ${links.join(", ")}` } },
				{ status: 400 },
			);
		const { jobs, queue, id, click } = await queueOnce(draftRequest);
		const [job] = await jobs.list();
		expect(job).toMatchObject({
			state: "rejected",
			taskId: null,
			canLookup: false,
			retryable: false,
		});
		if (isVideo) {
			expect(job.message).toBe(
				links.length === 1
					? "ToAPIs refused the video reference before creating a task. Check that the URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials."
					: "ToAPIs refused the video references before creating a task. Check that each URL is publicly reachable, points to an MP4 or MOV video that is 2–15 seconds long and within 50 MB, and has no credentials.",
			);
		} else {
			const media =
				draftRequest.operationKey.operation === "image-reference-to-video"
					? "a reference image"
					: "a frame";
			expect(job.message).toContain(`refused ${media} before creating a task`);
		}
		expectFrameLinksPrivate(job);
		expectReferenceLinksPrivate(job, links);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(sent).toEqual([`siluet-${id}`]);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

test.each(mediaRejectionRequests)(
	"a contradictory Mini $operationKey.operation rejection attaches only a matching task",
	async (draftRequest) => {
		const links = submittedLinks(draftRequest.draft);
		submit = () =>
			Response.json(
				{ ...envelope, error: { ...frameError, message: `Could not read ${links.join(", ")}` } },
				{ status: 400 },
			);
		const { jobs, queue, id, click } = await queueOnce(draftRequest);
		const business = `siluet-${id}`;
		expect((await jobs.list())[0]).toMatchObject({
			state: "unknown",
			taskId: null,
			canLookup: true,
		});
		status = () =>
			Response.json({
				...envelope,
				client_business_id: "siluet-some-other-claim",
				status: "queued",
			});
		now += 5000;
		await jobs.lookup(id);
		expect((await jobs.list())[0]).toMatchObject({
			state: "unknown",
			taskId: null,
			canLookup: true,
		});
		status = () =>
			Response.json({
				...envelope,
				client_business_id: business,
				status: "queued",
			});
		now += 5000;
		await jobs.lookup(id);
		expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		expectFrameLinksPrivate(await jobs.list());
		expectReferenceLinksPrivate(await jobs.list(), links);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(sent).toEqual([business]);
		expect(reads).toEqual([business, business]);
		expect(transfers).toBe(0);
	},
);

test.each(mediaRejectionRequests)(
	"Mini $operationKey.operation reports a failed asset review generically with verified billing",
	async (draftRequest) => {
		const { draft } = draftRequest;
		const links = ("references" in draft ? draft.references : draft.frames).map((link) =>
			link.trim(),
		);
		const { id, jobs } = await queueOnce(draftRequest);
		status = () =>
			Response.json({
				...envelope,
				status: "failed",
				error: {
					code: "fixture_reviewer_code",
					reason: "reference_media_unreadable",
					message: `Reviewer saw ${links.join(", ")}`,
				},
				billing: { status: "pending" },
			});
		now += 10_000;
		const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
		try {
			await jobs.refresh(id);
			const diagnostics = inspect(logs.flatMap((log) => log.mock.calls));
			expectFrameLinksPrivate(diagnostics);
			expectReferenceLinksPrivate(diagnostics, links);
		} finally {
			for (const log of logs) log.mockRestore();
		}
		const [job] = await jobs.list();
		expect(job).toMatchObject({
			state: "failed",
			message: "The provider reported that the job failed.",
			billing: { status: "pending" },
		});
		const row = await db.use((c) => c.get(sql`SELECT * FROM image_job WHERE id=${id}`));
		expectFrameLinksPrivate({ job, row });
		expectReferenceLinksPrivate({ job, row }, links);
		expect(JSON.stringify(row)).not.toContain("reference_media_unreadable");
		expect(JSON.stringify(row)).not.toContain("fixture_reviewer_code");
		status = () =>
			Response.json({
				...envelope,
				status: "failed",
				billing: { status: "refunded", credits: "0", cost_usd: "0" },
			});
		now += 10_000;
		await jobs.refresh(id);
		expect((await jobs.list())[0]).toMatchObject({
			state: "failed",
			message: "The provider reported that the job failed.",
			billing: { status: "refunded", credits: "0", usd: "0" },
		});
		expect(sent).toEqual([`siluet-${id}`]);
		expect(reads).toEqual([taskId, taskId]);
		expect(transfers).toBe(0);
	},
);

test("an uncertain Mini frame submission is recovered by matching business ID without resubmitting", async () => {
	submit = () => new Response("connection reset", { status: 502 });
	const { jobs, id } = await queueOnce(twoFrames);
	const business = `siluet-${id}`;
	expect((await jobs.list())[0]).toMatchObject({
		state: "unknown",
		canLookup: true,
	});
	const reopened = await restart();
	status = () =>
		Response.json({
			...envelope,
			client_business_id: "wrong",
			status: "queued",
		});
	now += 5000;
	await reopened.jobs.lookup(id);
	expect((await reopened.jobs.list())[0]).toMatchObject({
		state: "unknown",
		canLookup: true,
	});
	status = () =>
		Response.json({
			...envelope,
			client_business_id: business,
			status: "queued",
		});
	now += 5000;
	await reopened.jobs.lookup(id);
	expect((await reopened.jobs.list())[0]).toMatchObject({
		state: "waiting",
		taskId,
	});
	expect(sent).toEqual([business]);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([business, business]);
	expect(transfers).toBe(0);
});

test("Mini preserves the text-to-video request bytes", async () => {
	const { id } = await queueOnce();
	expect(posts).toEqual([
		JSON.stringify({
			duration: 8,
			resolution: "720p",
			aspect_ratio: "16:9",
			generate_audio: false,
			disable_nsfw: false,
			return_last_frame: false,
			model,
			prompt: request.draft.prompt,
			client_business_id: `siluet-${id}`,
		}),
	]);
});

test.each([
	{ duration: 4, seed: -1, watermark: true },
	{ duration: 15, seed: 4294967295, watermark: false },
])(
	"Mini accepts $duration seconds, seed $seed and watermark $watermark, then saves the result",
	async (options) => {
		const draftRequest = {
			...request,
			draft: { ...request.draft, options: { ...request.draft.options, ...options } },
		};
		runtime = await open();
		const { review, click } = await reviewOnce(runtime, draftRequest);
		expect(review.preview).toMatchObject(options);
		expect(review.wording.scalarOptions).toContain(
			`Seed ${options.seed} selected. ToAPIs gives no repeatability guarantee.`,
		);
		const terms = JSON.stringify(review.wording.scalarOptions);
		expect(terms.includes("no special meaning for seed -1")).toBe(options.seed === -1);
		expect(terms.includes("does not document the watermark style")).toBe(options.watermark);
		expect(terms).not.toContain("watermark default unspecified");
		expect(review.wording.save).toMatch(/H\.264\/AAC MP4.*15 seconds.*1 second/);
		expect(review).toMatchObject({
			acceptUnknown: false,
			requiresConsent: true,
			blockers: [],
			quote: {
				status: "unknown",
				reason: "token-usage-unknown",
				advertisedUnitRate: {
					usd: "1.88806",
					unit: "million-total-tokens",
					sourceDate: "2026-12-05T12:00:00Z",
					expiresAt: "2027-01-04T12:00:00.000Z",
				},
			},
		});
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(requests).toEqual([]);

		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw new Error("Missing Mini claim.");
		const { jobId } = claim;
		expect(posts.map((post) => JSON.parse(post))).toEqual([
			{
				...draftRequest.draft.options,
				disable_nsfw: false,
				return_last_frame: false,
				model,
				prompt: request.draft.prompt,
				client_business_id: `siluet-${jobId}`,
			},
		]);
		const job = await db.use((c) =>
			c.get<{ video_terms: string }>(sql`SELECT video_terms FROM image_job WHERE id=${jobId}`),
		);
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining(review.wording.scalarOptions ?? []),
		);
		now += 10_000;
		status = () => finished();
		await runtime.jobs.refresh(jobId);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
		});
		expect(await createGallery(db).list()).toHaveLength(1);
		expect(reads).toEqual([taskId]);
		expect(resolutions).toEqual([cdnHost]);
		expect(transfers).toBe(1);
	},
);

test("Mini binds only the signed scalar choices and terms to unclaimed Review", async () => {
	runtime = await open();
	const unset = await reviewOnce(runtime);
	expect(unset.review.wording.scalarOptions).toEqual([
		"Seed unset.",
		"Watermark unset. ToAPIs leaves Mini's watermark default unspecified.",
	]);
	expect(unset.review.preview).not.toHaveProperty("seed");
	expect(unset.review.preview).not.toHaveProperty("watermark");
	const { review, click } = await reviewOnce(runtime, scalarRequest);
	expect(review.preview).toMatchObject({ seed: 0, watermark: false });
	expect(review.wording.scalarOptions).toContain(
		"Seed 0 selected. ToAPIs gives no repeatability guarantee.",
	);
	for (const options of [
		request.draft.options,
		{ ...request.draft.options, seed: 0 },
		{ ...request.draft.options, watermark: false },
		{ ...scalarRequest.draft.options, seed: 1 },
		{ ...scalarRequest.draft.options, watermark: true },
	]) {
		expect(
			await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, options } }),
		).toEqual({ error: "invalid" });
	}
	expect(await runtime.queue.submit("owner", { ...click, token: unset.review.token })).toEqual({
		error: "invalid",
	});

	const store = providerStore(db);
	const revised = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		runtime.jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => price,
			wording: (row, body) => {
				const wording = derivedVideoWording(row, body);
				return {
					...wording,
					scalarOptions: [...(wording.scalarOptions ?? []), "Fixture revised seed terms."],
				};
			},
		},
	);
	const stale = await revised.submit("owner", click);
	expect(stale).toMatchObject({
		error: "stale",
		review: {
			acceptUnknown: false,
			requiresConsent: true,
			preview: review.preview,
			quote: review.quote,
			access: review.access,
			blockers: [],
		},
	});
	expect(requests).toEqual([]);
	if (!("review" in stale)) throw new Error("Missing revised Mini Review.");
	const refreshed = { ...click, token: stale.review.token };
	expect(await revised.submit("owner", { ...refreshed, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(requests).toEqual([]);
	expect(await revised.submit("owner", refreshed)).toEqual({
		jobId: refreshed.token.split(".")[0],
	});
	expect(posts).toHaveLength(1);
});

test("Mini refuses forged scalar, duration, ratio, media and tool values before dispatch", async () => {
	runtime = await open();
	const { click } = await reviewOnce(runtime, scalarRequest);
	const { duration: _duration, aspect_ratio: _ratio, ...partial } = scalarRequest.draft.options;
	const invalidOptions = [
		{ ...partial, duration: 8 },
		{ ...partial, aspect_ratio: "16:9" },
		...[-1, 0, 3, 16, 5.5, "8", null].map((duration) => ({
			...scalarRequest.draft.options,
			duration,
		})),
		...[-2, 4294967296, 0.1, "", "0", true, null].map((seed) => ({
			...scalarRequest.draft.options,
			seed,
		})),
		...[0, "", "false", null].map((watermark) => ({
			...scalarRequest.draft.options,
			watermark,
		})),
		...[
			{ aspect_ratio: "adaptive" },
			{ resolution: "1080p" },
			{ client_business_id: "forged" },
			{ disable_nsfw: true },
			{ return_last_frame: true },
			{ image_with_roles: [{ role: "first_frame", url: firstUrl }] },
			{ tools: [{ type: "web_search" }] },
		].map((override) => ({ ...scalarRequest.draft.options, ...override })),
	];
	const invalid = [
		...invalidOptions.map((options) => ({ ...scalarRequest.draft, options })),
		{ ...scalarRequest.draft, frames: [firstUrl] },
		{ ...scalarRequest.draft, references: [firstUrl] },
		{ ...scalarRequest.draft, tools: [{ type: "web_search" }] },
	];
	for (const draft of invalid) {
		const input = parseDerivedVideoRequest({ ...scalarRequest, draft });
		if (input) expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
		const queue = parseDerivedVideoRequest(
			{ ...scalarRequest, draft, token: click.token, acceptUnknown: true },
			"submit",
		);
		if (queue) expect(await runtime.queue.submit("owner", queue)).toEqual({ error: "invalid" });
	}
	expect(requests).toEqual([]);
});

test("the other Mini keys refuse either text scalar in an otherwise valid draft", async () => {
	runtime = await open();
	for (const original of [
		twoFrames,
		frameRequest("first-frame-to-video"),
		...referenceRequests.map(referenceRequest),
	]) {
		const { click } = await reviewOnce(runtime, original);
		for (const scalar of [{ seed: 0 }, { watermark: false }]) {
			const draft = { ...original.draft, options: { ...original.draft.options, ...scalar } };
			const input = parseDerivedVideoRequest({ ...original, draft });
			if (!input) throw new Error("The shared parser should accept the draft shape.");
			expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
			expect(await runtime.queue.submit("owner", { ...click, draft: input.draft })).toEqual({
				error: "invalid",
			});
		}
	}
	const global = "seedance-2-mini-global";
	const input = parseDerivedVideoRequest({
		...scalarRequest,
		operationKey: { ...key, model: global },
		draft: { ...scalarRequest.draft, model: global },
	});
	if (!input) throw new Error("The shared parser should accept the draft shape.");
	expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
	expect(requests).toEqual([]);
});

test("Mini recovers a lost acknowledgement only with the matching business ID", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id } = await queueOnce(scalarRequest);
	status = () =>
		Response.json({
			...envelope,
			client_business_id: "wrong",
			status: "queued",
		});
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({
		state: "unknown",
		canLookup: true,
	});
	now += 5000;
	status = () =>
		Response.json({
			...envelope,
			client_business_id: sent[0],
			status: "queued",
		});
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(reads).toEqual([sent[0], sent[0]]);
	expect(sent).toHaveLength(1);
});

test("Mini confirmed rejection replays its claim without a second POST", async () => {
	submit = () => Response.json({ error: { code: "invalid_request" } }, { status: 400 });
	const { jobs, queue, id, click } = await queueOnce(scalarRequest);
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(sent).toHaveLength(1);
	expect(reads).toEqual([]);
});

test("a claimed Mini scalar request replays after restart without its credential or row", async () => {
	const { id, click, jobs } = await queueOnce(scalarRequest);
	const businessId = `siluet-${id}`;
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	await providerStore(db).remove("toapis");
	const reopened = await restart();
	const store = providerStore(db);
	expect(await store.credential("toapis", 1, "toapis-video")).toBeNull();
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		reopened.jobs.dispatchVideo,
		{ rows: { row: () => undefined, schemas: () => undefined }, now: () => now },
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts.map((post) => JSON.parse(post))).toEqual([
		expect.objectContaining({ client_business_id: businessId, seed: 0, watermark: false }),
	]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test("Mini multi-video uncertain rejection recovers only a matching task after restart", async () => {
	submit = () =>
		Response.json(
			{
				...envelope,
				error: { ...frameError, message: multiClipUrls.join(" ") },
			},
			{ status: 400 },
		);
	const { jobs, id, click } = await queueOnce(multiClipRequest);
	const business = `siluet-${id}`;
	const pending = { state: "unknown", taskId: null, canLookup: true };
	expect((await jobs.list())[0]).toMatchObject(pending);
	const reopened = await restart();
	const match = { ...envelope, client_business_id: business, status: "queued" };
	const mismatches = [
		{ client_business_id: "siluet-some-other-claim" },
		{ model: "seedance-2-mini-global" },
		{ object: "other.task" },
		{ id: "" },
	];
	for (const change of mismatches) {
		status = () => Response.json({ ...match, ...change });
		now += 5000;
		await reopened.jobs.lookup(id);
		expect((await reopened.jobs.list())[0]).toMatchObject(pending);
	}
	status = () => Response.json(match);
	now += 5000;
	await reopened.jobs.lookup(id);
	const summaries = await reopened.jobs.list();
	expect(summaries[0]).toMatchObject({
		state: "waiting",
		taskId,
		references: ["Video reference 1", "Video reference 2", "Video reference 3"],
	});
	expectMultiClipPrivacy(summaries);
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(requests).toEqual([
		`POST ${endpoint}`,
		...Array.from({ length: mismatches.length + 1 }, () => `GET ${endpoint}/${business}`),
	]);
	expect(resolutions).toEqual([]);
	expect(transfers).toBe(0);
});

test("Mini multi-video failure sanitizes all echoed links and shows only confirmed refund", async () => {
	using errors = spyOn(console, "error");
	using warnings = spyOn(console, "warn");
	using logs = spyOn(console, "log");
	const { id, jobs } = await queueOnce(multiClipRequest);
	const failed = {
		...envelope,
		status: "failed",
		error: {
			code: "fixture_multiclip_reviewer_code",
			reason: "reference_media_unreadable",
			message: `Reviewer saw ${multiClipUrls.join(", ")}`,
		},
	};
	const message = "The provider reported that the job failed.";
	for (const billing of [
		{ status: "pending" },
		{ status: "refunded", credits: "0", cost_usd: "0" },
	]) {
		status = () => Response.json({ ...failed, billing });
		now += 10_000;
		await jobs.refresh(id);
		const [job] = await jobs.list();
		expect(job).toMatchObject({
			state: "failed",
			message,
			references: ["Video reference 1", "Video reference 2", "Video reference 3"],
		});
		expect(job.billing).toEqual(
			billing.status === "pending"
				? { status: "pending" }
				: { status: "refunded", credits: "0", usd: "0" },
		);
		const row = await db.use((c) => c.get(sql`SELECT * FROM image_job WHERE id=${id}`));
		expect(row).toBeDefined();
		const serialized = JSON.stringify({ job, row });
		const diagnostics = inspect([errors, warnings, logs].flatMap((log) => log.mock.calls));
		for (const value of [serialized, diagnostics]) {
			expectMultiClipPrivacy(value);
			expect(value).not.toContain(failed.error.reason);
			expect(value).not.toContain(failed.error.code);
			expect(value).not.toContain("Reviewer saw");
		}
	}
	expect(requests).toEqual([
		`POST ${endpoint}`,
		`GET ${endpoint}/${taskId}`,
		`GET ${endpoint}/${taskId}`,
	]);
	expect(resolutions).toEqual([]);
	expect(transfers).toBe(0);
});

const miniRequests = [scalarRequest, ...mediaRejectionRequests, multiClipRequest];

test.each(miniRequests)(
	"Mini $operationKey.operation async-submit throttling records a provider cooldown",
	async (draftRequest) => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{
					status: 429,
					headers: {
						"retry-after": "30",
						"x-ratelimit-category": "async_submit",
					},
				},
			);
		const { jobs } = await queueOnce(draftRequest);
		expect((await jobs.list())[0]).toMatchObject({ throttled: true });
		const gate = await db.use((c) =>
			c.get<{ submit_after: number }>(
				sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
			),
		);
		expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
		expect(sent).toHaveLength(1);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

test.each(miniRequests)(
	"an expired Mini $operationKey.operation result makes no download request",
	async (draftRequest) => {
		const api = await queueOnce(draftRequest);
		now += 10_000;
		status = () => finished(true);
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "expired",
		});
		expect(transfers).toBe(0);
		expect(resolutions).toEqual([]);
		expect(reads).toEqual([taskId]);
		expect(sent).toHaveLength(1);
	},
);

test.each(miniRequests)(
	"Mini $operationKey.operation retries a failed CDN transfer on the same task",
	async (draftRequest) => {
		media = () => new Response(null, { status: 404 });
		const api = await queueOnce(draftRequest);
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
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "failed",
			retryable: true,
		});
		media = clip;
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		await restart();
		expect(await createGallery(db).list()).toHaveLength(1);
		expect(transfers).toBe(4);
		expect(reads).toEqual([taskId, taskId]);
		expect(sent).toHaveLength(1);
	},
);
