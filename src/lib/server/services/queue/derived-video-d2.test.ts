// The derived text-to-video D2 fixtures (G7). wan3.0-text-to-video qualifies boolean (`audio`) and optional integer `seed`, and
// wan2.5-text-to-video free text (`negative_prompt`), for the Poyo.ai video family (catalog engine
// spec, "Families and admission", Check 13; D2 "Verification by contract family"). Each D2 case
// runs a derived video Review and a Queue whose body carries the class, through the shipped
// tracking, automatic Save and Gallery. Every provider response is an offline fixture; no live call
// is made.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	type SeedanceFixtureRatio,
	seedanceFixture,
} from "../../../../../tests/fixtures/video/seedance-2-frames";
import { qualifiedSeedance2FixtureRow } from "../../../../../tests/fixtures/video/seedance-2-queue";
import { videoQualifiedClasses } from "../../../shared/media-catalog/eligibility";
import { d4Acknowledgement, d4Disclosure } from "../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import {
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../shared/media-catalog/video-queue";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { historicalSeedanceIssuers } from "../../providers/poyo/text-frame-calibrations";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { contractFrameAllowance } from "./contract";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const start = 1_800_000_000_000;
const credential = "fixture-wan-key";
const taskId = "wan-task-1";
const resultUrl = "https://cdn.example.net/wan-result.mp4?sig=signed-result-sentinel";
const prompt = "A paper boat drifts along a rain-filled gutter";
const keyOf = (model: string) =>
	({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "text-to-video",
	}) as const;
let key = keyOf("wan3.0-text-to-video");
let seedanceRatio: SeedanceFixtureRatio | undefined;
const seedanceQualified = qualifiedSeedance2FixtureRow();
const row = () => {
	const found = seedanceRatio ? seedanceQualified : videoQueueRowFor(key);
	if (!found) throw new Error(`${key.model} does not queue.`);
	return found;
};
const withSeed = { aspect_ratio: "16:9", audio: false, duration: 5, resolution: "720p", seed: 42 };
const { seed: _seed, ...withoutSeed } = withSeed;
// wan2.5 sends an explicit frame and free text under Siluet's 4,000-byte envelope (question 10).
const negative = { aspect_ratio: "1280*720", duration: 5, negative_prompt: "blurry, low contrast" };

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: unknown[];
let reads: number;
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response;

const finished = (credits?: number) =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "video", file_url: resultUrl }],
			...(credits !== undefined && { credits_amount: credits }),
		},
	});
const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	reads++;
	return status();
};
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async () => {
		transfers++;
		return media();
	},
};
const clip = () =>
	new Response(seedanceRatio ? seedanceFixture(seedanceRatio) : h264Aac(), {
		headers: { "content-type": "video/mp4" },
	});

beforeEach(async () => {
	key = keyOf("wan3.0-text-to-video");
	seedanceRatio = undefined;
	now = start;
	posts = [];
	reads = 0;
	transfers = 0;
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = clip;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", credential, now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open({
	projectedSeedance = seedanceQualified,
	seedanceDigests = [seedanceQualified.contract],
}: {
	projectedSeedance?: VideoQueueRow | null;
	seedanceDigests?: readonly string[];
} = {}) {
	const store = providerStore(installation);
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
		...(seedanceRatio && {
			frameAllowanceFor: (job) =>
				contractFrameAllowance(job, historicalSeedanceIssuers(seedanceDigests)),
		}),
	});
	const gallery = createGallery(installation);
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => ({}),
			...(seedanceRatio && {
				rows: {
					...derivedVideoRows,
					row: (key) =>
						key.model === "seedance-2" && key.operation === "text-to-video"
							? (projectedSeedance ?? undefined)
							: derivedVideoRows.row(key),
				},
				frameIssuers: historicalSeedanceIssuers(seedanceDigests),
			}),
		},
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		gallery,
		queue,
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
const request = (options: Record<string, string | number | boolean>, token?: string) => ({
	draft: { ...createDerivedVideoDraft(row(), prompt), options },
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: token !== undefined,
	...(token !== undefined && { token }),
	// A closed-absent row queues only with the D4 acknowledgement (G6).
	...(token !== undefined && row().d4.d4 === "closed-absent" && { acknowledgeD4: true }),
});
/** Review, accept the unknown price and Queue: one claim, its dispatch awaited. */
async function queueOnce(options: Record<string, string | number | boolean> = withSeed) {
	if (!runtime) throw new Error("No runtime.");
	const reviewed = parseDerivedVideoRequest(request(options), "review");
	if (!reviewed) throw new Error(`The ${key.model} draft does not review.`);
	const review = await runtime.queue.review("owner", reviewed);
	if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
	const click = parseDerivedVideoRequest(request(options, review.token), "submit");
	if (!click) throw new Error("The click does not parse.");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	return { id: claimed.jobId, click, review };
}
const body = (options: Record<string, unknown>) => ({
	model: key.model,
	input: {
		prompt,
		...options,
		// A closed-absent body omits the D4 field after the acknowledgement.
		...(row().d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
	},
});
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

test("wan3.0-text-to-video is verified for boolean and seed: the classes qualify and Review names them", () => {
	expect(row().d4).toEqual({ d4: "declared" });
	expect(videoQualifiedClasses()).toEqual(expect.arrayContaining(["boolean", "optional seed"]));
	expect(row().fields.find(({ wire }) => wire === "seed")).toMatchObject({
		kind: "integer",
		optional: true,
	});
	expect(derivedVideoWording(row()).samePath).toBe(
		`wan3.0-text-to-video is verified on Poyo.ai for boolean and optional seed options. Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`,
	);
});

test("wan2.5-text-to-video is verified for free text under the 4,000-byte envelope", async () => {
	key = keyOf("wan2.5-text-to-video");
	expect(row().d4).toEqual({ d4: "open-absent" });
	expect(videoQualifiedClasses()).toContain("free text");
	expect(row().fields.find(({ wire }) => wire === "negative_prompt")).toEqual({
		wire: "negative_prompt",
		kind: "free-text",
		maxBytes: 4000,
		optional: true,
	});
	expect(derivedVideoWording(row()).samePath).toStartWith(
		"wan2.5-text-to-video is verified on Poyo.ai for free text options.",
	);
	runtime = await open();
	const over = { ...negative, negative_prompt: `${"é".repeat(2000)}x` };
	expect(parseDerivedVideoRequest(request(over), "review")).not.toBeNull();
	expect(
		await runtime.queue.review("owner", parseDerivedVideoRequest(request(over), "review") as never),
	).toEqual({ error: "invalid" });
	const within = { ...negative, negative_prompt: "é".repeat(2000) };
	expect(
		await runtime.queue.review(
			"owner",
			parseDerivedVideoRequest(request(within), "review") as never,
		),
	).toHaveProperty("token");
	expect(posts).toEqual([]);
});

test("Wan 2.2 Fast binds its measured Save limit through replay and saves at the rounding boundary", async () => {
	key = keyOf("wan2.2-text-to-video-fast");
	const { options } = createDerivedVideoDraft(row(), prompt);
	expect(options).toEqual({ aspect_ratio: "16:9", resolution: "720p" });
	runtime = await open();
	const { id, click, review } = await queueOnce(options);
	expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
	expect(review.wording.samePath).toContain("verified H3 Max");
	expect(review.wording.samePath).toContain("measured");
	expect(review.wording.save).toContain("5 seconds, a limit set from the length Siluet measured");
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
	expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(
		await installation.use((db) => db.get(sql`SELECT save_seconds FROM image_job WHERE id=${id}`)),
	).toEqual({ save_seconds: 5 });
	media = () =>
		new Response(retimeClip(h264Aac(), 3), { headers: { "content-type": "video/mp4" } });
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
	expect(posts).toEqual([
		{ model: key.model, input: { prompt, ...options, enable_safety_checker: false } },
	]);
});

describe.each([
	["wan3.0, seed set", "wan3.0-text-to-video", withSeed],
	["wan3.0, seed empty", "wan3.0-text-to-video", withoutSeed],
	["wan2.5, negative prompt", "wan2.5-text-to-video", negative],
	[
		"Seedance 2 1080p 4:3",
		"seedance-2",
		{ aspect_ratio: "4:3", duration: 4, generate_audio: false, resolution: "1080p" },
	],
	[
		"Seedance 2 1080p 3:4",
		"seedance-2",
		{ aspect_ratio: "3:4", duration: 4, generate_audio: false, resolution: "1080p" },
	],
] as const)("the seven D2 cases, %s", (_, model, options) => {
	beforeEach(() => {
		key = keyOf(model);
		if (
			model === "seedance-2" &&
			(options.aspect_ratio === "4:3" || options.aspect_ratio === "3:4")
		)
			seedanceRatio = options.aspect_ratio;
	});
	test("acceptance: one POST, then the completed video saves to Gallery", async () => {
		runtime = await open();
		const { id } = await queueOnce(options);
		expect(posts).toEqual([body(options)]);
		expect(await summary(id)).toMatchObject({ state: "waiting", taskId });
		if (seedanceRatio) {
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open({
				projectedSeedance: null,
				seedanceDigests: [seedanceQualified.contract, "a".repeat(64)],
			});
		}
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});

	if (model === "seedance-2")
		test("the transposed over-area result is held once with its reported charge", async () => {
			const opposite = seedanceRatio === "4:3" ? "3:4" : "4:3";
			media = () => new Response(seedanceFixture(opposite));
			runtime = await open();
			const { id } = await queueOnce(options);
			status = () => finished(360);
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({
				state: "completed",
				library: "unsupported",
				retryable: false,
				billing: { status: "reported", credits: "360" },
			});
			expect(await runtime.autoSave.retry(id)).toBe(false);
			expect(transfers).toBe(1);
			expect(posts).toHaveLength(1);
		});

	test("confirmed rejection: one POST, the job is rejected and nothing is resent", async () => {
		submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
		runtime = await open();
		const { id } = await queueOnce(options);
		expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(posts).toEqual([body(options)]);
	});

	test("uncertain submission: an unreadable answer leaves the job unknown and it is never resubmitted", async () => {
		submit = () => new Response("upstream", { status: 502 });
		runtime = await open();
		const { id } = await queueOnce(options);
		expect(await summary(id)).toMatchObject({ state: "unknown" });
		// An unacknowledged video claim keeps its 120 s claim window.
		expect(
			await installation.use((db) =>
				db.get(sql`SELECT poll_deadline-created_at AS window FROM image_job WHERE id=${id}`),
			),
		).toEqual({ window: 120_000 });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		now += 60_000;
		await runtime.jobs.refresh(id);
		expect(posts).toEqual([body(options)]);
		expect(reads).toBe(0);
	});

	test("throttling: the limiter's answer closes the submit gate and the job is not sent again", async () => {
		submit = () =>
			Response.json(
				{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
				{ status: 429, headers: { "retry-after": "30" } },
			);
		runtime = await open();
		const { id } = await queueOnce(options);
		expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
		const gate = await installation.use((db) =>
			db.get<{ submit_after: number }>(
				sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
			),
		);
		expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
		expect(posts).toEqual([body(options)]);
	});

	test("expiry: automatic reads stop at the polling window, and Refresh still reads the same task", async () => {
		runtime = await open();
		const { id } = await queueOnce(options);
		now += 121_000;
		await runtime.jobs.resume();
		expect(await summary(id)).toMatchObject({ state: "waiting", canRefresh: true });
		expect(reads).toBe(0);
		status = finished;
		await runtime.jobs.refresh(id);
		await settle();
		expect(reads).toBe(1);
		expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
		expect(posts).toHaveLength(1);
	});

	test("failed download: three CDN failures end in Download failed with Retry download, no POST", async () => {
		media = () => new Response(null, { status: 404 });
		runtime = await open();
		const { id } = await queueOnce(options);
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		for (const wait of [30_000, 120_000]) {
			now += wait;
			runtime.autoSave.start();
			await settle();
		}
		expect(transfers).toBe(3);
		expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
		media = clip;
		expect(await runtime.autoSave.retry(id)).toBe(true);
		await settle();
		expect(await summary(id)).toMatchObject({ library: "saved" });
		expect(posts).toHaveLength(1);
	});

	test("replay across restart: the same click returns the same job with no second POST", async () => {
		runtime = await open();
		const { id, click } = await queueOnce(options);
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		if (seedanceRatio) await providerStore(installation).remove("poyo");
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await runtime.queue.submit("other", click)).toEqual({ error: "invalid" });
		expect(posts).toEqual([body(options)]);
	});
});

// LTX 2.5 Fast is contract-covered, closed-absent and catalog-only: fresh failure fixtures on its
// 1080p 16:9 25 fps 10 s request (T10), after the acknowledgement. Its catalog-only note left when
// 31c3c39 added LTX 2.5's OpenAPI spec, which closes the input too.
describe("ltx-2.5-fast failure fixtures", () => {
	const ltx = {
		aspect_ratio: "16:9",
		camera_motion: "static",
		duration: 10,
		fps: 25,
		generate_audio: false,
		resolution: "1080p",
	};
	beforeEach(() => {
		key = keyOf("ltx-2.5-fast");
	});

	test("Review binds the acknowledgement for both closed schemas", async () => {
		expect(row().d4).toEqual({ d4: "closed-absent", closedBy: "both" });
		runtime = await open();
		const review = await runtime.queue.review(
			"owner",
			parseDerivedVideoRequest(request(ltx), "review") as never,
		);
		if (!("token" in review)) throw new Error("No Review.");
		expect(review.requiresAcknowledgement).toBe(true);
		expect(review.wording.d4).toEqual([d4Acknowledgement("both")]);
	});

	test("confirmed failure: one POST, the job is rejected and nothing is resent", async () => {
		submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
		runtime = await open();
		const { id, click } = await queueOnce(ltx);
		expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toEqual([body(ltx)]);
	});

	test("uncertain submission: a lost acknowledgement is never resubmitted", async () => {
		submit = () => {
			throw new Error("connection reset after the request was written");
		};
		runtime = await open();
		const { id, click } = await queueOnce(ltx);
		expect(await summary(id)).toMatchObject({ state: "unknown" });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		now += 60_000;
		await runtime.jobs.refresh(id);
		expect(posts).toEqual([body(ltx)]);
	});

	test("failed download: Retry download saves the same video, with no POST (D9)", async () => {
		media = () => new Response(null, { status: 503 });
		runtime = await open();
		const { id } = await queueOnce(ltx);
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		for (const wait of [30_000, 120_000]) {
			now += wait;
			runtime.autoSave.start();
			await settle();
		}
		expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
		media = clip;
		expect(await runtime.autoSave.retry(id)).toBe(true);
		await settle();
		expect(await summary(id)).toMatchObject({ library: "saved" });
		expect(posts).toEqual([body(ltx)]);
	});
});
