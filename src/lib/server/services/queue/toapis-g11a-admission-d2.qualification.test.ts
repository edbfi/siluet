// G11a admission review: the Ext wire's seven D2 fixtures on its representative `seedance-2-ext`,
// descriptor fixtures for 2.5 flash and 2.5 Ext, the multi-item result and the stale count note.
// G11b qualifies paired Flash and Seedance 2 Standard frames, with starting frames and
// Seedance 2 Fast covered by their respective contracts.
// G11c qualifies the 2.5 Ext reference lifecycle and covers 2 Ext on that path.
// Offline fixtures only: every provider and CDN answer below is invented.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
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
import { expandToapisVideoComposerRows } from "../../../shared/media-catalog/video-cells-projection";
import * as videoQueue from "../../../shared/media-catalog/video-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import { contractDigest } from "../../providers/toapis/video/frame-evidence";
import * as seedanceText from "../../providers/toapis/video/seedance-2-text";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { prepareVideoComposer } from "../video-studio/composer";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { unstatedCountDisclosure } from "./derived-video/review/toapis/disclosures";
import { readDraft } from "./draft-http";
import { jobRow, reviewVideo, seedVideoAccess, settle } from "./toapis-video.fixture";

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
const mini = "seedance-2-mini";
const standard = "seedance-2";
const fast = "seedance-2-fast";
const standardText = textRequest(standard, {
	duration: 5,
	resolution: "1080p",
	aspect_ratio: "16:9",
	generate_audio: true,
});
const fastText = textRequest(fast, {
	duration: 5,
	resolution: "720p",
	aspect_ratio: "9:16",
	generate_audio: false,
	seed: 0,
	watermark: false,
});
const extRequest = textRequest(ext, { seconds: 5, size: "16:9" });
const flashRequest = textRequest(flash, {
	duration: 5,
	resolution: "720p",
	aspect_ratio: "16:9",
	generate_audio: true,
	watermark: false,
});
const firstUrl = "http://start.example.com/first%20frame.png?sig=flash-first%2B1&x=2#start";
const secureFirst = firstUrl.replace("http:", "https:");
const lastUrl = "https://end.example.com/last.webp?x=3&sig=flash-last%2F2#end";
const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
function frameRequest(
	id: typeof flash | typeof standard | typeof fast,
	operation: typeof start | typeof pair,
) {
	const first = id === flash ? firstUrl : secureFirst;
	const options = { resolution: "720p", duration: 5, generate_audio: true };
	return {
		operationKey: { ...key(id), operation },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		draft: {
			model: id,
			operation,
			prompt: `  ${prompt}  `,
			options:
				id === flash ? { ...options, watermark: false } : { ...options, aspect_ratio: "16:9" },
			frames: [`  ${first}  `, ...(operation === pair ? [`  ${lastUrl}  `] : [])],
		},
	};
}
const pairedFlash = frameRequest(flash, pair);
const pairedStandard = frameRequest(standard, pair);
const fastStart = frameRequest(fast, start);
function referenceRequest(model = ext25, count = 11) {
	const operation = "image-reference-to-video";
	const images = Array.from(
		{ length: count },
		(_, i) => `https://img${i}.example.net/seed.jpg?sig=private${i}#ref`,
	);
	images[2] = images[0];
	return {
		...extRequest,
		operationKey: { ...key(model), operation } as const,
		draft: { model, operation, prompt, options: { seconds: 14, size: "9:16" }, references: images },
	};
}
const extReferences = referenceRequest();
const nineReferences = referenceRequest(ext, 9);
type Request =
	| ReturnType<typeof textRequest>
	| ReturnType<typeof frameRequest>
	| ReturnType<typeof referenceRequest>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
// Keep each model’s pricing guide separate, with a video-input decoy in each tier.
const frameRates = {
	[mini]: { "480p": "2.75", "720p": "2.95" },
	[flash]: { "480p": "1.25", "720p": "1.75" },
	[standard]: { "480p": "3.25", "720p": "3.75", "1080p": "3.95" },
	[fast]: { "480p": "4.25", "720p": "4.75" },
};
function framePrice(without?: string) {
	const entries = Object.entries(frameRates).filter(([id]) => id !== without);
	return decodePricingFeeds(
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				...Object.fromEntries(
					entries.map(([id]) => [id, { ...toapisSnapshot.models["seedance-2-5"], source: id }]),
				),
			},
			rates: [
				...toapisSnapshot.rates,
				...entries.flatMap(([model, rates]) =>
					Object.entries(rates).flatMap(([resolution, usd]) => {
						const tier: Record<string, string> = { resolution };
						if (model !== flash && model !== mini) tier.duration = "5s";
						return [
							{ model, tier: { ...tier, has_video_input: "false" }, usd },
							{ model, tier: { ...tier, has_video_input: "true" }, usd: "2.25" },
						];
					}),
				),
			],
		}),
	);
}
const pricedFrames = framePrice();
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
		usage: { total_tokens: 721 },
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
	await seedVideoAccess(db, credential, now, [ext, ext25, flash, standard, fast, mini]);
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
	const result = await reviewVideo(api.queue, draft);
	if (result.reviewed.wording.terms)
		return { ...result, click: { ...result.click, acceptTerms: true } };
	return result;
}

async function queueOnce(draft: Request) {
	runtime = await open();
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
}

async function restart() {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open();
	return runtime;
}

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
test.each([nineReferences, extReferences])(
	"Ext references require both approvals, save one clip and block Download again after proof loss",
	async (draft) => {
		runtime = await open();
		const { reviewed, click } = await review(runtime, draft);
		expect(reviewed).toMatchObject({
			requiresConsent: true,
			requiresTerms: true,
			acceptTerms: false,
			acceptUnknown: false,
			blockers: [],
			quote: { status: "unknown", reason: "unsupported-model" },
			preview: { prompt: "[Prompt hidden]" },
		});
		expect(JSON.stringify(reviewed)).not.toContain("private");
		for (const edit of [
			{ acceptTerms: false },
			{ acceptUnknown: false },
			{ draft: { ...click.draft, references: draft.draft.references.toReversed() } },
		])
			expect(await runtime.queue.submit("owner", { ...click, ...edit })).toEqual({
				error: "invalid",
			});
		expect(posts).toHaveLength(0);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw Error(JSON.stringify(claim));
		const id = claim.jobId;
		expect(posts).toEqual([
			{
				model,
				prompt,
				seconds: 14,
				size: "9:16",
				disable_nsfw: false,
				resolution: "720p",
				reference_images: draft.draft.references,
				client_business_id: `siluet-${id}`,
			},
		]);
		const row = await jobRow(db, id);
		expect(row?.save_seconds).toBe(model === ext ? 15 : 30);
		const stored = JSON.parse(row?.contract ?? "{}");
		expect(stored.referenceLimit).toBe(model === ext ? 9 : 30);
		expect(stored.imageInput.tags).toHaveLength(draft.draft.references.length);
		expect(stored.imageInput.tags[0]).toBe(stored.imageInput.tags[2]);
		expect(JSON.stringify(row)).not.toMatch(/private0|img0\.example/);
		status = () => finished();
		now += 10000;
		await runtime.jobs.refresh(id);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(transfers).toBe(1);
		expect(reads).toEqual([taskId]);
		await createGallery(db).remove(id);
		expect((await runtime.jobs.list())[0]).toMatchObject({ library: "removed", retryable: true });
		stored.imageInput.tags.pop();
		await db.use((c) =>
			c.run(sql`UPDATE image_job SET contract=${JSON.stringify(stored)} WHERE id=${id}`),
		);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			inputUnverified: true,
			retryable: false,
			canRefresh: true,
		});
		expect(await runtime.autoSave.retry(id)).toBeFalse();
		expect((await runtime.jobs.list())[0].library).toBe("removed");
	},
);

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

for (const request of [
	frameRequest(flash, start),
	pairedFlash,
	frameRequest(standard, start),
	pairedStandard,
	fastStart,
	frameRequest(fast, pair),
]) {
	const { model: id, operation } = request.draft;
	const isFlash = id === flash;
	const limit = isFlash ? 30 : 15;
	const rates = frameRates[id];
	const paired = operation === pair;
	const wire = [
		{ role: "first_frame", url: isFlash ? firstUrl : secureFirst },
		...(paired ? [{ role: "last_frame", url: lastUrl }] : []),
	];
	const labels = [
		"Starting frame · start.example.com",
		...(paired ? ["Ending frame · end.example.com"] : []),
	];

	test(`${id} ${operation} cannot claim a row withdrawn while checking the price`, async () => {
		const rows = { ...derivedVideoRows };
		let withdraw = false;
		runtime = await open(rows, price, () => {
			if (withdraw) rows.row = () => undefined;
		});
		const { click } = await review(runtime, request);
		withdraw = true;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(await runtime.jobs.list()).toHaveLength(0);
		expect(requests).toEqual([]);
	});

	test.each([
		["720p", rates["720p"], {}],
		["480p", rates["480p"], { duration: limit, generate_audio: false, watermark: true, seed: 0 }],
	] as const)(
		`${id} ${operation} %s binds the exact quote, links and approval to one POST`,
		async (resolution, usd, settings) => {
			const options = { ...request.draft.options, resolution, ...settings };
			const draft = { ...request.draft, options };
			runtime = await open(derivedVideoRows, pricedFrames);
			const { reviewed, click } = await review(runtime, { ...request, draft });
			// Keep the maximum-length 480p POST. Compare each tier's five-second quote
			// with one endpoint of the range, changing only the duration.
			let priced = reviewed;
			if (!isFlash) {
				const changed = { ...options, duration: options.duration === 5 ? 4 : 5 };
				const { reviewed: other } = await review(runtime, {
					...request,
					draft: { ...draft, options: changed },
				});
				const unpriced = options.duration === 5 ? other : reviewed;
				if (options.duration !== 5) priced = other;
				expect(unpriced).toMatchObject({
					requiresConsent: true,
					acceptUnknown: false,
					blockers: [],
					quote: { status: "unknown", reason: "rate-unavailable" },
				});
				expect(unpriced.quote).not.toHaveProperty("advertisedUnitRate");
				expect(
					await runtime.queue.submit("owner", {
						...click,
						draft: { ...click.draft, options: changed },
					}),
				).toEqual({ error: "invalid" });
			}
			expect(priced).toMatchObject({
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: false,
				blockers: [],
				frames: labels,
				quote: {
					status: "unknown",
					reason: "token-usage-unknown",
					advertisedUnitRate: {
						usd,
						unit: "million-total-tokens",
						source: { url: `https://toapis.com/model-guide/${id}` },
					},
				},
			});
			expect(reviewed).not.toHaveProperty("requiresTerms");
			expect(reviewed.wording.acceptance).toBe(
				"I accept the unknown price and Gallery Save limitations.",
			);
			expect(reviewed.wording.save).toContain(`up to ${limit} seconds`);
			if (isFlash) expect(reviewed.wording.output).toBe(unstatedCountDisclosure);
			else {
				expect(reviewed.wording.output).toContain(unstatedCountDisclosure);
				expect(reviewed.wording.output).toContain("Jobs keeps no result links");
				expect(reviewed.wording.samePath).toContain(
					"Seedance 2 Standard with starting and ending frames",
				);
				expect(reviewed.wording.samePath.includes("not tested individually")).toBe(
					id !== standard || !paired,
				);
				expect(reviewed.wording.samePath).toContain(
					"2026-12-09 (8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950)",
				);
				const scalars = reviewed.wording.scalarOptions?.join(" ");
				expect(scalars).toContain(
					`${options.duration} seconds · 24 fps · Audio ${options.generate_audio ? "on" : "off"}.`,
				);
				expect(scalars).toContain(resolution === "720p" ? "Seed unset." : "Seed 0 selected.");
				expect(scalars).toContain(resolution === "720p" ? "Watermark unset." : "Watermark is on.");
				expect(reviewed.wording.price).toMatch(/deposit.*actual/i);
				expect(reviewed.wording.selection).toBe(`Selected output · ${resolution} · 16:9`);
				expect(reviewed.wording.framing).toMatch(/signed query.*2:5.*5:2/);
				expect(reviewed.wording.routing).toContain("20 minutes per round");
			}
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
			if (!("jobId" in claim)) throw new Error("Missing frame claim.");
			expect(posts).toEqual([
				{
					model: id,
					prompt,
					...options,
					...(isFlash && {
						video_operation: "generate",
						aspect_ratio: "adaptive",
						output_format: "mp4",
					}),
					return_last_frame: false,
					disable_nsfw: false,
					image_with_roles: wire,
					client_business_id: `siluet-${claim.jobId}`,
				},
			]);
			expect(requests).toEqual([`POST ${endpoint}`]);
			expect(transfers).toBe(0);
			const job = await db.use((c) =>
				c.get<{
					quote: string;
					save_seconds: number;
					accepted_unknown: number;
					video_terms: string;
				}>(sql`SELECT * FROM image_job WHERE id=${claim.jobId}`),
			);
			expect(job).toMatchObject({ save_seconds: limit, accepted_unknown: 1 });
			expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
				expect.arrayContaining([
					reviewed.wording.output,
					reviewed.wording.save,
					reviewed.wording.price,
					reviewed.wording.samePath,
					seedreamEligibilityNote,
				]),
			);
			expect(JSON.parse(job?.quote ?? "null")).toEqual(reviewed.quote);
			expect(JSON.stringify(job)).not.toMatch(/flash-first|flash-last|start\.example|end\.example/);
		},
	);

	test(`${id} ${operation} needs approval without a rate and rechecks access at claim`, async () => {
		const row = derivedVideoRows.row(request.operationKey);
		if (!row) throw new Error("Missing frame row.");
		expect(createDerivedVideoDraft(row).options).toEqual(request.draft.options);
		runtime = await open(derivedVideoRows, framePrice(id));
		const { reviewed, click } = await review(runtime, request);
		expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
		expect(reviewed.quote).not.toHaveProperty("advertisedUnitRate");
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		await runtime.close();
		runtime = await open(derivedVideoRows, pricedFrames);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { acceptUnknown: false, quote: { advertisedUnitRate: { usd: rates["720p"] } } },
		});
		const fresh = await review(runtime, request);
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await runtime.queue.submit("owner", fresh.click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
		expect(transfers).toBe(0);
	});
}

test.each([standardText, pairedStandard])(
	"Seedance 2 needs fresh approval when the five-second rate expires before Queue",
	async (request) => {
		now = Date.parse(toapisSnapshot.observedAt) + pricingMaxAgeMs - 1;
		await db.use((c) =>
			c.run(sql`UPDATE provider_inventory SET checked_at=${now} WHERE scope='video'`),
		);
		runtime = await open(derivedVideoRows, pricedFrames);
		const { reviewed, click } = await review(runtime, request);
		expect(reviewed.quote).toHaveProperty("advertisedUnitRate");
		now++;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: {
				requiresConsent: true,
				acceptUnknown: false,
				blockers: [],
				quote: { status: "unknown", reason: "expired-feed" },
			},
		});
		expect(requests).toEqual([]);
		expect(await runtime.jobs.list()).toEqual([]);
	},
);

test("Seedance 2 refuses insecure and repeated frame links before any transfer", async () => {
	runtime = await open();
	for (const [request, frames] of [
		[pairedStandard, [firstUrl, lastUrl]],
		[pairedStandard, [secureFirst, lastUrl.replace("https:", "http:")]],
		[pairedStandard, [secureFirst, ` ${secureFirst} `]],
		[fastStart, [firstUrl]],
	] as const) {
		const input = parseDerivedVideoRequest(
			{ ...request, draft: { ...request.draft, frames } },
			"review",
		);
		expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	}
	expect(requests).toEqual([]);
	expect(transfers).toBe(0);
});

const output = { url: resultUrl, format: "mp4" };
const withBackup = () => finished(false, [{ ...output, fallback_url: backupUrl }]);
const frameBilling = { status: "settled", credits: "12.5", usd: "0.125", totalTokens: 721 };
const twoClips = ["two clips", [output, { ...output, url: backupUrl }]] as const;
const invalidFrameResults = [
	["an empty result", []],
	twoClips,
	["one clip plus an invalid item", [output, null]],
	["an input role", [{ ...output, role: "first_frame" }]],
	["a failed item", [{ ...output, status: "failed" }]],
	["a conflicting task", [{ ...output, task_id: "other" }]],
	["a different format", [{ ...output, format: "mov" }]],
] as const;
for (const [label, draft, seconds] of [
	["Standard text", standardText, 16],
	["Ext images", nineReferences, 16],
	["2.5 Ext images", extReferences, 31],
	["Flash paired-frame generation", pairedFlash, 31],
	["Seedance 2 Standard paired-frame generation", pairedStandard, 16],
	["Seedance 2 Fast starting-frame generation", fastStart, 16],
] as const) {
	const cases =
		draft === fastStart || draft === nineReferences
			? [twoClips]
			: draft === extReferences
				? ([
						...invalidFrameResults,
						["an input echo", [{ url: extReferences.draft.references[10].split("#")[0] }]],
						["a last frame", [{ ...output, last_frame_url: backupUrl }]],
						["a backup frame", [{ ...output, fallback_last_frame_url: backupUrl }]],
						["a conflicting file type", [{ ...output, file_type: "image" }]],
					] as const)
				: invalidFrameResults;
	test.each(cases)(`${label} holds %s before any media read`, async (_, items) => {
		const api = await queueOnce(draft);
		now += 10_000;
		status = () => finished(false, [...items]);
		await api.jobs.refresh(api.id);
		await settle(api);
		expect(transfers).toBe(0);
		expect(posts).toHaveLength(1);
		const [job] = await api.jobs.list();
		if (
			items.length !== 1 ||
			(draft === extReferences &&
				!items.some((item) => item && "format" in item && item.format === "mov"))
		) {
			const links = await db.use((c) =>
				c.all(sql`SELECT * FROM job_result_link WHERE job_id=${api.id}`),
			);
			expect(links).toHaveLength(0);
			expect(await createGallery(db).list()).toHaveLength(0);
		}
		if (items.some((item) => item && "task_id" in item))
			expect(job).toHaveProperty("state", "waiting");
		else
			expect(job).toMatchObject({
				state: "completed",
				library: "unsupported",
				billing: frameBilling,
			});
	});

	const edge = retimeClip(h264Aac(), seconds, 2);
	test(`${label} saves the ${seconds}-second backup after an inaccessible primary`, async () => {
		media = () => new Response(null, { status: 404 });
		backup = () => {
			expect(transfers).toBe(2);
			return new Response(edge);
		};
		const api = await queueOnce(draft);
		now += 10_000;
		status = withBackup;
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
			billing: frameBilling,
		});
		expect(transfers).toBe(2);
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		const saved = await createGallery(db).openVideo(api.id);
		if (!saved) throw new Error("Missing frame backup.");
		try {
			expect(await saved.handle.readFile()).toEqual(edge);
		} finally {
			await saved.handle.close();
		}
	});

	test(`${label} keeps both encrypted links after restart when the billed clip is one tick too long`, async () => {
		const edit = "moov/trak#0/edts/elst";
		media = () => new Response(setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1));
		const api = await queueOnce(draft);
		now += 10_000;
		status = withBackup;
		await api.jobs.refresh(api.id);
		await settle(api);
		const reopened = await restart();
		expect((await reopened.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "unsupported",
			billing: frameBilling,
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
}

const lifecycle = [
	["Standard text", standardText],
	["Ext", extRequest],
	["2.5 Ext references", extReferences],
	["Flash paired-frame generation", pairedFlash],
	["Seedance 2 Standard paired-frame generation", pairedStandard],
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

const assetError = {
	code: "invalid_private_assets",
	type: "invalid_request_error",
	message: `Reviewer saw ${secureFirst} and ${lastUrl}`,
};

test("Seedance 2 confirms an asset refusal only without task attributes", async () => {
	submit = () => Response.json({ error: assetError }, { status: 400 });
	const { jobs, queue, id, click } = await queueOnce(pairedStandard);
	const [job] = await jobs.list();
	expect(job).toMatchObject({
		state: "rejected",
		taskId: null,
		canLookup: false,
		retryable: false,
	});
	expect(job.message).toContain("refused a frame before creating a task");
	expect(JSON.stringify(job)).not.toMatch(/Reviewer saw|flash-first|flash-last/);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(requests).toEqual([`POST ${endpoint}`]);
	expect(transfers).toBe(0);
});

test("Seedance 2 drops unverified failure details while keeping reported billing", async () => {
	const { jobs, id } = await queueOnce(pairedStandard);
	status = () =>
		Response.json({
			...envelope(),
			status: "failed",
			error: {
				code: "reviewer_code",
				reason: "reference_media_unreadable",
				message: assetError.message,
			},
			billing: { status: "pending" },
		});
	now += 10_000;
	await jobs.refresh(id);
	const [job] = await jobs.list();
	expect(job).toMatchObject({
		state: "failed",
		message: "The provider reported that the job failed.",
		billing: { status: "pending" },
	});
	const stored = await db.use((c) => c.get(sql`SELECT * FROM image_job WHERE id=${id}`));
	expect(JSON.stringify([job, stored])).not.toMatch(
		/Reviewer saw|reviewer_code|reference_media_unreadable|flash-first|flash-last/,
	);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	expect(transfers).toBe(0);
});

// 3. Uncertain submission.
const duplicateId = () =>
	new Response(JSON.stringify({ ...envelope(), status: "queued" }).replace("{", '{"id":"other",'));
test.each([
	["Standard text duplicate ID", standardText, duplicateId],
	["Fast text duplicate ID", fastText, duplicateId],
	[
		"Standard text asset error",
		standardText,
		() => Response.json({ error: assetError }, { status: 400 }),
	],
	["Ext reference duplicate ID", extReferences, duplicateId],
	["Ext lost reply", extRequest, () => new Response(null, { status: 502 })],
	["Flash duplicate ID", pairedFlash, duplicateId],
	["Seedance 2 Standard duplicate ID", pairedStandard, duplicateId],
	["Seedance 2 Fast duplicate ID", fastStart, duplicateId],
	[
		"Seedance 2 Standard wrong model",
		pairedStandard,
		() => Response.json({ ...envelope(), model: fast, status: "queued" }),
	],
	[
		"Seedance 2 Fast wrong object",
		fastStart,
		() => Response.json({ ...envelope(), object: "video.task", status: "queued" }),
	],
	[
		"Seedance 2 asset refusal with a task",
		pairedStandard,
		() => Response.json({ ...envelope(), error: assetError }, { status: 400 }),
	],
] as const)("%s recovers only by business ID", async (_, draft, reply) => {
	submit = reply;
	const { jobs, id, click } = await queueOnce(draft);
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
			model: model === standard ? fast : model === fast ? standard : "seedance-2-5",
			client_business_id: business,
			status: "queued",
		});
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown" });
	if (draft === extReferences || draft === fastText || draft === standardText) {
		status = () =>
			new Response(
				JSON.stringify({ ...envelope(), client_business_id: business, status: "queued" }).replace(
					'{"id":',
					'{"client_business_id":"wrong","id":',
				),
			);
		now += 5000;
		await jobs.lookup(id);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown" });
		status = () =>
			Response.json({
				...envelope(),
				client_business_id: business,
				status: "completed",
				result: { type: "video", data: [output] },
			});
		now += 5000;
		await jobs.lookup(id);
		if (!runtime) throw Error("Missing runtime");
		await settle(runtime);
		expect((await jobs.list())[0]).toMatchObject({ state: "completed", taskId, library: "saved" });
		expect(reads).toEqual([business, business, business, business]);
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
		return;
	}
	status = () => Response.json({ ...envelope(), client_business_id: business, status: "queued" });
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	const reopened = await restart();
	expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
	expect((await reopened.jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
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
test.each([
	...lifecycle,
	[
		"Standard text with web search",
		textRequest(standard, { ...standardText.draft.options, tools: "web_search" }),
	],
] as const)("%s replays after restart without its key or row", async (_, draft) => {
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
		if (scalar)
			expect(reviewed.wording.scalarOptions?.slice(0, scalar.length + 1)).toEqual([
				...scalar,
				"Web search omitted.",
			]);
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

const smartTextCases = [
	[flash, flashRequest],
	[fast, fastText],
	[standard, standardText],
] as const;
for (const [id, base] of smartTextCases) {
	test(`${id} text accepts exact Smart duration but refuses fractions rounded to it`, async () => {
		const draft = textRequest(id, { ...base.draft.options, duration: -1 });
		async function parse(literal: string) {
			const body = JSON.stringify(draft).replace('"duration":-1', `"duration":${literal}`);
			const request = new Request("https://studio.test/video/review", { method: "POST", body });
			return parseDerivedVideoRequest(await readDraft(request, "video"), "review");
		}
		expect(await parse("-10e-1")).toMatchObject({ draft: { options: { duration: -1 } } });
		expect(await parse("-1.00000000000000001")).toBeNull();
	});

	test.each([
		["16:9", -1],
		["adaptive", 5],
		["adaptive", -1],
	] as const)(
		`${id} text %s at duration %i binds its offered tiers with or without search`,
		async (aspect_ratio, duration) => {
			runtime = await open(derivedVideoRows, pricedFrames);
			const expected: string[] = [];
			for (const [resolution, rate] of Object.entries(frameRates[id])) {
				if (resolution === "1080p" && aspect_ratio === "adaptive") continue;
				now += 1000; // Each tier gets a fresh ToAPIs submission window.
				for (const search of [false, true]) {
					const draft = textRequest(id, {
						...base.draft.options,
						resolution,
						duration,
						aspect_ratio,
						...(search && { tools: "web_search" }),
					});
					const { reviewed, click } = await review(runtime, draft);
					expect(reviewed).toMatchObject({
						requiresConsent: true,
						...(id !== flash && { requiresTerms: true, acceptTerms: false }),
						acceptUnknown: false,
						quote: { status: "unknown" },
						preview: { duration, aspect_ratio },
					});
					if (id !== flash && duration === 5 && !search)
						expect(reviewed.quote).toMatchObject({
							advertisedUnitRate: { usd: rate },
						});
					else expect(reviewed.quote).not.toHaveProperty("advertisedUnitRate");
					if (aspect_ratio === "adaptive") {
						expect(reviewed.wording.framing).toMatch(
							/Siluet infers from BytePlus.*prompt.*ToAPIs.*guarantee/,
						);
						expect(reviewed.wording.framing).toMatch(
							resolution === "480p"
								? /480p.*992 px.*428,544 pixels/
								: /720p.*1,470 px.*927,408 pixels/,
						);
					} else if (id === flash) expect(reviewed.wording.framing).toBeNull();
					else expect(reviewed.wording.framing).toContain("BytePlus sizes");
					if (duration === -1) {
						expect(reviewed.wording.price).toMatch(
							id !== flash
								? /Smart.*BytePlus.*4–15.*15 seconds.*10%.*actual token/
								: /Smart.*BytePlus.*4–30.*30 seconds.*10%.*actual token/,
						);
						if (id !== flash) {
							expect(reviewed.wording.save).toContain(
								"upstream model's documented maximum for this mode, unverified on this route",
							);
							expect(reviewed.wording.scalarOptions?.join(" ")).toContain(
								"Smart duration · 24 fps · Audio",
							);
						}
					}
					expect(reviewed.wording.price?.includes("No web search rate") ?? false).toBe(search);
					const claim = await runtime.queue.submit("owner", click);
					if (!("jobId" in claim) || !claim.jobId) throw Error(JSON.stringify(claim));
					expect((await jobRow(db, claim.jobId))?.save_seconds).toBe(id === flash ? 30 : 15);
					expect(await runtime.queue.submit("owner", click)).toEqual(claim);
					expected.push(
						JSON.stringify({
							duration,
							resolution,
							aspect_ratio,
							generate_audio: id !== fast,
							...(id === fast && { seed: 0 }),
							...(id !== standard && { watermark: false }),
							...(search && { tools: [{ type: "web_search" }] }),
							...(id === flash
								? { output_format: "mp4", return_last_frame: false, disable_nsfw: false }
								: { disable_nsfw: false, return_last_frame: false }),
							model: id,
							prompt,
							client_business_id: `siluet-${claim.jobId}`,
						}),
					);
				}
			}
			expect(rawPosts).toEqual(expected);
		},
	);
}

test("Flash text Smart cannot reuse fixed-duration consent or queue after access withdrawal", async () => {
	runtime = await open();
	const fixed = await review(runtime, flashRequest);
	const { click } = await review(
		runtime,
		textRequest(flash, { ...flashRequest.draft.options, duration: -1 }),
	);
	for (const invalid of [
		{ ...click, acceptUnknown: false },
		{ ...click, token: fixed.click.token },
	])
		expect(await runtime.queue.submit("owner", invalid)).toEqual({ error: "invalid" });
	await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(requests).toEqual([]);
});

test.each(smartTextCases)(
	"%s text Adaptive rejects changed terms and survives withdrawal only for claimed replay",
	async (id, base) => {
		const options = { ...base.draft.options, resolution: "720p" };
		const current = derivedVideoRows.row(key(id));
		if (!current) throw Error("Missing Seedance text");
		const rows = { ...derivedVideoRows };
		runtime = await open(rows);
		const draft = textRequest(id, { ...options, aspect_ratio: "adaptive" });
		const { click } = await review(runtime, draft);
		const fixed = await review(runtime, textRequest(id, options));
		for (const invalid of [
			{ ...click, token: fixed.click.token },
			{ ...click, draft: fixed.click.draft },
		])
			expect(await runtime.queue.submit("owner", invalid)).toEqual({ error: "invalid" });
		const claimed = await runtime.queue.submit("owner", click);
		expect(claimed).toHaveProperty("jobId");
		const unused = await review(runtime, draft);
		for (const patch of [
			{ adaptiveLimits: undefined },
			{ adaptiveLimits: { "720p": { edge: 992, area: 428_544 } } },
			{ smartDuration: undefined },
		]) {
			rows.row = () => ({ ...current, ...patch });
			expect(await runtime.queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		}
		const reopened = await restart();
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await reopened.queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		expect(await reopened.queue.submit("owner", click)).toEqual(claimed);
		expect(posts).toHaveLength(1);
	},
);

for (const [id, base, contract] of [
	[fast, fastText, "a29f110da67e67b0d2a1e2a0151af0d548092ae2c25af06deb0850e8bd51f82a"],
	[standard, standardText, "c429be02898e5b7e57cf189ce01dc523c4f854b6a7946a3acd1f867d1589b5a3"],
] as const) {
	test(`${id} text replays a fixed-only claim after restart and inventory withdrawal`, async () => {
		const current = derivedVideoRows.row(key(id));
		if (!current?.cells || !("smartDuration" in current) || !("adaptiveLimits" in current))
			throw Error("Missing current Seedance text evidence.");
		const { smartDuration: _, adaptiveLimits: _limits, contract: _pin, ...fixed } = current;
		const heldAuto = (resolution: string) => ({
			cell: { resolution, aspect_ratio: "adaptive" },
			state: "unknown" as const,
			question: 11,
			reason: "Adaptive has no documented output frame bound",
		});
		const definition = {
			...fixed,
			fields: fixed.fields.map((field) =>
				field.wire === "duration"
					? ({ wire: "duration", kind: "integer", min: 4, max: 15, preselect: 5 } as const)
					: field.wire === "aspect_ratio"
						? { ...field, values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] }
						: field,
			),
			cells: {
				...current.cells,
				offered: current.cells.offered.filter((cell) => cell.aspect_ratio !== "adaptive"),
				held: [
					heldAuto("480p"),
					heldAuto("720p"),
					...current.cells.held.map((hold) =>
						hold.cell.resolution === "1080p" && hold.cell.aspect_ratio === "adaptive"
							? heldAuto("1080p")
							: hold,
					),
				],
			},
		};
		expect(contractDigest(definition)).toBe(contract);
		const previous = { ...definition, contract };
		using priorPin = spyOn(seedanceText, "seedance2TextEvidenceProblem").mockReturnValue(null);
		runtime = await open({ ...derivedVideoRows, row: () => previous });
		const { click } = await review(runtime, base);
		const unused = await review(runtime, base);
		const claim = await runtime.queue.submit("owner", click);
		expect(claim).toHaveProperty("jobId");
		priorPin.mockRestore();
		const reopened = await restart();
		expect(await reopened.queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await reopened.queue.submit("owner", click)).toEqual(claim);
		expect(posts).toHaveLength(1);
	});
}

test.each(["December 9", "Smart"] as const)(
	"Flash text reconciles a claim from the %s pin and refreshes unused Reviews",
	async (version) => {
		const current = derivedVideoRows.row(key(flash));
		if (!current?.countNote || !("smartDuration" in current) || !("adaptiveLimits" in current))
			throw new Error("Missing current Flash text evidence.");
		const { adaptiveLimits: _, ...smart } = current;
		const fields = current.fields.map((field) =>
			field.wire === "aspect_ratio"
				? { ...field, values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] }
				: field,
		);
		const { smartDuration: _duration, ...legacy } = smart;
		// The text descriptor and count note at 6377c93, before the December 11 re-pin.
		const sha256 = "0c09093c8d22bb895e06a7a73de17c4d56983785c2cefbd1ed9c8ede4da61b55";
		const previous =
			version === "Smart"
				? {
						...smart,
						fields,
						contract: "fcf710eb89ae2db72d090fca7600b30a57a9264f2ec0210609399c864b540396",
					}
				: {
						...legacy,
						fields: [
							{ wire: "duration", kind: "integer", min: 4, max: 30, preselect: 5 } as const,
							...fields.filter(({ wire }) => wire !== "tools" && wire !== "duration"),
						],
						recorded: current.recorded?.toSpliced(5, 0, {
							wire: "tools",
							type: "array",
							values: [[{ type: "web_search" }]],
							reason: "held",
							line: 120,
							quote: 'The supported value is `[{ "type": "web_search" }]`.',
						}),
						page: { accessed: "2026-12-09", sha256 },
						basis: sha256,
						countNote: { ...current.countNote, page: sha256 },
						contract: "9e7e4cd19f8370c3f5ea2cbe325f3450e3dbacc767a3e724736dbe9cd6832156",
					};
		const { contract, ...definition } = previous;
		expect(contractDigest(definition)).toBe(contract);
		// Simulate the former approval only while issuing its historical claim.
		using priorPin = spyOn(seedanceText, "seedance2TextEvidenceProblem").mockReturnValue(null);
		runtime = await open({ ...derivedVideoRows, row: () => previous });
		const request =
			version === "Smart"
				? textRequest(flash, { ...flashRequest.draft.options, duration: -1 })
				: flashRequest;
		const { click } = await review(runtime, request);
		const unused = await review(runtime, request);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim) || !claim.jobId) throw new Error("Missing prior Flash text claim.");
		const id = claim.jobId;
		priorPin.mockRestore();
		expect(seedanceText.seedance2TextEvidenceProblem(previous)).toBeTruthy();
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
	},
);

test("2.5 flash accepts only its own model in the acknowledgement", async () => {
	submit = () => Response.json({ ...envelope(), model: "seedance-2-5", status: "queued" });
	const { jobs } = await queueOnce(flashRequest);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	expect(posts).toHaveLength(1);
});

test.each([
	["Auto", { aspect_ratio: "auto" }],
	["unknown ratio", { aspect_ratio: "2:1" }],
	["missing ratio", { aspect_ratio: undefined }],
	["zero seconds", { duration: 0 }],
	["string Smart", { duration: "-1" }],
	["fractional seconds", { duration: 4.5 }],
	["missing duration", { duration: undefined }],
	["MOV", { output_format: "mov" }],
	["the last frame", { return_last_frame: true }],
	["31 seconds", { duration: 31 }],
	["1080p", { resolution: "1080p" }],
	["a null watermark", { watermark: null }],
	["an empty seed", { seed: "" }],
	["a fractional seed", { seed: 1.5 }],
	["a seed past 2^32-1", { seed: 4_294_967_296 }],
	["unknown tools", { tools: "other" }],
])("2.5 flash refuses %s with zero POSTs", async (_, options) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		JSON.parse(JSON.stringify(textRequest(flash, { ...flashRequest.draft.options, ...options }))),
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

test("Ext keeps the issued limit across withdrawal and restoration of the many-image evidence", async () => {
	const source = inventory.text.find((row) => row.model === "happywan");
	if (!source || !("sha256" in source)) throw Error("Missing HappyWan evidence");
	const original = source.sha256;
	const composerLimit = () => {
		const { toapisVideoComposer } = prepareVideoComposer(videoQueue, null);
		return expandToapisVideoComposerRows(toapisVideoComposer).find(
			({ key }) => key.model === ext25 && key.operation === "image-reference-to-video",
		)?.references?.max;
	};
	const withdraw = () => {
		source.sha256 = "0".repeat(64);
	};
	const restore = () => {
		source.sha256 = original;
	};
	try {
		let change: (() => void) | undefined;
		runtime = await open(derivedVideoRows, price, () => change?.());
		const full = referenceRequest(ext25, 30);
		const ten = referenceRequest(ext25, 10);
		const { click: old } = await review(runtime, full);
		const { click: unused } = await review(runtime, ten);
		const first = await runtime.queue.submit("owner", old);
		if (!("jobId" in first)) throw Error("Expected full claim");
		change = withdraw;
		expect(await runtime.queue.submit("owner", unused)).toMatchObject({ error: "stale" });
		expect(await runtime.queue.submit("owner", old)).toEqual(first);
		expect(toapisVideoQueueRowFor(full.operationKey)?.references?.max).toBe(10);
		expect(composerLimit()).toBe(10);
		expect(toapisVideoQueueRowFor(nineReferences.operationKey)?.references?.max).toBe(9);
		const input = parseDerivedVideoRequest(full, "review");
		if (!input) throw Error("Replay reader must still recognize this draft.");
		expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
		now += 10_000;
		status = () => finished();
		await runtime.jobs.refresh(first.jobId);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({ library: "saved" });
		const { click: capped } = await review(runtime, ten);
		const second = await runtime.queue.submit("owner", capped);
		if (!("jobId" in second)) throw Error(JSON.stringify(second));
		expect(JSON.parse((await jobRow(db, second.jobId))?.contract ?? "{}").referenceLimit).toBe(10);
		change = undefined;
		restore();
		const restarted = await restart();
		expect(toapisVideoQueueRowFor(full.operationKey)?.references?.max).toBe(30);
		expect(composerLimit()).toBe(30);
		expect(await restarted.queue.submit("owner", capped)).toEqual(second);
		expect(await restarted.queue.submit("owner", old)).toEqual(first);
		expect(posts).toHaveLength(2);
	} finally {
		restore();
	}
});

test("Ext checks cached Save redirects against image 30 and revokes the chain across restart", async () => {
	const draft = referenceRequest(ext25, 30);
	const api = await queueOnce(draft);
	status = () => finished();
	media = () => new Response(null, { status: 404 });
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	const disclose = () =>
		db.use((c) =>
			c.transaction((tx) =>
				resultLinkStore(db, () => now).disclose(tx, api.id, { position: 1, role: "primary" }),
			),
		);
	expect((await disclose())?.url).toBe(resultUrl);
	media = () => Response.redirect(draft.draft.references[29].replace("#ref", "#other"));
	now += 30_000;
	api.autoSave.start();
	await settle(api);
	expect(transfers).toBe(2);
	expect(reads).toEqual([taskId]);
	expect(await disclose()).toBeFalsy();
	const reopened = await restart();
	now += 10_000;
	await reopened.jobs.refresh(api.id);
	expect(await disclose()).toBeFalsy();
	expect(await createGallery(db).list()).toHaveLength(0);
	expect(transfers).toBe(2);
});

test.each(["imageInput", "references", "rowDigest", "referenceLimit"])(
	"Ext damage to %s preserves the charge and blocks Jobs and Save",
	async (field) => {
		const api = await queueOnce(referenceRequest(ext25, 10));
		const contract = JSON.parse((await jobRow(db, api.id))?.contract ?? "{}");
		if (field === "imageInput") contract.imageInput.tags.reverse();
		if (field === "references") delete contract.references;
		if (field === "rowDigest") contract.rowDigest = "0".repeat(64);
		if (field === "referenceLimit") contract.referenceLimit = 10;
		await db.use((c) =>
			c.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${api.id}`),
		);
		status = withBackup;
		now += 10_000;
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "unsupported",
			billing: frameBilling,
		});
		expect(transfers).toBe(0);
		expect(
			await db.use((c) => c.all(sql`SELECT * FROM job_result_link WHERE job_id=${api.id}`)),
		).toHaveLength(0);
	},
);

for (const [request, settings, usd] of [
	[
		standardText,
		{ duration: 5, resolution: "1080p", aspect_ratio: "16:9", generate_audio: true },
		"3.95",
	],
	[
		fastText,
		{
			duration: 5,
			resolution: "720p",
			aspect_ratio: "9:16",
			generate_audio: false,
			seed: 0,
			watermark: false,
		},
		"4.75",
	],
] as const) {
	const id = request.operationKey.model;
	test(`${id} text binds two approvals and saves one charged video`, async () => {
		runtime = await open(derivedVideoRows, pricedFrames);
		const { click, reviewed } = await review(runtime, request);
		expect(reviewed).toMatchObject({
			blockers: [],
			requiresConsent: true,
			requiresTerms: true,
			acceptUnknown: false,
			acceptTerms: false,
			quote: { status: "unknown", advertisedUnitRate: { usd } },
			preview: { prompt: "[Prompt hidden]" },
		});
		expect(JSON.stringify(reviewed)).not.toContain(prompt);
		expect(reviewed.wording.output).toContain("Jobs keeps no result links");
		expect(reviewed.wording.framing).toContain("BytePlus");
		expect(reviewed.wording.samePath).toContain("Seedance 2 Standard");
		if (id === fast) expect(reviewed.wording.samePath).toContain("not tested individually");
		expect(JSON.stringify(reviewed.wording)).not.toMatch(/likeness|asset review/i);
		for (const change of [
			{ acceptTerms: false },
			{ acceptUnknown: false },
			{ draft: { ...click.draft, options: { ...settings, duration: 6 } } },
		])
			expect(await runtime.queue.submit("owner", { ...click, ...change })).toEqual({
				error: "invalid",
			});
		expect(requests).toEqual([]);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw Error(JSON.stringify(claim));
		expect(posts).toEqual([
			{
				model: id,
				prompt,
				...settings,
				disable_nsfw: false,
				return_last_frame: false,
				client_business_id: `siluet-${claim.jobId}`,
			},
		]);
		const row = await jobRow(db, claim.jobId);
		expect(row?.save_seconds).toBe(15);
		expect(JSON.parse(row?.contract ?? "{}")).toMatchObject({ operationKey: key(id) });
		status = () => finished(false, [{ url: resultUrl, last_frame_url: backupUrl }]);
		now += 10000;
		await runtime.jobs.refresh(claim.jobId);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			library: "saved",
			billing: frameBilling,
		});
		expect(transfers).toBe(1);
	});
	test(`${id} text checks access and current evidence after pricing`, async () => {
		const rows = { ...derivedVideoRows };
		let withdraw = false;
		runtime = await open(rows, pricedFrames, () => {
			if (withdraw) rows.row = () => undefined;
		});
		const { click } = await review(runtime, request);
		const second = await review(runtime, request);
		withdraw = true;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		const input = parseDerivedVideoRequest(request, "review");
		if (!input) throw Error("Missing text draft");
		rows.row = derivedVideoRows.row;
		expect(await runtime.queue.review("owner", input)).toMatchObject({ error: "invalid" });
		rows.row = derivedVideoRows.row;
		withdraw = false;
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await runtime.queue.submit("owner", second.click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	});
}

test("Seedance 2 text rejects media, forged options and extra attempts before transfer", async () => {
	runtime = await open();
	const { click } = await review(runtime, standardText);
	const { draft } = standardText;
	const approval = { token: click.token, acceptTerms: true, acceptUnknown: true };
	for (const change of [
		{ count: 2 },
		{ retryLimit: 1 },
		{ client_business_id: "mine" },
		{ draft: { ...draft, frames: [] } },
		{ draft: { ...draft, references: [] } },
		{ draft: { ...draft, options: { ...draft.options, image_with_roles: [] } } },
	]) {
		const request = { ...standardText, ...change };
		expect(parseDerivedVideoRequest(request, "review")).toBeNull();
		expect(parseDerivedVideoRequest({ ...request, ...approval }, "submit")).toBeNull();
	}
	for (const extra of [
		{ aspect_ratio: "4:3" },
		{ aspect_ratio: "adaptive" },
		{ aspect_ratio: "adaptive", duration: -1 },
		{ n: 1 },
		{ disable_nsfw: true },
	]) {
		const request = {
			...standardText,
			draft: { ...draft, options: { ...draft.options, ...extra } },
		};
		const input = parseDerivedVideoRequest(request, "review");
		const claim = parseDerivedVideoRequest({ ...request, ...approval }, "submit");
		if (!input || !claim) throw Error("Expected scalar options to reach Queue validation.");
		expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
		expect(await runtime.queue.submit("owner", claim)).toEqual({ error: "invalid" });
	}
	expect(requests).toEqual([]);
	expect(transfers).toBe(0);
});

test("Fast text lets Refresh settle an unsupported multi-clip task without selecting a link", async () => {
	const api = await queueOnce(fastText);
	now += 10000;
	status = () =>
		Response.json({
			...envelope(),
			status: "completed",
			billing: { status: "pending" },
			result: { type: "video", data: [output, { ...output, model: standard }] },
		});
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "pending" },
	});
	status = () => finished(false, [output, { ...output, task_id: "other" }]);
	now += 15000;
	await api.jobs.refresh(api.id);
	expect((await api.jobs.list())[0]).toMatchObject({
		library: "unsupported",
		billing: frameBilling,
	});
	expect(
		await db.use((c) => c.all(sql`SELECT * FROM job_result_link WHERE job_id=${api.id}`)),
	).toHaveLength(0);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
});

test("Standard text cannot use the backup when expiry passes during the primary GET", async () => {
	const api = await queueOnce(standardText);
	now += 10000;
	status = withBackup;
	media = () => {
		now += 1_000_000;
		return new Response(null, { status: 404 });
	};
	backup = clip;
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(transfers).toBe(1);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "expired", billing: frameBilling });
});

test("Standard text rolls back when the descriptor is withdrawn after the job insert", async () => {
	const rows = { ...derivedVideoRows };
	runtime = await open(rows);
	const { click } = await review(runtime, standardText);
	const connection = await db.use(async (tx) => tx);
	const transaction = connection.transaction.bind(connection);
	using _claim = spyOn(connection, "transaction").mockImplementation((work, options) =>
		transaction(async (tx) => {
			const run = tx.run.bind(tx);
			using _write = spyOn(tx, "run").mockImplementation((statement) => {
				rows.row = () => undefined;
				return run(statement);
			});
			return await work(tx);
		}, options),
	);
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await runtime.jobs.list()).toEqual([]);
	expect(requests).toEqual([]);
});

for (const [id, rates] of Object.entries(frameRates)) {
	test(`${id} sends only an explicit web search as one top-level object`, async () => {
		runtime = await open(derivedVideoRows, pricedFrames);
		const expected: string[] = [];
		for (const requested of [false, true]) {
			const settings = {
				duration: 5,
				resolution: "720p",
				aspect_ratio: "16:9",
				generate_audio: true,
				seed: 0,
				watermark: false,
			};
			const { click } = await review(
				runtime,
				textRequest(id, { ...(requested && { tools: "web_search" }), ...settings }),
			);
			const claim = await runtime.queue.submit("owner", click);
			if (!("jobId" in claim)) throw Error(JSON.stringify(claim));
			expected.push(
				JSON.stringify({
					...settings,
					...(requested && { tools: [{ type: "web_search" }] }),
					...(id === flash
						? { output_format: "mp4", return_last_frame: false, disable_nsfw: false }
						: { disable_nsfw: false, return_last_frame: false }),
					model: id,
					prompt,
					client_business_id: `siluet-${claim.jobId}`,
				}),
			);
		}
		expect(rawPosts).toEqual(expected);
	});
	test(`${id} web search binds its disclosure and hides the prompt and ordinary rates`, async () => {
		runtime = await open(derivedVideoRows, pricedFrames);
		for (const [resolution, usd] of Object.entries(rates)) {
			const settings = {
				duration: 5,
				resolution,
				aspect_ratio: "16:9",
				generate_audio: true,
				...(id === flash && { watermark: false }),
			};
			const omitted = await review(runtime, textRequest(id, settings));
			expect(omitted.reviewed.wording.scalarOptions).toContain("Web search omitted.");
			expect(omitted.reviewed.quote).toMatchObject({ status: "unknown" });
			if (id === flash) expect(omitted.reviewed.quote).not.toHaveProperty("advertisedUnitRate");
			else expect(omitted.reviewed.quote).toMatchObject({ advertisedUnitRate: { usd } });
			const { click, reviewed } = await review(
				runtime,
				textRequest(id, { ...settings, tools: "web_search" }),
			);
			expect(reviewed).toMatchObject({
				requiresConsent: true,
				acceptUnknown: false,
				quote: { status: "unknown" },
				preview: { prompt: "[Prompt hidden]", tools: [{ type: "web_search" }] },
			});
			expect(reviewed.quote).not.toHaveProperty("advertisedUnitRate");
			// Only pricing varies by tier. Check disclosure and consent once per model.
			if (resolution !== "720p") continue;
			expect(JSON.stringify(reviewed)).not.toContain(prompt);
			const terms = reviewed.wording.scalarOptions?.join(" ");
			for (const phrase of [
				"Web search requested.",
				"external queries",
				"additional cost",
				"default",
				"MiniMax-Hailuo-02",
				"not tested individually",
				"2026-12-21",
			])
				expect(terms).toContain(phrase);
			const separate = id === standard || id === fast;
			expect(!!reviewed.wording.terms).toBe(separate);
			if (separate)
				expect(await runtime.queue.submit("owner", { ...click, acceptTerms: false })).toEqual({
					error: "invalid",
				});
			for (const attempt of [
				{ ...click, acceptUnknown: false },
				{ ...click, token: omitted.click.token },
				{ ...omitted.click, token: click.token },
			])
				expect(await runtime.queue.submit("owner", attempt)).toEqual({ error: "invalid" });
			expect(requests).toEqual([]);
		}
	});
}
