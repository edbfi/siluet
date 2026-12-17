// G11a admission review: the Ext wire's seven D2 fixtures on its representative `seedance-2-ext`,
// descriptor fixtures for 2.5 flash and 2.5 Ext, the multi-item result and the stale count note.
// G11b also qualifies the paired Flash frame lifecycle and both public frame requests.
// Offline fixtures only: every provider and CDN answer below is invented.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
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
import { unstatedCountDisclosure } from "./derived-video/review/toapis/disclosures";

const credential = "fixture-g11a-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/ext.mp4?sig=ext-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const backupPath = "/copy.mp4?sig=flash-copy%2B1";
const backupUrl = `https://${cdnHost}${backupPath}#copy`;
const taskId = "task_g11a_1";
const prompt = "A lighthouse beam sweeps across a foggy harbor";

const key = (model: string) =>
	({
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	}) as const;
const textRequest = (model: string, options: Record<string, unknown>) => ({
	operationKey: key(model),
	draft: { model, operation: "text-to-video", prompt: `  ${prompt}  `, options },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const ext = "seedance-2-ext";
const ext25 = "seedance-2.5-ext";
const flash = "seedance-2-5-flash";
const extRequest = textRequest(ext, { seconds: 5, size: "16:9" });
const flashRequest = textRequest(flash, {
	duration: 5,
	resolution: "720p",
	aspect_ratio: "16:9",
	generate_audio: true,
	watermark: false,
});
const firstUrl = "http://start.example.com/first%20frame.png?sig=flash-first%2B1&x=2#start";
const lastUrl = "https://end.example.com/last.webp?x=3&sig=flash-last%2F2#end";
const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
function flashFrames(operation: typeof start | typeof pair) {
	return {
		...flashRequest,
		operationKey: { ...key(flash), operation },
		draft: {
			...flashRequest.draft,
			operation,
			options: { resolution: "720p", duration: 5, generate_audio: true, watermark: false },
			frames: [`  ${firstUrl}  `, ...(operation === pair ? [`  ${lastUrl}  `] : [])],
		},
	};
}
const pairedFlash = flashFrames(pair);
type Request = ReturnType<typeof textRequest> | ReturnType<typeof flashFrames>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
const flashPrice = decodePricingFeeds(
	toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			[flash]: { ...toapisSnapshot.models["seedance-2-5"], source: flash },
		},
		rates: [
			...toapisSnapshot.rates,
			{ model: flash, tier: { resolution: "480p", has_video_input: "false" }, usd: "1.25" },
			{ model: flash, tier: { resolution: "720p", has_video_input: "false" }, usd: "1.75" },
			{ model: flash, tier: { resolution: "480p", has_video_input: "true" }, usd: "2.25" },
			{ model: flash, tier: { resolution: "720p", has_video_input: "true" }, usd: "2.75" },
		],
	}),
);
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let requests: string[];
let transfers: number;
let model: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
let backup: (() => Response) | undefined;
const envelope = () => ({ id: taskId, model, object: "generation.task" });
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
const finished = (
	expired = false,
	data: unknown[] = [{ url: resultUrl, format: "mp4" }],
	generation?: { output_format: string },
) =>
	Response.json({
		...envelope(),
		status: "completed",
		generation,
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		billing: { status: "settled", credits: "12.5", cost_usd: "0.125" },
		result: { type: "video", data },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-08T12:00:00Z");
	posts = [];
	rawPosts = [];
	reads = [];
	requests = [];
	transfers = 0;
	model = ext;
	submit = () => Response.json({ ...envelope(), status: "queued" });
	status = () => Response.json({ ...envelope(), status: "queued" });
	media = clip;
	backup = undefined;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([ext, ext25, flash])})`),
	);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows, pricing = price, onFeed?: () => void) {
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
				rawPosts.push(String(init.body));
				posts.push(JSON.parse(String(init.body)));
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
				expect(host).toBe(cdnHost);
				return "93.184.216.34";
			},
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				const path = url.pathname + url.search;
				if (backup && path === backupPath) return backup();
				expect(path).toBe(resultPath);
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			rows,
			now: () => now,
			feeds: async () => {
				onFeed?.();
				return pricing;
			},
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

async function queueOnce(draft: Request) {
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

test("Flash paired frames cannot claim a row withdrawn while checking the price", async () => {
	const rows = { ...derivedVideoRows };
	let withdraw = false;
	runtime = await open(rows, price, () => {
		if (withdraw) rows.row = () => undefined;
	});
	const { click } = await review(runtime, pairedFlash);
	withdraw = true;
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await runtime.jobs.list()).toHaveLength(0);
	expect(requests).toEqual([]);
});

test("Flash paired frames hold a conflicting generation format but keep the billed output link", async () => {
	const api = await queueOnce(pairedFlash);
	now += 10_000;
	status = () => finished(false, [{ url: resultUrl, format: "mp4" }], { output_format: "mov" });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(transfers).toBe(0);
	expect((await api.jobs.list())[0]).toMatchObject({
		library: "unsupported",
		billing: { status: "settled", credits: "12.5" },
	});
	const links = resultLinkStore(db, () => now);
	const primary = await db.use((c) =>
		c.transaction((tx) => links.disclose(tx, api.id, { position: 1, role: "primary" })),
	);
	expect(primary?.url).toBe(resultUrl);
});

test.each([
	["primary", resultUrl.replace("://", ":"), backupUrl, 0],
	["backup", resultUrl, backupUrl.replace("://", ":"), 1],
] as const)(
	"Flash paired frames never download a malformed %s URL",
	async (_, url, fallback_url, expectedReads) => {
		const api = await queueOnce(pairedFlash);
		now += 10_000;
		media = () => new Response(null, { status: 404 });
		backup = clip;
		status = () => finished(false, [{ url, fallback_url, format: "mp4" }]);
		await api.jobs.refresh(api.id);
		await settle(api);
		expect(transfers).toBe(expectedReads);
	},
);

// 1. Acceptance.
test("seedance-2-ext sends the exact Ext body with disable_nsfw false, then saves the clip", async () => {
	runtime = await open();
	const { reviewed, click } = await review(runtime, extRequest);
	expect(reviewed.preview as Record<string, unknown>).toEqual({
		seconds: 5,
		size: "16:9",
		resolution: "720p",
		disable_nsfw: false,
		model: ext,
		prompt,
		client_business_id: "[Siluet assigns a correlation ID at Queue]",
	});
	expect(reviewed.wording).toMatchObject({
		samePath:
			"seedance-2-ext is the verified ToAPIs representative for text-to-video with seconds, a ratio in size and a fixed 720p. Options from ToAPIs’ API reference read 2026-12-09 (eb54633fa5b94f7897084716bcbb15f4a9dca06615fdd680c1672b8d3c7ffeab).",
		d4: [d4Disclosure("toapis")],
		output: unstatedCountDisclosure,
		evidence: {
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation",
			date: "2026-12-09",
			title: "seedance-2-ext API reference",
		},
	});
	expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 15 seconds.*1 second/);
	expect(reviewed.wording.scalarOptions).toBeUndefined();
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
	expect(rawPosts).toEqual([
		JSON.stringify({
			seconds: 5,
			size: "16:9",
			resolution: "720p",
			disable_nsfw: false,
			model: ext,
			prompt,
			client_business_id: `siluet-${claim.jobId}`,
		}),
	]);
	const job = await db.use((c) =>
		c.get<{ video_terms: string; contract: string; save_seconds: number }>(
			sql`SELECT video_terms, contract, save_seconds FROM image_job WHERE id=${claim.jobId}`,
		),
	);
	expect(job?.save_seconds).toBe(15);
	expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
		expect.arrayContaining([d4Disclosure("toapis"), unstatedCountDisclosure]),
	);
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		operationKey: key(ext),
		result: { responseModel: ext },
		formats: { sent: null, expected: "video/mp4" },
	});
	now += 10_000;
	status = () => finished();
	await runtime.jobs.refresh(claim.jobId);
	await settle(runtime);
	expect((await runtime.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
	expect(await createGallery(db).list()).toHaveLength(1);
	expect(reads).toEqual([taskId]);
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
});

for (const operation of [start, pair] as const) {
	const request = flashFrames(operation);
	const paired = operation === pair;
	const wire = [
		{ role: "first_frame", url: firstUrl },
		...(paired ? [{ role: "last_frame", url: lastUrl }] : []),
	];
	const labels = [
		"Starting frame · start.example.com",
		...(paired ? ["Ending frame · end.example.com"] : []),
	];

	test.each([
		["720p", "1.75", {}],
		["480p", "1.25", { duration: 30, generate_audio: false, watermark: true, seed: 0 }],
	] as const)(
		`Flash ${operation} %s binds the exact rate, links and approval to one POST`,
		async (resolution, usd, settings) => {
			const options = { ...request.draft.options, resolution, ...settings };
			const draft = { ...request.draft, options };
			runtime = await open(derivedVideoRows, flashPrice);
			const { reviewed, click } = await review(runtime, { ...request, draft });
			expect(reviewed).toMatchObject({
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: false,
				blockers: [],
				frames: labels,
				quote: {
					status: "unknown",
					reason: "token-usage-unknown",
					advertisedUnitRate: { usd, unit: "million-total-tokens" },
				},
			});
			expect(reviewed).not.toHaveProperty("requiresTerms");
			expect(reviewed.wording.acceptance).toBe(
				"I accept the unknown price and Gallery Save limitations.",
			);
			expect(reviewed.wording.save).toContain("up to 30 seconds");
			expect(reviewed.wording.output).toBe(unstatedCountDisclosure);
			expect(reviewed.preview).toMatchObject({
				image_with_roles: wire.map(({ role }, i) => ({ role, url: labels[i] })),
			});
			expect(JSON.stringify(reviewed)).not.toMatch(/flash-first|flash-last/);
			expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
			for (const changed of [
				{ options: { ...options, resolution: resolution === "720p" ? "480p" : "720p" } },
				{ frames: draft.frames.map((link) => link.replace("flash-first", "changed")) },
				...(paired
					? [
							{ frames: draft.frames.map((link) => link.replace("#end", "#new")) },
							{ frames: [...draft.frames].reverse() },
						]
					: []),
			]) {
				expect(
					await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, ...changed } }),
				).toEqual({ error: "invalid" });
			}
			expect(requests).toEqual([]);
			const claim = await runtime.queue.submit("owner", click);
			if (!("jobId" in claim)) throw new Error("Missing Flash claim.");
			expect(posts).toEqual([
				{
					model: flash,
					prompt,
					...options,
					video_operation: "generate",
					aspect_ratio: "adaptive",
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					image_with_roles: wire,
					client_business_id: `siluet-${claim.jobId}`,
				},
			]);
			expect(requests).toEqual([`POST ${endpoint}`]);
			expect(transfers).toBe(0);
			const job = await db.use((c) =>
				c.get<{ quote: string; save_seconds: number; accepted_unknown: number }>(
					sql`SELECT * FROM image_job WHERE id=${claim.jobId}`,
				),
			);
			expect(job).toMatchObject({ save_seconds: 30, accepted_unknown: 1 });
			expect(JSON.parse(job?.quote ?? "null")).toEqual(reviewed.quote);
			expect(JSON.stringify(job)).not.toMatch(/flash-first|flash-last|start\.example|end\.example/);
		},
	);

	test(`Flash ${operation} needs approval without a rate and rechecks access at claim`, async () => {
		const row = derivedVideoRows.row(request.operationKey);
		if (!row) throw new Error("Missing Flash frame row.");
		expect(createDerivedVideoDraft(row).options).toEqual(request.draft.options);
		runtime = await open();
		const { reviewed, click } = await review(runtime, request);
		expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
		expect(reviewed.quote).not.toHaveProperty("advertisedUnitRate");
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		await runtime.close();
		runtime = await open(derivedVideoRows, flashPrice);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { acceptUnknown: false, quote: { advertisedUnitRate: { usd: "1.75" } } },
		});
		const fresh = await review(runtime, request);
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await runtime.queue.submit("owner", fresh.click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
		expect(transfers).toBe(0);
	});
}

const output = { url: resultUrl, format: "mp4" };
test.each([
	["no clips", []],
	["two clips", [output, { ...output, url: backupUrl }]],
	["an input role", [{ ...output, role: "first_frame" }]],
	["a failed item", [{ ...output, status: "failed" }]],
	["a conflicting task", [{ ...output, task_id: "other" }]],
	["a different format", [{ ...output, format: "mov" }]],
] as const)("Flash paired frames refuse %s before any media read", async (_, items) => {
	const api = await queueOnce(pairedFlash);
	now += 10_000;
	status = () => finished(false, [...items]);
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
	const [job] = await api.jobs.list();
	if (items.some((item) => "task_id" in item)) expect(job).toHaveProperty("state", "waiting");
	else
		expect(job).toMatchObject({
			state: "completed",
			library: "unsupported",
			billing: { status: "settled", credits: "12.5" },
		});
});

const edge = retimeClip(h264Aac(), 31, 2);
const withBackup = () =>
	finished(false, [{ url: resultUrl, fallback_url: backupUrl, format: "mp4" }]);
test("Flash paired frames save the 31-second backup after an inaccessible primary", async () => {
	media = () => new Response(null, { status: 404 });
	backup = () => {
		expect(transfers).toBe(2);
		return new Response(edge);
	};
	const api = await queueOnce(pairedFlash);
	now += 10_000;
	status = withBackup;
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
	expect(transfers).toBe(2);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	const saved = await createGallery(db).openVideo(api.id);
	if (!saved) throw new Error("Missing Flash backup.");
	try {
		expect(await saved.handle.readFile()).toEqual(edge);
	} finally {
		await saved.handle.close();
	}
});

test("Flash paired frames keep both encrypted links after restart when the billed clip is one tick too long", async () => {
	const edit = "moov/trak#0/edts/elst";
	media = () => new Response(setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1));
	const api = await queueOnce(pairedFlash);
	now += 10_000;
	status = withBackup;
	await api.jobs.refresh(api.id);
	await settle(api);
	const reopened = await restart();
	expect((await reopened.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "12.5", usd: "0.125" },
	});
	expect(await createGallery(db).list()).toHaveLength(0);
	const rows = await db.use((c) =>
		c.all(sql`SELECT * FROM job_result_link WHERE job_id=${api.id} AND ciphertext IS NOT NULL`),
	);
	expect(rows).toHaveLength(2);
	expect(JSON.stringify(rows)).not.toMatch(/ext-result-fixture|flash-copy/);
	const links = resultLinkStore(db, () => now);
	for (const [role, url] of [
		["primary", resultUrl],
		["alternate", backupUrl],
	] as const) {
		const link = await db.use((c) =>
			c.transaction((tx) => links.disclose(tx, api.id, { position: 1, role })),
		);
		expect(link?.url).toBe(url);
	}
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	expect(transfers).toBe(1);
});

const lifecycle = [
	["Ext", extRequest],
	["Flash paired-frame generation", pairedFlash],
] as const;

// 2. Confirmed rejection.
test.each(lifecycle)("%s replays a confirmed disable_nsfw rejection", async (_, draft) => {
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "disable_nsfw",
					message: "Unknown parameter: disable_nsfw",
				},
			},
			{ status: 400 },
		);
	const { jobs, queue, id, click } = await queueOnce(draft);
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(posts).toEqual([expect.objectContaining({ disable_nsfw: false })]);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

// 3. Uncertain submission.
test.each(lifecycle)("%s recovers a lost reply only by business ID", async (_, draft) => {
	submit = () =>
		draft === pairedFlash
			? new Response(
					JSON.stringify({ ...envelope(), status: "queued" }).replace("{", '{"id":"other",'),
				)
			: new Response(null, { status: 502 });
	const { jobs, id } = await queueOnce(draft);
	const business = `siluet-${id}`;
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	status = () => Response.json({ ...envelope(), client_business_id: "wrong", status: "queued" });
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	// Another model's task under the same business ID is not this request.
	status = () =>
		Response.json({
			...envelope(),
			model: "seedance-2-5",
			client_business_id: business,
			status: "queued",
		});
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown" });
	status = () => Response.json({ ...envelope(), client_business_id: business, status: "queued" });
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(reads).toEqual([business, business, business]);
	expect(posts).toHaveLength(1);
});

// 4. Throttling.
test.each(lifecycle)("%s async-submit throttling records a provider cooldown", async (_, draft) => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await queueOnce(draft);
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
test.each(lifecycle)("%s skips downloads after expiry", async (_, draft) => {
	const api = await queueOnce(draft);
	now += 10_000;
	status = () => finished(true);
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
test.each(lifecycle)("%s retries the download on the same task", async (_, draft) => {
	media = () => new Response(null, { status: 404 });
	const api = await queueOnce(draft);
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
test.each(lifecycle)("%s replays after restart without its key or row", async (_, draft) => {
	const { id, click, jobs } = await queueOnce(draft);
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
	expect(posts).toEqual([expect.objectContaining({ client_business_id: `siluet-${id}` })]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test.each([
	["a ratio the page does not list", { seconds: 5, size: "adaptive" }, ext],
	["21:9 on 2.5 Ext", { seconds: 5, size: "21:9" }, ext25],
	["16 seconds", { seconds: 16, size: "16:9" }, ext],
	["3 seconds", { seconds: 3, size: "16:9" }, ext],
	["a fractional duration", { seconds: 5.5, size: "16:9" }, ext],
	["a string duration", { seconds: "5", size: "16:9" }, ext],
	["a missing duration", { size: "16:9" }, ext],
	["the duration alias", { duration: 5, size: "16:9" }, ext],
	["the ratio alias", { seconds: 5, aspect_ratio: "16:9" }, ext],
	["another resolution", { seconds: 5, size: "16:9", resolution: "1080p" }, ext],
	["a forged D4 value", { seconds: 5, size: "16:9", disable_nsfw: true }, ext],
	["tools", { seconds: 5, size: "16:9", tools: "web_search" }, ext],
	["a seed", { seconds: 5, size: "16:9", seed: 1 }, ext],
] as const)("the Ext composer refuses %s before dispatch", async (_, options, target) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(textRequest(target, { ...options }), "review");
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("the Ext composer refuses reference media in a text draft", async () => {
	runtime = await open();
	const forged = {
		...extRequest,
		draft: { ...extRequest.draft, references: ["https://a.test/x.png"] },
	};
	expect(parseDerivedVideoRequest(forged, "review")).toBeNull();
	expect(requests).toEqual([]);
});

test("2.5 Ext sends its exact body with disable_nsfw false and binds ToAPIs' disclosure", async () => {
	const draft = textRequest(ext25, { seconds: 30, size: "1:1" });
	const { id, reviewed } = await queueOnce(draft);
	expect(reviewed.wording).toMatchObject({
		samePath:
			"Same request path as verified seedance-2-ext on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (d2e508dff1dd0961c22fbaf3df124ced76c153bcef965d5816aad1028238a5e6). This model was not tested individually.",
		d4: [d4Disclosure("toapis")],
		output: unstatedCountDisclosure,
	});
	expect(reviewed.wording.save).toMatch(/up to 30 seconds/);
	expect(rawPosts).toEqual([
		JSON.stringify({
			seconds: 30,
			size: "1:1",
			resolution: "720p",
			disable_nsfw: false,
			model: ext25,
			prompt,
			client_business_id: `siluet-${id}`,
		}),
	]);
	const job = await db.use((c) =>
		c.get<{ save_seconds: number }>(sql`SELECT save_seconds FROM image_job WHERE id=${id}`),
	);
	expect(job?.save_seconds).toBe(30);
});

test("2.5 flash sends MP4, no last frame, its watermark and disable_nsfw false, with the eligibility note", async () => {
	for (const [options, scalar] of [
		[{}, ["Seed unset.", "Watermark is off. ToAPIs does not document the watermark style."]],
		[
			{ seed: -1, watermark: true, duration: 30, resolution: "480p", aspect_ratio: "21:9" },
			[
				"Seed -1 selected. ToAPIs gives no repeatability guarantee.",
				"ToAPIs documents no special meaning for seed -1 on this model.",
				"Watermark is on. ToAPIs does not document the watermark style.",
			],
		],
		[{ seed: 4_294_967_295, duration: 4 }, null],
	] as const) {
		posts = [];
		const draft = textRequest(flash, { ...flashRequest.draft.options, ...options });
		const { id, reviewed } = await queueOnce(draft);
		expect(reviewed.wording).toMatchObject({
			samePath:
				"Same request path as verified Seedance 2 Mini on ToAPIs. Options from ToAPIs’ API reference read 2026-12-11 (d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09). This model was not tested individually.",
			d4: [seedreamEligibilityNote],
			output: unstatedCountDisclosure,
		});
		if (scalar) expect(reviewed.wording.scalarOptions).toEqual([...scalar]);
		expect(reviewed.wording.save).toMatch(/up to 30 seconds/);
		expect(posts).toEqual([
			{
				...draft.draft.options,
				output_format: "mp4",
				return_last_frame: false,
				disable_nsfw: false,
				model: flash,
				prompt,
				client_business_id: `siluet-${id}`,
			},
		]);
		const job = await db.use((c) =>
			c.get<{ contract: string }>(sql`SELECT contract FROM image_job WHERE id=${id}`),
		);
		expect(JSON.parse(job?.contract ?? "{}").formats).toEqual({
			sent: "mp4",
			expected: "video/mp4",
		});
		await runtime?.close();
		runtime = undefined;
	}
});

test("Flash text reconciles a claim from the prior pin and refreshes unused Reviews", async () => {
	const current = derivedVideoRows.row(key(flash));
	if (!current?.countNote) throw new Error("Missing current Flash text count note.");
	// The text descriptor and count note at 6377c93, before the December 11 re-pin.
	const sha256 = "0c09093c8d22bb895e06a7a73de17c4d56983785c2cefbd1ed9c8ede4da61b55";
	const previous = {
		...current,
		page: { accessed: "2026-12-09", sha256 },
		basis: sha256,
		countNote: { ...current.countNote, page: sha256 },
		contract: "9e7e4cd19f8370c3f5ea2cbe325f3450e3dbacc767a3e724736dbe9cd6832156",
	};
	runtime = await open({ ...derivedVideoRows, row: () => previous });
	const { click } = await review(runtime, flashRequest);
	const unused = await review(runtime, flashRequest);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim) || !claim.jobId) throw new Error("Missing prior Flash text claim.");
	const id = claim.jobId;

	now += 10_000;
	const reopened = await restart();
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(await reopened.queue.submit("owner", unused.click)).toMatchObject({
		error: "stale",
		review: { blockers: [], wording: { output: unstatedCountDisclosure } },
	});
	status = () => finished();
	await reopened.jobs.refresh(id);
	await settle(reopened);
	expect((await reopened.jobs.list()).find((job) => job.id === id)).toMatchObject({
		state: "completed",
		library: "saved",
	});
	expect(posts).toHaveLength(1);
	expect(transfers).toBe(1);
});

test("2.5 flash accepts only its own model in the acknowledgement", async () => {
	submit = () => Response.json({ ...envelope(), model: "seedance-2-5", status: "queued" });
	const { jobs } = await queueOnce(flashRequest);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	expect(posts).toHaveLength(1);
});

test.each([
	["adaptive", { aspect_ratio: "adaptive" }],
	["Auto duration", { duration: -1 }],
	["MOV", { output_format: "mov" }],
	["the last frame", { return_last_frame: true }],
	["31 seconds", { duration: 31 }],
	["1080p", { resolution: "1080p" }],
	["a null watermark", { watermark: null }],
	["an empty seed", { seed: "" }],
	["a fractional seed", { seed: 1.5 }],
	["a seed past 2^32-1", { seed: 4_294_967_296 }],
	["tools", { tools: "web_search" }],
])("2.5 flash refuses %s with zero POSTs", async (_, options) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		textRequest(flash, { ...flashRequest.draft.options, ...options }),
		"review",
	);
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test.each([
	[ext, extRequest],
	[flash, flashRequest],
] as const)(
	"%s holds a two-clip result: nothing downloads or saves, and its billing is kept",
	async (_, draft) => {
		const api = await queueOnce(draft);
		now += 10_000;
		status = () =>
			finished(false, [
				{ url: resultUrl, format: "mp4" },
				{ url: `${resultUrl}&second`, format: "mp4" },
			]);
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "unsupported",
			retryable: false,
			billing: { status: "settled", credits: "12.5", usd: "0.125" },
		});
		expect(await api.jobs.readForSave(api.id)).toEqual({
			kind: "paused",
			note: "unsupported-video-result",
		});
		expect(transfers).toBe(0);
		expect(await createGallery(db).list()).toHaveLength(0);
		expect(posts).toHaveLength(1);
	},
);

test("a count note bound to a stale digest, or dropped at a re-pin, leaves the row Review-only", async () => {
	const stale = (statusGuide: string) => ({
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			return row?.countNote ? { ...row, countNote: { ...row.countNote, statusGuide } } : row;
		},
	});
	for (const draft of [extRequest, flashRequest]) {
		runtime = await open(stale("f".repeat(64)));
		const { reviewed, click } = await review(runtime, draft);
		expect(reviewed.blockers).toEqual([countNoteBlocker]);
		const claim = await runtime.queue.submit("owner", click);
		expect(claim).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
		await runtime.close();
		runtime = undefined;
	}
	// A row whose note is bound to an older page digest is held the same way.
	const row = toapisVideoQueueRowFor(key(ext) as never);
	if (!row?.countNote) throw new Error("Missing Ext count note.");
	runtime = await open({
		...derivedVideoRows,
		row: () =>
			({ ...row, page: { ...row.page, accessed: "2027-01-01", sha256: "0".repeat(64) } }) as never,
	});
	const older = await review(runtime, extRequest);
	expect(older.reviewed.blockers).toEqual([countNoteBlocker]);
	await runtime.close();
	// A re-pin that drops the note holds the row too, and Review keeps the count disclosure.
	runtime = await open({ ...derivedVideoRows, row: () => ({ ...row, countNote: null }) as never });
	const dropped = await review(runtime, extRequest);
	expect(dropped.reviewed.blockers).toEqual([countNoteBlocker]);
	expect(dropped.reviewed.wording.output).toBe(unstatedCountDisclosure);
	expect(await runtime.queue.submit("owner", dropped.click)).toMatchObject({ error: "stale" });
	expect(requests).toEqual([]);
});
