// The derived video D2 fixtures (G7). wan3.0-text-to-video qualifies boolean (`audio`) and optional integer `seed`, and
// wan2.5-text-to-video free text (`negative_prompt`), for the Poyo.ai video family (catalog engine
// spec, "Families and admission", Check 13; D2 "Verification by contract family"). Each D2 case
// runs a derived video Review and a Queue whose body carries the class, through the shipped
// tracking, automatic Save and Gallery. Every provider response is an offline fixture; no live call
// is made.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledFeed from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	replaceBox,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	happyAudio,
	happyImages,
	happyLinks,
	happyWanRequest,
} from "../../../../../tests/fixtures/video/poyo-happywan";
import {
	type SeedanceFixtureRatio,
	seedanceFixture,
} from "../../../../../tests/fixtures/video/seedance-2-frames";
import { qualifiedSeedance2FixtureRow } from "../../../../../tests/fixtures/video/seedance-2-queue";
import { videoQualifiedClasses } from "../../../shared/media-catalog/eligibility";
import { d4Acknowledgement, d4Disclosure } from "../../../shared/media-catalog/filtering";
import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../shared/media-catalog/poyo-happywan";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import {
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../shared/media-catalog/video-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import type { ImageJob } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { happyWanManual } from "../../providers/poyo/catalog/video/happywan";
import { poyoLayerEvidence } from "../../providers/poyo/layer-evidence";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { historicalSeedanceIssuers } from "../../providers/poyo/text-frame-calibrations";
import { videoQueueRowFor, videoQueueRows } from "../../providers/poyo/video-queue";
import { inClaim } from "../file-edit/in-claim.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { ordinaryRequest } from "../owner/request-limit";
import { poyoFeedSha256 } from "../pricing/local-feed";
import { createClaimAdmission, type PromptClaims } from "../prompts/claims";
import { createVideoAccess } from "../providers/video-access";
import { contractFrameAllowance } from "./contract";
import { isPoyoInputV2, videoInputGuard } from "./contracts/poyo-input";
import {
	createDerivedVideoQueue,
	type DerivedVideoRequest,
	derivedVideoRows,
	parseDerivedVideoRequest,
	statements,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

const start = 1_800_000_000_000;
const credential = "fixture-wan-key";
const taskId = "wan-task-1";
const resultUrl = "https://cdn.example.net/wan-result.mp4?sig=signed-result-sentinel";
const prompt = "A paper boat drifts along a rain-filled gutter";
const keyOf = (model: string, operation: VideoQueueRow["key"]["operation"] = "text-to-video") =>
	({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation,
	}) as const;
const mixedOptions = { aspect_ratio: "9:16", resolution: "1080p", duration: 5 } as const;
const museOptions = { aspect_ratio: "21:9", duration: 4 } as const;
const firstScene = "https://scene.example.org/first?s=private-first%2B1";
const museStart = `${firstScene}#private-fragment`;
const secondScene = "http://street.example.org/second?s=private-second";
const sceneLinks = [secondScene, ` ${firstScene} `, secondScene];
const pixversePrompt = "[0.1s] @image2 follows @image1 past @image3 in the rain.";
const startImage = "https://scene.example.org/start";
const references = ["https://scene.example.org/street"];
const subjects = [["https://cast.example.org/front", "https://cast.example.org/side"]];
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
const negative = {
	aspect_ratio: "1280*720",
	duration: 5,
	negative_prompt: "  blurry, low contrast  ",
};

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: unknown[];
let reads: number;
let transfers: number;
let mediaHosts: string[];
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
		expect(url).toBe("https://api.poyo.ai/api/generate/submit");
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	expect(url).toBe(`https://api.poyo.ai/api/generate/status/${taskId}`);
	reads++;
	return status();
};
const transport: Transport = {
	resolve: async (host) => {
		mediaHosts.push(host);
		return "93.184.216.34";
	},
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
	mediaHosts = [];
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
	issueSharedOriginals = true,
	projectedSeedance = seedanceQualified,
	seedanceDigests = [seedanceQualified.contract],
	rows,
	active,
	manualPins,
	afterWrite,
	prompts,
	feeds = async () => ({}),
}: {
	issueSharedOriginals?: boolean;
	projectedSeedance?: VideoQueueRow | null;
	seedanceDigests?: readonly string[];
	rows?: typeof derivedVideoRows;
	active?: () => boolean;
	manualPins?: Record<string, string>;
	afterWrite?: () => void;
	prompts?: PromptClaims;
	feeds?: () => Promise<PricingFeeds>;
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
		afterWrite ? inClaim("run", afterWrite)(installation) : installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			issueSharedOriginals,
			rows,
			feeds,
			manualPins,
			prompts,
			...(active && {
				rows: { ...derivedVideoRows, row: (k) => (active() ? derivedVideoRows.row(k) : undefined) },
			}),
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
	draft: {
		...createDerivedVideoDraft(row(), prompt),
		options,
		...(key.model === "muse-video-2" &&
			key.operation === "first-frame-to-video" && { frames: [` ${museStart} `] }),
		...(key.model === "muse-video-2" &&
			key.operation === "reference-to-video" && {
				prompt: '  @Image2 sees @Image1 and @Image3. "Hello!"  ',
				references: sceneLinks,
			}),
		...(key.model === "pixverse-v7" &&
			key.operation === "reference-to-video" && {
				prompt: `  ${pixversePrompt}  `,
				references: sceneLinks,
			}),
		...(key.model === "kling-4.5-preview" &&
			key.operation === "first-and-last-frame-to-video" && {
				prompt: "   ",
				frames: [firstScene, ` ${secondScene} `],
			}),
		...((key.model === "pixverse-v7" || key.model === "kling-4.5-preview") &&
			key.operation === "first-frame-to-video" && { prompt: "   ", frames: [` ${firstScene} `] }),
		...(key.model === "happywan" &&
			key.operation === "reference-to-video" && {
				references: happyImages,
				referenceAudio: happyAudio,
			}),
		...(key.model === "kling-4.0" &&
			key.operation === "reference-to-video" && { startImage, references, subjects }),
	},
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
		...(key.model === "muse-video-2" &&
			key.operation === "reference-to-video" && {
				prompt: '@Image2 sees @Image1 and @Image3. "Hello!"',
				resolution: "720p",
				reference_image_urls: [secondScene, firstScene, secondScene],
			}),
		...(key.model === "kling-4.0" && { dynamic_range: "sdr" }),
		...(key.model === "kling-4.0" &&
			key.operation === "reference-to-video" && {
				image_urls: [startImage],
				reference_image_urls: references,
				kling_elements: [{ element_input_urls: subjects[0] }],
			}),
		...(key.model === "happywan" && {
			...(key.operation === "reference-to-video"
				? {
						reference_task_type: "reference",
						reference_image_urls: happyImages,
						reference_audio_urls: [happyAudio],
					}
				: { reference_task_type: "auto" }),
			output_format: "mp4",
			return_last_frame: false,
		}),
		// A closed-absent body omits the D4 field after the acknowledgement.
		...(row().d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
	},
});
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

// Exercise every ordinary wire layout through real claim issuance. Read the persisted proof
// independently of the queue row, as Jobs and Save must do after a restart.
for (const fixture of videoQueueRows.filter(({ key }) => isPoyoInputV2(key))) {
	const { key: operationKey, references: refs } = fixture;
	const base = createDerivedVideoDraft(
		fixture,
		prompt,
		[firstScene, secondScene],
		refs ? [firstScene, secondScene, startImage].slice(0, refs.min) : undefined,
	);
	const variants = [base];
	if (refs && operationKey.model.startsWith("wan3.0-")) {
		const { references: _images, ...rest } = base;
		variants.push({ ...rest, referenceVideo: "https://motion.example.org/source.mov" });
	}
	if (refs && operationKey.model === "kling-4.0") variants.push({ ...base, startImage, subjects });
	for (const draft of variants) {
		const mode = draft.referenceVideo
			? "guidance"
			: draft.subjects
				? "subjects"
				: operationKey.operation;
		test(`stored proof excludes submitted addresses for ${operationKey.model} ${mode}`, async () => {
			runtime = await open();
			const payload = { operationKey, draft, count: 1, retryLimit: 0, acceptUnknown: false };
			const live = parseDerivedVideoRequest(payload, "review");
			if (!live) throw new Error("Missing draft");
			const review = await runtime.queue.review("owner", live);
			if (!("token" in review)) throw new Error("Missing Review");
			const click = parseDerivedVideoRequest(
				{
					...payload,
					token: review.token,
					acceptUnknown: true,
					...(fixture.d4.d4 === "closed-absent" && { acknowledgeD4: true }),
				},
				"submit",
			);
			if (!click) throw new Error("Missing click");
			const claim = await runtime.queue.submit("owner", click);
			if (!("jobId" in claim)) throw new Error("Missing claim");
			const distinct = await installation.use(async (db) => {
				const job = await db.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${claim.jobId}`);
				return job && videoInputGuard(job, await reviewSignerIn(db))?.distinctOutput;
			});
			const inputs = [
				...(draft.frames ?? []),
				...(draft.references ?? []),
				...(draft.referenceVideo ? [draft.referenceVideo] : []),
				...(draft.startImage ? [draft.startImage] : []),
				...(draft.subjects?.flat() ?? []),
			];
			expect(inputs.length).toBeGreaterThan(0);
			for (const address of inputs) expect(distinct?.(address)).toBe(false);
			expect(distinct?.(resultUrl)).toBe(true);
		});
	}
}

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

test("losing a Standard text schema after the insert rolls back even a fixed choice on the expanded row", async () => {
	key = keyOf("seedance-2");
	let current = true;
	runtime = await open({
		rows: {
			...derivedVideoRows,
			schemas: (key) => (current ? derivedVideoRows.schemas(key) : undefined),
		},
		afterWrite: () => {
			current = false;
		},
	});
	const options = { aspect_ratio: "1:1", duration: 4, generate_audio: false, resolution: "1080p" };
	const live = parseDerivedVideoRequest(request(options), "review");
	if (!live) throw new Error("Invalid Standard draft");
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	const click = parseDerivedVideoRequest(request(options, review.token), "submit");
	if (!click) throw new Error("Invalid Standard click");
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(current).toBeFalse();
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
});

describe.each([
	["Muse Video 2, ordered public images", "muse-video-2", museOptions, "reference-to-video"],
	["Muse Video 2, text", "muse-video-2", { ...museOptions, resolution: "720p" }],
	[
		"HappyWan, 11 images and one WAV",
		"happywan",
		{ aspect_ratio: "16:9", duration: 2, generate_audio: true, resolution: "1080p" },
		"reference-to-video",
	],
	[
		"HappyWan, fixed MP4",
		"happywan",
		{ aspect_ratio: "16:9", duration: 45, generate_audio: false, resolution: "1080p" },
	],
	["Kling 4.0, references with start and subject", "kling-4.0", mixedOptions, "reference-to-video"],
	["Kling 4.0, fixed SDR", "kling-4.0", { aspect_ratio: "16:9", resolution: "1080p", duration: 5 }],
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
] as const)("the seven D2 cases, %s", (...[_, model, options, operation]) => {
	beforeEach(() => {
		key = keyOf(model, operation);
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
		if (model === "happywan" && operation === "reference-to-video") {
			const job = await summary(id);
			expect(job?.references).toEqual([
				...happyImages.map((_, i) => `Reference image ${i + 1}`),
				"Reference audio 1",
			]);
			expect(JSON.stringify(job)).not.toMatch(/secret-link|images\.example|sound\.example/);
		}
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

	if (model === "seedance-2" || model === "kling-4.0")
		test("the over-area result is held once with its reported charge", async () => {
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
		runtime = await open(operation === "reference-to-video" ? { active: () => false } : {});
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

// Even a short request uses the model's Save ceiling plus one second of rounding.
for (const [model, limit, duration, operation] of [
	["happywan", 45, 2, "reference-to-video"],
	["kling-4.0", 30, 3, "reference-to-video"],
	["muse-video-2", 30, 4, "reference-to-video"],
	["muse-video-2", 30, 4, "first-frame-to-video"],
	["happywan", 45, 45],
	["kling-4.0", 30, 3],
	["muse-video-2", 30, 4],
	["pixverse-v7", 60, 3],
	["kling-4.5-preview", 45, 3],
] as const)
	for (const audio of [true, false])
		for (const over of [true, false])
			test(`Poyo.ai ${model} ${operation ?? "text-to-video"} Save at ${limit + 1} s, audio=${audio}, one tick over=${over}`, async () => {
				key = keyOf(model, operation);
				runtime = await open();
				const { id } = await queueOnce({
					...createDerivedVideoDraft(row(), prompt).options,
					duration,
					...((model === "happywan" || model === "pixverse-v7") && { generate_audio: audio }),
				});
				expect(posts[0]).toMatchObject({ input: { duration } });
				const clip = retimeClip(h264Aac(), limit + 1, 2);
				const edge = audio ? clip : replaceBox(clip, "moov/trak#1", null);
				const edit = "moov/trak#0/edts/elst";
				media = () =>
					new Response(
						over ? setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1) : edge,
						{ headers: { "content-type": "video/mp4" } },
					);
				status = () => finished(19);
				now += 10000;
				await runtime.jobs.refresh(id);
				await settle();
				expect(await summary(id)).toMatchObject({
					state: "completed",
					library: !over ? "saved" : model === "happywan" ? "none" : "unsupported",
					billing: { status: "reported", credits: "19" },
				});
				if (model === "happywan" && over)
					expect(await runtime.gallery.originals([id])).toMatchObject([
						{ kind: "video", classification: "unsupported", reason: "duration", available: true },
					]);
				expect([posts.length, transfers]).toEqual([1, 1]);
			});

const bundledPair = { poyo: decodePoyoPricingFeed(bundledFeed), poyoBasis };

test.each([
	["magi-2", "70"],
	["kling-3.0-turbo/standard", "85"],
	["kling-3.0-turbo/pro", "110"],
] as const)(
	"Poyo.ai %s signs requested seconds and requires fresh terms only until claim",
	async (model, total) => {
		key = keyOf(model);
		now = Date.parse(bundledFeed.confirmedAt) + pricingMaxAgeMs - 1000;
		let feeds: PricingFeeds = bundledPair;
		runtime = await open({ feeds: async () => feeds });
		const options = createDerivedVideoDraft(row(), prompt).options;
		const live = parseDerivedVideoRequest(request(options), "review");
		if (!live) throw new Error("Invalid text draft");
		const { queue } = runtime;
		const review = await queue.review("owner", live);
		if (!("token" in review)) throw new Error("Missing text Review");
		const magi = model === "magi-2";
		expect(review).toMatchObject({
			quote: { status: "known", perRequest: total },
			requiresConsent: false,
			requiresTerms: true,
			acceptTerms: false,
			requiresAcknowledgement: magi,
			wording: { price: null, d4: [magi ? d4Acknowledgement("both") : d4Disclosure("poyo")] },
			blockers: [],
		});
		const click = parseDerivedVideoRequest(
			{ ...request(options, review.token), acceptUnknown: false, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Invalid text click");
		const { acceptTerms: _unchecked, ...withoutTerms } = click;
		for (const declined of [
			withoutTerms,
			{ ...click, acceptTerms: false },
			{ ...click, acknowledgeD4: !magi },
			{ ...withoutTerms, acceptUnknown: true },
		])
			expect(await queue.submit("owner", declined)).toEqual({ error: "invalid" });
		const changed = structuredClone(bundledFeed);
		changed.rates[model].credits = "1.234567";
		const poyo = decodePoyoPricingFeed(changed);
		if (!poyo) throw new Error("Invalid changed rate");
		feeds = { poyo, poyoBasis: { ...poyoBasis, feedSha256: poyoFeedSha256(poyo) } };
		expect(await queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: {
				requiresTerms: true,
				acceptTerms: false,
				quote: { status: "known", perRequest: "6.172835" },
			},
		});
		feeds = {};
		expect(await queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { status: "unknown" } },
		});
		feeds = bundledPair;
		now += 1000;
		expect(await queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { status: "unknown", reason: "expired-feed" } },
		});
		expect(posts).toHaveLength(0);
		now -= 1000;
		const accepted = await queue.submit("owner", click);
		if (!("jobId" in accepted)) throw new Error("Missing text claim");
		now += 1000;
		expect(await queue.submit("owner", click)).toEqual(accepted);
		expect(await queue.submit("owner", withoutTerms)).toEqual({ error: "invalid" });
		expect(posts).toEqual([body(options)]);
		expect(options.duration).toBe(5);
	},
);

// Kling 4.5 Preview (17a42801, lines 42–65) selects direct generation by frame count.
const kling45Text = { aspect_ratio: "16:9", duration: 45, resolution: "1080p" };
const kling45Frame = { duration: 3, resolution: "480p" };
const kling45Inputs = {
	"text-to-video": { ...kling45Text, prompt },
	"first-frame-to-video": { ...kling45Frame, image_urls: [firstScene] },
	"first-and-last-frame-to-video": { ...kling45Frame, image_urls: [firstScene, secondScene] },
};

// Both manuals select the mode by the media fields present. PixVerse V7 (2bc2a5b2,
// "Input modes") uses image_urls for the opening frame, without a ratio or required prompt.
const museText = { ...museOptions, resolution: "720p" };
const pixverseText = {
	aspect_ratio: "9:16",
	duration: 60,
	generate_audio: true,
	resolution: "1080p",
};
const pixverseFrame = { duration: 3, generate_audio: false, resolution: "720p" };
const pixverseImages = {
	aspect_ratio: "21:9",
	duration: 4,
	generate_audio: true,
	resolution: "480p",
};
const pixverseInputs = {
	"text-to-video": { ...pixverseText, prompt },
	"first-frame-to-video": { ...pixverseFrame, image_urls: [firstScene] },
	"reference-to-video": {
		...pixverseImages,
		prompt: pixversePrompt,
		reference_image_urls: [secondScene, firstScene, secondScene],
	},
};
describe.each([
	["muse-video-2", "text-to-video", museText, "57.6", 30],
	["muse-video-2", "first-frame-to-video", { duration: 4 }, "57.6", 30],
	["muse-video-2", "reference-to-video", museOptions, "57.6", 30],
	["pixverse-v7", "text-to-video", pixverseText, "1363.2", 60],
	["pixverse-v7", "first-frame-to-video", pixverseFrame, "34.08", 60],
	["pixverse-v7", "reference-to-video", pixverseImages, "23.04", 60],
	["kling-4.5-preview", "text-to-video", kling45Text, "1593", 45],
	["kling-4.5-preview", "first-frame-to-video", kling45Frame, "26.4", 45],
	["kling-4.5-preview", "first-and-last-frame-to-video", kling45Frame, "26.4", 45],
] as const)(
	"Poyo.ai %s %s with separate spending and filtering consent",
	(...[model, operation, options, price, limit]) => {
		const guided = operation === "reference-to-video";
		const opening = operation === "first-frame-to-video";
		const museFrame = opening && model === "muse-video-2";
		const pair = operation === "first-and-last-frame-to-video";
		beforeEach(() => {
			key = keyOf(model, operation);
			now = Date.parse(bundledFeed.confirmedAt);
		});

		async function reviewed() {
			if (!runtime) throw new Error("Missing runtime");
			const live = parseDerivedVideoRequest(request(options));
			if (!live) throw new Error("Missing video request");
			const review = await runtime.queue.review("owner", live);
			if (!("token" in review)) throw new Error("Missing video Review");

			const click = parseDerivedVideoRequest(
				{ ...request(options, review.token), acceptUnknown: false, acceptTerms: true },
				"submit",
			);
			if (!click) throw new Error("Missing video submit");

			return { review, click, live };
		}

		if (operation !== "text-to-video")
			test("an echoed input after restart keeps the charge without a result link or transfer", async () => {
				runtime = await open();
				const { id } = await queueOnce(options);
				await runtime.close();
				await installation.close();
				installation = await openRuntimeInstallation(directory);
				runtime = await open();

				status = () =>
					Response.json({
						code: 200,
						data: {
							task_id: taskId,
							status: "finished",
							credits_amount: 19,
							files: [{ file_type: "video", file_url: pair ? secondScene : firstScene }],
						},
					});
				now += 10_000;
				await runtime.jobs.refresh(id);
				await settle();
				expect(await summary(id)).toMatchObject({
					state: "completed",
					library: "unsupported",
					billing: { status: "reported", credits: "19" },
				});
				const links = resultLinkStore(installation, () => now);
				const link = await installation.use((db) =>
					db.transaction((tx) => links.disclose(tx, id, { position: 1, role: "primary" })),
				);
				expect(link?.url).toBeUndefined();
				expect([posts.length, reads, transfers]).toEqual([1, 1, 0]);
			});

		test("signs the reviewed inputs and requires price and Save acceptance separately from D4", async () => {
			runtime = await open({ feeds: async () => bundledPair });
			const { queue } = runtime;
			const { review, click } = await reviewed();
			expect(review).toMatchObject({
				blockers: [],
				requiresAcknowledgement: true,
				requiresTerms: true,
				acceptTerms: false,
				requiresConsent: false,
				quote: { status: "known", perRequest: price },
				wording: {
					d4: [d4Acknowledgement("both")],
					save: expect.stringContaining(`${limit} seconds`),
				},
			});
			if (opening || pair) {
				expect(review.frames).toEqual([
					"Starting frame · scene.example.org",
					...(pair ? ["Ending frame · street.example.org"] : []),
				]);
				expect(review.preview).toMatchObject({
					input: {
						image_urls: [
							"[Starting frame URL hidden]",
							...(pair ? ["[Ending frame URL hidden]"] : []),
						],
					},
				});
			}
			if (guided) {
				expect(review.references).toEqual([
					"Reference image 1 · street.example.org",
					"Reference image 2 · scene.example.org",
					"Reference image 3 · street.example.org",
				]);
				expect(review.preview).toMatchObject({
					input: {
						reference_image_urls: [
							"[Reference image 1 URL hidden]",
							"[Reference image 2 URL hidden]",
							"[Reference image 3 URL hidden]",
						],
					},
				});
				expect(review.wording.references?.join(" ")).toContain(
					model === "muse-video-2" ? "@Image1 to @Image3" : "@image1 to @image3",
				);
			}
			expect(JSON.stringify(review)).not.toMatch(/private-first|private-second|private-fragment/);
			const { acceptTerms: _unchecked, ...withoutTerms } = click;
			const { draft } = click;
			const invalid: (typeof click)[] = [
				withoutTerms,
				{ ...click, acceptTerms: false },
				{ ...click, acceptUnknown: true },
				{ ...withoutTerms, acceptUnknown: true },
				{ ...click, acknowledgeD4: false },
				{ ...click, draft: { ...draft, options: { ...options, duration: 5 } } },
			];
			if (opening) invalid.push({ ...click, draft: { ...draft, frames: [secondScene] } });
			if (museFrame) {
				expect(review.wording.framing).toMatch(/JPEG.*PNG.*WebP.*20 MB/);
				expect(review.wording.output).toContain(
					"full URL to Poyo.ai, including its query and fragment",
				);
				expect(review.preview).not.toHaveProperty("input.aspect_ratio");
				invalid.push(
					{ ...click, draft: { ...draft, frames: [firstScene] } },
					{ ...click, draft: { ...draft, frames: [museStart.replace("%2B1", "%2B2")] } },
					{ ...click, draft: { ...draft, options: { ...options, aspect_ratio: "21:9" } } },
				);
			}
			if (pair)
				for (const frames of [
					[secondScene, firstScene],
					[firstScene, `${secondScene}x`],
				])
					invalid.push({ ...click, draft: { ...draft, frames } });
			if (guided)
				for (const references of [
					[sceneLinks[1], sceneLinks[0], sceneLinks[2]],
					[secondScene, ` ${firstScene}x `, secondScene],
				])
					invalid.push({ ...click, draft: { ...draft, references } });
			for (const changed of invalid)
				expect(await queue.submit("owner", changed)).toEqual({ error: "invalid" });
			expect(await runtime.jobs.list()).toEqual([]);
			expect([posts.length, reads, transfers]).toEqual([0, 0, 0]);

			const claim = await queue.submit("owner", click);
			if (!("jobId" in claim)) throw new Error("Missing video claim");
			if (model === "pixverse-v7") {
				expect(review.wording.routing).toContain("64 MiB");
				if (opening || guided)
					expect(review.wording.routing).toContain(
						"full URL to Poyo.ai, including its query and fragment",
					);
				if (guided) expect(review.wording.routing).toMatch(/auto.*21:9/);
				expect(posts).toEqual([{ model, input: pixverseInputs[operation] }]);
			} else if (model === "kling-4.5-preview") {
				expect(review.wording.routing).toContain("64 MiB");
				expect(posts).toEqual([{ model, input: kling45Inputs[operation] }]);
			} else if (museFrame)
				expect(posts).toEqual([
					{ model, input: { prompt, resolution: "720p", duration: 4, image_urls: [museStart] } },
				]);
			else expect(posts).toEqual([body(options)]);
			const stored = await installation.use((db) =>
				db.get<Pick<ImageJob, "video_terms" | "save_seconds" | "contract" | "binding">>(
					sql`SELECT video_terms,save_seconds,contract,binding FROM image_job WHERE id=${claim.jobId}`,
				),
			);
			expect(stored?.save_seconds).toBe(limit);
			if (model === "muse-video-2" && (opening || guided))
				expect(stored?.binding).toMatch(opening ? /^poyo2\./ : /^poyo1\./);
			expect(JSON.parse(stored?.contract ?? "{}")).not.toHaveProperty("frameAllowance");
			expect(JSON.parse(stored?.video_terms ?? "null")).toEqual(statements(review.wording));
			const job = await summary(claim.jobId);
			expect(JSON.stringify({ stored, job })).not.toMatch(
				/private-first|private-second|private-fragment|(?:scene|street)\.example\.org/,
			);
			expect(job).toMatchObject({ state: "waiting", taskId });
			if (guided)
				expect(job?.references).toEqual([
					"Reference image 1",
					"Reference image 2",
					"Reference image 3",
				]);
			if (opening || pair)
				expect(job?.frames).toEqual(pair ? ["Starting frame", "Ending frame"] : ["Starting frame"]);
			status = () => finished(19);
			now += 10_000;
			await runtime.jobs.refresh(claim.jobId);
			await settle();
			expect(await summary(claim.jobId)).toMatchObject({
				state: "completed",
				library: "saved",
				quote: { status: "known", perRequest: price },
				billing: { status: "reported", credits: "19" },
			});
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open({ active: () => false });
			const video = await runtime.gallery.openVideo(claim.jobId);
			try {
				expect(await video?.handle.readFile()).toEqual(h264Aac());
			} finally {
				await video?.handle.close();
			}
			for (const changed of invalid)
				expect(await runtime.queue.submit("owner", changed)).toEqual({ error: "invalid" });
			expect(await runtime.queue.submit("owner", click)).toEqual(claim);
			expect([posts.length, reads, transfers]).toEqual([1, 1, 1]);
			expect(mediaHosts).toEqual(["cdn.example.net"]);
			if (museFrame) expect(stored?.video_terms).toMatch(/closest|nearest/i);
		});

		test("a changed manual blocks a new claim and a missing price needs fresh consent", async () => {
			let feeds: PricingFeeds = bundledPair;
			const pins = { ...currentManualPins };
			runtime = await open({ feeds: async () => feeds, manualPins: pins });

			const { queue } = runtime;
			const { click } = await reviewed();
			pins[model] = "0".repeat(64);
			expect(await queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { blockers: [expect.any(String)] },
			});
			pins[model] = currentManualPins[model];
			feeds = {};
			const stale = await queue.submit("owner", click);
			expect(stale).toMatchObject({
				error: "stale",
				review: { requiresAcknowledgement: true, requiresConsent: true, acceptUnknown: false },
			});
			if (!("review" in stale) || !stale.review || !("token" in stale.review))
				throw new Error("Missing unknown price Review");
			const unknown = parseDerivedVideoRequest(request(options, stale.review.token), "submit");
			if (!unknown) throw new Error("Missing unknown price submit");
			for (const changed of [
				{ ...unknown, acceptUnknown: false },
				{ ...unknown, acceptTerms: true },
				{ ...unknown, acknowledgeD4: false },
			])
				expect(await queue.submit("owner", changed)).toEqual({ error: "invalid" });

			expect(await runtime.jobs.list()).toEqual([]);
			expect(posts).toEqual([]);
		});

		test("a change or withdrawal during the claim's price read prevents dispatch", async () => {
			const original = row();
			let current: VideoQueueRow | undefined = original;
			let next: VideoQueueRow | undefined = original;
			runtime = await open({
				rows: { ...derivedVideoRows, row: () => current },
				feeds: async () => {
					current = next;
					return bundledPair;
				},
			});
			const { click, live } = await reviewed();
			for (const change of [{ ...original, contract: "0".repeat(64) }, undefined]) {
				current = original;
				next = change;
				expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
				if (model === "kling-4.5-preview" || museFrame) {
					current = original;
					expect(
						await runtime.queue.submit("owner", { ...click, acceptTerms: false }),
					).toMatchObject({
						error: "stale",
					});
					current = original;
					expect(await runtime.queue.review("owner", live)).toEqual({ error: "invalid" });
				}
			}
			expect(await runtime.jobs.list()).toEqual([]);
			expect(posts).toEqual([]);
		});

		if (model === "kling-4.5-preview" || museFrame)
			test("withdrawn manual or contract after the job insert rolls back the claim", async () => {
				const pins = { ...currentManualPins };
				let active = true;
				let withdraw: "manual" | "contract" = "manual";
				runtime = await open({
					manualPins: pins,
					active: () => active,
					feeds: async () => bundledPair,
					afterWrite: () => {
						if (withdraw === "manual") pins[model] = "0".repeat(64);
						else active = false;
					},
				});
				const { click } = await reviewed();
				for (withdraw of ["manual", "contract"] as const) {
					pins[model] = currentManualPins[model];
					expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
					expect(await runtime.jobs.list()).toEqual([]);
				}
				expect(posts).toEqual([]);
			});

		test("only one video on the acknowledged task can reach Save", async () => {
			runtime = await open();
			const { id } = await queueOnce(options);
			const file = { file_type: "video", file_url: resultUrl };
			for (const [task_id, files] of [
				["different-task", [file]],
				[taskId, [file, file]],
			] as const) {
				status = () =>
					Response.json({
						code: 200,
						data: { task_id, status: "finished", files, credits_amount: 19 },
					});
				now += 10_000;
				await runtime.jobs.refresh(id);
				await settle();
				expect(await summary(id)).toMatchObject(
					task_id === taskId
						? {
								state: "completed",
								library: "unsupported",
								retryable: false,
								billing: { status: "reported", credits: "19" },
							}
						: { state: "waiting", taskId, tracking: "paused", billing: null },
				);
				expect(await runtime.gallery.get(id)).toBeNull();
				expect([posts.length, transfers]).toEqual([1, 0]);
			}
		});
	},
);

test("Muse Video 2 keeps the chosen ratio and stops an input redirect before DNS after restart", async () => {
	key = keyOf("muse-video-2", "first-frame-to-video");
	runtime = await open();
	const { id, review } = await queueOnce(museOptions);
	expect(review.wording.selection).toContain("21:9");
	expect(posts).toEqual([
		{
			model: "muse-video-2",
			input: {
				prompt,
				resolution: "720p",
				duration: 4,
				aspect_ratio: "21:9",
				image_urls: [museStart],
			},
		},
	]);
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open({ active: () => false });
	status = () => finished(19);
	media = () => Response.redirect(firstScene, 302);
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({
		state: "completed",
		billing: { status: "reported", credits: "19" },
	});
	expect(await runtime.gallery.get(id)).toBeNull();
	expect(mediaHosts).toEqual(["cdn.example.net"]);
	expect([posts.length, reads, transfers]).toEqual([1, 1, 1]);
});

async function lostSubmission(click: DerivedVideoRequest) {
	if (!runtime) throw new Error("Missing runtime");
	submit = () => {
		throw new Error("Reply lost");
	};
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing claim");
	expect(await summary(claim.jobId)).toMatchObject({ state: "unknown" });
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
	now += 60_000;
	await runtime.jobs.refresh(claim.jobId);
	expect(await runtime.queue.submit("owner", click)).toEqual(claim);
	expect([posts.length, reads, transfers]).toEqual([1, 0, 0]);
}

const fullPrompt = "🛶".repeat(52_000);
test.each([
	["text-to-video", kling45Text],
	["first-frame-to-video", kling45Frame],
	["first-and-last-frame-to-video", kling45Frame],
] as const)(
	"kling-4.5-preview %s sends 52,000 code points once despite a lost reply",
	async (op, options) => {
		key = keyOf("kling-4.5-preview", op);
		runtime = await open();
		const { queue } = runtime;
		const raw = request(options);
		const draft = { ...raw.draft, prompt: `  ${fullPrompt}  ` };
		const live = parseDerivedVideoRequest({ ...raw, draft });
		if (!live) throw new Error("Missing Kling draft");
		const review = await queue.review("owner", live);
		if (!("token" in review)) throw new Error("Missing Kling Review");
		const click = parseDerivedVideoRequest({ ...request(options, review.token), draft }, "submit");
		if (!click) throw new Error("Missing Kling submit");
		await lostSubmission(click);
		expect(posts).toEqual([
			{ model: key.model, input: { ...kling45Inputs[op], prompt: fullPrompt } },
		]);
	},
);

test.each([
	["pixverse-v7", "text-to-video", pixverseText],
	["pixverse-v7", "first-frame-to-video", pixverseFrame],
	["pixverse-v7", "reference-to-video", pixverseImages],
	["kling-4.5-preview", "text-to-video", kling45Text],
	["kling-4.5-preview", "first-frame-to-video", kling45Frame],
	["kling-4.5-preview", "first-and-last-frame-to-video", kling45Frame],
] as const)(
	"%s %s rejects mixed roles and extra controls before pricing",
	async (model, op, options) => {
		key = keyOf(model, op);
		let quotes = 0;
		let current = row();
		runtime = await open({
			rows: { ...derivedVideoRows, row: () => current },
			feeds: async () => {
				quotes++;
				return bundledPair;
			},
		});
		const { queue } = runtime;
		const raw = request(options);
		const valid = parseDerivedVideoRequest(raw);
		if (!valid) throw new Error("Missing video draft");
		expect(await runtime.queue.review("owner", valid)).toHaveProperty("token");
		expect(quotes).toBe(1);
		const reject = async (change: Record<string, unknown>) => {
			const live = parseDerivedVideoRequest({ ...raw, draft: { ...raw.draft, ...change } });
			if (live) expect(await queue.review("owner", live)).toEqual({ error: "invalid" });
		};
		for (const change of [
			{ frames: [] },
			{ frames: op === "first-and-last-frame-to-video" ? [firstScene] : [firstScene, secondScene] },
			{ references: [] },
			{ referenceAudio: "" },
			{ referenceVideo: secondScene },
			{ references: [{ kind: "file", stage: "local" }] },
			{ options: { ...options, mode: "reference" } },
			{ options: { ...options, n: 1 } },
			...(op === "reference-to-video" ? [{ prompt: "@image1 moves" }] : []),
		])
			await reject(change);
		if (model === "kling-4.5-preview") {
			for (const prompt of [`${fullPrompt}x`, "x\ud800", "\udc00x"]) await reject({ prompt });
			await reject({ draft_task_id: taskId });
			await reject({ options: { ...options, draft_task_id: taskId } });
			await reject({ options: { ...options, generate_audio: false } });
			if (op === "text-to-video") {
				await reject({ prompt: "   " });
				const operation = "draft-to-final-video";
				expect(
					parseDerivedVideoRequest({
						...raw,
						operationKey: { ...key, operation },
						draft: { ...raw.draft, operation, options: { draft_task_id: taskId } },
					}),
				).toBeNull();
			} else {
				await reject({ options: { ...options, aspect_ratio: "16:9" } });
				await reject({
					frames:
						op === "first-frame-to-video"
							? [`${firstScene}\ud800`]
							: [firstScene, `${secondScene}\udc00`],
				});
			}
		}
		for (const wire of [
			"image_urls",
			"reference_image_urls",
			"reference_audio_urls",
			"reference_video_urls",
		])
			for (const value of [[], [firstScene]]) {
				await reject({ [wire]: value });
				await reject({ options: { ...options, [wire]: value } });
			}
		// Row defaults must not replace an already reviewed setting or inject another media role.
		const overrides: VideoQueueRow["fixed"][] = [
			{ duration: 7 },
			{ draft_task_id: taskId },
			{ reference_video_urls: [] },
			{ reference_audio_urls: [firstScene] },
		];
		for (const fixed of overrides) {
			current = { ...row(), fixed };
			expect(await queue.review("owner", valid)).toEqual({ error: "invalid" });
		}
		expect(quotes).toBe(1);
		expect(posts).toEqual([]);
	},
);

test("pixverse-v7 invalidates changed reference pricing and never repeats a lost submission", async () => {
	key = keyOf("pixverse-v7", "reference-to-video");
	now = Date.parse(bundledFeed.confirmedAt);
	let feeds: PricingFeeds = bundledPair;
	runtime = await open({ feeds: async () => feeds });
	const live = parseDerivedVideoRequest(request(pixverseImages));
	if (!live) throw new Error("Missing reference request");
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error("Missing Review");
	const next = structuredClone(bundledFeed);
	next.rates["pixverse-v7:reference-to-video"].table["480p"] = "6";
	const poyo = decodePoyoPricingFeed(next);
	if (!poyo) throw new Error("Invalid changed rate");
	feeds = { poyo, poyoBasis: { ...poyoBasis, feedSha256: poyoFeedSha256(poyo) } };
	const click = { ...live, token: review.token, acceptTerms: true, acknowledgeD4: true };
	expect(await runtime.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: {
			requiresConsent: true,
			acceptUnknown: false,
			quote: { status: "unknown", reason: "rate-unavailable" },
		},
	});
	expect(posts).toEqual([]);
	feeds = bundledPair;
	await lostSubmission(click);
});

test("pixverse-v7 keeps billing and refuses Save above 64 MiB", async () => {
	key = keyOf("pixverse-v7");
	runtime = await open();
	const { id } = await queueOnce(pixverseText);
	media = () =>
		new Response("large", { headers: { "content-length": String(64 * 1024 * 1024 + 1) } });
	status = () => finished(19);
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({
		state: "completed",
		library: "unsupported",
		retryable: false,
		billing: { status: "reported", credits: "19" },
	});
	expect(await runtime.gallery.get(id)).toBeNull();
	expect([posts.length, transfers]).toEqual([1, 1]);
});

test("an unknown MAGI-2 claim still replays when a requested-second rate appears", async () => {
	key = keyOf("magi-2");
	now = Date.parse(bundledFeed.confirmedAt);
	let feeds: PricingFeeds = {};
	runtime = await open({ feeds: async () => feeds });
	const { id, click, review } = await queueOnce(createDerivedVideoDraft(row(), prompt).options);
	expect(review.requiresConsent).toBe(true);
	expect(review).not.toHaveProperty("requiresTerms");
	feeds = bundledPair;
	expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
});

for (const [model, operation, rate, initial] of [
	["happywan-prime", "text-to-video", "happywan-prime", "50.4"],
	["happywan", "reference-to-video", "happywan:reference-to-video", "32"],
] as const)
	test.each(["appears", "disappears", "changes", "expires"])(
		`Poyo HappyWan ${operation} makes an unused Review stale if the rate %s`,
		async (change) => {
			key = keyOf(model, operation);
			now = Date.parse(bundledFeed.confirmedAt) + pricingMaxAgeMs - 1000;
			let pricing: PricingFeeds = change === "appears" ? {} : bundledPair;
			runtime = await open({ feeds: async () => pricing });
			const options = createDerivedVideoDraft(row(), prompt).options;
			const value = parseDerivedVideoRequest(request(options), "review");
			if (!value) throw new Error("Invalid HappyWan draft");
			const review = await runtime.queue.review("owner", value);
			if (!("token" in review) || review.quote.status !== "unknown")
				throw new Error("Missing HappyWan Review");
			expect(review.requiresConsent).toBe(true);
			expect(review.requiresAcknowledgement).toBe(true);
			expect(review.wording.price).toContain("rounding");
			expect(review.quote.advertisedSecondRate?.credits).toBe(
				change === "appears" ? undefined : initial,
			);
			if (change === "appears") pricing = bundledPair;
			if (change === "disappears") pricing = {};
			if (change === "expires") now += 1000;
			if (change === "changes") {
				const next = structuredClone(bundledFeed);
				next.rates[rate].table["1080p"] = "51";
				const poyo = decodePoyoPricingFeed(next);
				if (!poyo) throw new Error("Invalid changed rate");
				pricing = { poyo, poyoBasis: { ...poyoBasis, feedSha256: poyoFeedSha256(poyo) } };
			}
			const click = parseDerivedVideoRequest(request(options, review.token), "submit");
			if (!click) throw new Error("Invalid HappyWan click");
			const result = await runtime.queue.submit("owner", click);
			expect(result).toMatchObject({
				error: "stale",
				review: {
					quote: { status: "unknown" },
					wording: { price: review.wording.price },
					requiresConsent: true,
					acceptUnknown: false,
					requiresAcknowledgement: true,
				},
			});
			if (!("review" in result) || result.review?.quote.status !== "unknown")
				throw new Error("Missing fresh Review");
			expect(result.review.quote.advertisedSecondRate?.credits).toBe(
				change === "changes" ? "51" : change === "appears" ? initial : undefined,
			);
			expect(posts).toHaveLength(0);
		},
	);

for (const model of poyoHappyWanModels)
	for (const operation of happyWanOperations)
		test(`Poyo.ai ${model} ${operation} signs exact inputs, pricing and Save terms before one claim`, async () => {
			const { frames, references, draft, raw, request, expected } = happyWanRequest(
				model,
				operation,
			);
			let active = true;
			const manualPins = { [model]: happyWanManual.sha256 };
			now = Date.parse(bundledFeed.confirmedAt);
			runtime = await open({ active: () => active, manualPins, feeds: async () => bundledPair });
			const review = await runtime.queue.review("owner", request);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review).toMatchObject({
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: true,
				quote: { status: "unknown" },
				blockers: [],
			});
			expect(review.quote).toMatchObject({
				advertisedSecondRate: {
					unit: "output-second",
					credits: model === "happywan" ? "32" : "50.4",
				},
			});
			expect(review.wording.price).toContain("rounding");
			expect(review.wording.acceptance).toContain("unknown price and Gallery Save limitations");
			const details = [review.wording.framing, ...(review.wording.references ?? [])].join(" ");
			expect(details).toContain("Alibaba Cloud lists 1,920 × 1,080");
			expect(review.wording.save).toContain("The provider may charge even if Save fails.");
			expect(details).not.toMatch(/crop|pad|expects a clip/);
			if (references) {
				expect(details).toContain("1080p · 16:9 · 10 reference images");
				expect(details).toContain("Image1 to Image10");
				expect(details).toContain("Siluet infers that this also applies on Poyo.ai");
			}
			if (frames) expect(details).toContain("The frame examples use adaptive");
			if (frames || references) {
				expect(review.wording.routing).toContain("30 MB");
				expect(JSON.stringify(review)).toContain("images.example.com");
				expect(JSON.stringify(review)).not.toContain("secret-link");
			}
			if (model === "happywan" && references) {
				expect(review.wording.samePath).toContain(
					"verified with fixtures for up to 50 public image links and one optional audio link",
				);
				expect(review.wording.samePath).toContain(videoQueueRevisionDate);
				expect(details).toContain("0 audio references");
			} else if (model !== "happywan" || operation !== "text-to-video") {
				expect(review.wording.samePath).toContain("not tested individually");
				expect(review.wording.samePath).toContain(videoQueueRevisionDate);
			}
			const click = parseDerivedVideoRequest(
				{ ...raw, token: review.token, acceptUnknown: true, acknowledgeD4: true },
				"submit",
			);
			if (!click) throw new Error("Invalid HappyWan click");
			for (const changed of [
				{ acceptUnknown: false },
				{ acknowledgeD4: false },
				{ draft: { ...draft, options: { ...draft.options, duration: 44 } } },
				...(references
					? [
							{ draft: { ...draft, references: [...references].reverse() } },
							{
								draft: {
									...draft,
									references: [
										happyLinks[0].replace("secret-link", "other"),
										...references.slice(1),
									],
								},
							},
						]
					: frames
						? [{ draft: { ...draft, frames: [...happyLinks].reverse().slice(0, frames.length) } }]
						: []),
			])
				expect(await runtime.queue.submit("owner", { ...click, ...changed })).toEqual({
					error: "invalid",
				});
			manualPins[model] = "0".repeat(64);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			manualPins[model] = happyWanManual.sha256;
			active = false;
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			active = true;
			const second = await runtime.queue.review("owner", request);
			if (!("token" in second)) throw new Error("No second Review");
			expect([posts.length, reads, transfers]).toEqual([0, 0, 0]);
			const claimed = await runtime.queue.submit("owner", click);
			if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
			expect(posts).toEqual([expected]);
			expect(JSON.stringify(await runtime.jobs.list())).not.toMatch(
				/secret-link|images\.example\.com/,
			);
			await runtime.close();
			runtime = undefined;
			await providerStore(installation).save("poyo", "rotated", now, false, 1);
			runtime = await open({ active: () => active });
			expect(await runtime.queue.submit("owner", { ...click, token: second.token })).toMatchObject({
				error: "stale",
			});
			active = false;
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ jobId: claimed.jobId });
			expect([posts.length, transfers]).toEqual([1, 0]);
		});

test("A pre-audio HappyWan image-only claim replays without the current row", async () => {
	const { request } = happyWanRequest("happywan", "reference-to-video");
	let active = true;
	runtime = await open({ active: () => active, issueSharedOriginals: false });
	const review = await runtime.queue.review("owner", request);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	const click = { ...request, token: review.token, acceptUnknown: true, acknowledgeD4: true };
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	const stored = await installation.use((db) =>
		db.get<{ contract: string }>(sql`SELECT contract FROM image_job WHERE id=${claimed.jobId}`),
	);
	if (!stored) throw new Error("Missing Standard claim");
	const legacy = JSON.parse(stored.contract);
	expect(legacy).toMatchObject({ referenceAudio: false, references: 10 });
	delete legacy.referenceAudio;
	legacy.rowDigest = "c602b4cf8aa58ab1257b406736c6687ebcd609edf3e7f9b9c992593b7b6abc31";
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET contract=${JSON.stringify(legacy)} WHERE id=${claimed.jobId}`),
	);
	expect((await summary(claimed.jobId))?.references).toHaveLength(10);

	active = false;
	expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
	expect(posts).toHaveLength(1);
});

test("HappyWan status drift blocks an unused Review, preserves replay and never retries a last frame", async () => {
	key = keyOf("happywan");
	runtime = await open();
	const options = createDerivedVideoDraft(row(), prompt).options;
	const { id, click } = await queueOnce(options);
	const draft = parseDerivedVideoRequest(request(options), "review");
	if (!draft) throw new Error("Missing HappyWan draft");
	const other = await runtime.queue.review("owner", draft);
	if (!("token" in other)) throw new Error("Missing HappyWan Review");
	const pin = poyoLayerEvidence.status.sha256;
	try {
		Object.assign(poyoLayerEvidence.status, { sha256: "0".repeat(64) });
		expect(await runtime.queue.submit("owner", { ...click, token: other.token })).toMatchObject({
			error: "stale",
		});
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
	} finally {
		Object.assign(poyoLayerEvidence.status, { sha256: pin });
	}
	status = () =>
		Response.json({
			code: 200,
			data: {
				task_id: taskId,
				status: "finished",
				credits_amount: 19,
				files: [{ file_type: "video", file_url: resultUrl, label: " Last_Frame " }],
			},
		});
	now += 10000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({
		state: "completed",
		library: "unsupported",
		retryable: false,
		billing: { status: "reported", credits: "19" },
	});
	expect(await runtime.autoSave.retry(id)).toBe(false);
	expect([posts.length, transfers]).toEqual([1, 0]);
});

test("HappyWan Jobs holds a mixed claim missing its audio flag without resubmitting", async () => {
	key = keyOf("happywan", "reference-to-video");
	let active = true;
	runtime = await open({ active: () => active });
	const raw = request(createDerivedVideoDraft(row(), prompt).options);
	const live = parseDerivedVideoRequest({
		...raw,
		draft: { ...raw.draft, references: [happyLinks[0]] },
	});
	if (!live) throw new Error("Missing mixed draft");
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error("Missing mixed Review");
	const click = { ...live, token: review.token, acceptUnknown: true, acknowledgeD4: true };
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	const { jobId } = claimed;
	active = false;
	expect((await summary(jobId))?.references).toEqual(["Reference image 1", "Reference audio 1"]);
	await installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET contract=json_remove(contract, '$.referenceAudio') WHERE id=${jobId}`,
		),
	);
	expect((await summary(jobId))?.references).toBeUndefined();
	now += 10000;
	await runtime.jobs.refresh(jobId);
	expect(await summary(jobId)).toMatchObject({ state: "waiting", tracking: "paused" });
	expect(await runtime.queue.submit("owner", click)).toEqual({ error: "invalid" });
	expect([posts.length, reads, transfers]).toEqual([1, 0, 0]);
});

test("HappyWan authenticates mixed roles, positions and full links through withdrawal and rotation", async () => {
	key = keyOf("happywan", "reference-to-video");
	const options = createDerivedVideoDraft(row(), prompt).options;
	const manualPins = { happywan: happyWanManual.sha256 };
	let active = true;
	const snapshots: unknown[] = [];
	runtime = await open({
		manualPins,
		active: () => active,
		prompts: {
			enter: createClaimAdmission().enter,
			save: (_id, _storage, snapshot) => snapshots.push(snapshot()),
		},
	});
	const live = parseDerivedVideoRequest(request(options));
	if (!live) throw new Error("Missing mixed draft");
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error("Missing mixed Review");
	expect(JSON.stringify(review)).not.toContain("secret-link");
	expect(review.references?.at(-1)).toBe("Reference audio 1 · sound.example.org");
	expect(review.wording.references?.join(" ")).toContain("11 reference images · 1 audio reference");
	const click = parseDerivedVideoRequest(request(options, review.token), "submit");
	if (!click) throw new Error("Missing mixed click");
	const { draft } = click;
	const altered = [
		{ acceptUnknown: false },
		{ acknowledgeD4: false },
		{ draft: { ...draft, referenceAudio: undefined } },
		{ draft: { ...draft, referenceAudio: happyAudio.replace("secret-link", "other") } },
		{ draft: { ...draft, referenceAudio: happyAudio.replace("#track", "#two") } },
		{ draft: { ...draft, references: [...happyImages].reverse() } },
		{
			draft: {
				...draft,
				referenceAudio: happyImages[0],
				references: [happyAudio, ...happyImages.slice(1)],
			},
		},
	];
	for (const change of altered)
		expect(await runtime.queue.submit("owner", { ...click, ...change })).toEqual({
			error: "invalid",
		});
	manualPins.happywan = "0".repeat(64);
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	manualPins.happywan = happyWanManual.sha256;
	expect([posts.length, reads, transfers]).toEqual([0, 0, 0]);
	const result = await runtime.queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Missing mixed claim");
	const stored = await installation.use((db) =>
		db.get<{ contract: string; save_seconds: number }>(
			sql`SELECT * FROM image_job WHERE id=${result.jobId}`,
		),
	);
	if (!stored) throw new Error("Missing mixed job");
	expect(stored.save_seconds).toBe(45);
	expect(JSON.parse(stored.contract)).toMatchObject({ references: 11, referenceAudio: true });
	expect(JSON.stringify(stored)).not.toMatch(
		/secret-link|images\.example|sound\.example|media\.example/,
	);
	active = false;
	await providerStore(installation).save("poyo", "rotated", now, false, 1);
	expect(await runtime.queue.submit("owner", click)).toEqual(result);
	for (const change of altered)
		expect(await runtime.queue.submit("owner", { ...click, ...change })).toEqual({
			error: "invalid",
		});
	expect(posts).toEqual([body(options)]);
	// Run again may recover the creator's prompt and options, never the guidance links.
	expect(snapshots).toEqual([
		{
			studio: "video",
			prompt,
			draft: {
				v: 1,
				provider: key.provider,
				model: key.model,
				operation: key.operation,
				options,
				text: {},
			},
		},
	]);
});

test("HappyWan counts the UTF-8 bytes of the entire signed Queue request", async () => {
	key = keyOf("happywan", "reference-to-video");
	runtime = await open();
	const raw = request(createDerivedVideoDraft(row(), prompt).options);
	const limit = 512 * 1024;
	const references = Array.from({ length: 50 }, (_, i) =>
		`https://images.example.com/${i}?sig=`.padEnd(8192, "x"),
	);
	const draft = { ...raw.draft, references, referenceAudio: happyAudio.padEnd(8192, "y") };
	const submit = (token: string) =>
		JSON.stringify({ ...raw, draft, token, acceptUnknown: true, acknowledgeD4: true });
	// Each é adds one UTF-8 byte without changing the draft link length.
	let extra = limit - Buffer.byteLength(submit("x".repeat(166)));
	for (const [i, link] of references.entries()) {
		const count = Math.min(extra, 8000);
		references[i] = `${link.slice(0, 8192 - count)}${"é".repeat(count)}`;
		extra -= count;
	}
	const bounded = (path: string, body: string) =>
		ordinaryRequest(new Request(`http://localhost/video/${path}`, { method: "POST", body }));
	const reviewBody = JSON.stringify({ ...raw, draft });
	const value = await bounded("review", reviewBody);
	const live = value && parseDerivedVideoRequest(await value.json());
	if (!live) throw new Error("Maximum draft refused");
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error("Missing maximum Review");
	const payload = submit(review.token);
	expect(Buffer.byteLength(payload)).toBe(limit);
	expect(
		await bounded(
			"review",
			`${reviewBody}${" ".repeat(limit + 1 - Buffer.byteLength(reviewBody))}`,
		),
	).toBeNull();
	expect(await bounded("queue", `${payload} `)).toBeNull();
	expect(posts).toHaveLength(0);
	const accepted = await bounded("queue", payload);
	const click = accepted && parseDerivedVideoRequest(await accepted.json(), "submit");
	if (!click) throw new Error("Maximum Queue refused");
	expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
	expect(posts).toMatchObject([
		{ input: { reference_image_urls: references, reference_audio_urls: [draft.referenceAudio] } },
	]);
});

test("Hailuo 2.3 text binds the OpenAPI restriction until claim and replays without new evidence", async () => {
	key = keyOf("hailuo-2.3");
	now = Date.parse(bundledFeed.confirmedAt);
	let feeds: PricingFeeds = bundledPair;
	const options = { duration: 6, resolution: "1080p", prompt_optimizer: false };
	const manualPins = { ...currentManualPins };
	let withdraw = true;
	runtime = await open({
		feeds: async () => feeds,
		manualPins,
		afterWrite: () => {
			if (withdraw) manualPins["hailuo-2.3"] = "stale";
		},
	});
	const live = parseDerivedVideoRequest(request(options));
	if (!live) throw new Error("Missing draft");
	const known = await runtime.queue.review("owner", live);
	if (!("token" in known)) throw new Error("Missing price");
	expect(known.quote).toMatchObject({ status: "known", perRequest: "60" });
	feeds = {};
	expect(await runtime.queue.submit("owner", { ...live, token: known.token })).toMatchObject({
		error: "stale",
		review: { requiresConsent: true, acceptUnknown: false },
	});
	const review = await runtime.queue.review("owner", live);
	if (!("token" in review)) throw new Error("Missing Review");
	expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
	for (const bad of [
		{ ...options, duration: 10 },
		{ ...options, aspect_ratio: "16:9" },
		{ ...options, start_image_url: firstScene },
	]) {
		const draft = parseDerivedVideoRequest(request(bad));
		if (!draft) throw new Error("Missing Hailuo draft for Review");
		expect(await runtime.queue.review("owner", draft)).toEqual({ error: "invalid" });
	}
	expect(review.wording.framing).toBeNull();
	expect(review.wording.save).toContain("10 seconds");
	const click = parseDerivedVideoRequest(request(options, review.token), "submit");
	if (!click) throw new Error("Missing submit");
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await runtime.jobs.list()).toEqual([]);
	expect(posts).toEqual([]);
	withdraw = false;
	manualPins["hailuo-2.3"] = currentManualPins["hailuo-2.3"];
	const { id, click: accepted } = await queueOnce(options);
	expect(
		await installation.use((db) => db.get(sql`SELECT save_seconds FROM image_job WHERE id=${id}`)),
	).toEqual({ save_seconds: 10 });
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open({ active: () => false, manualPins: {} });
	expect(await runtime.queue.submit("owner", accepted)).toEqual({ jobId: id });
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({ library: "saved" });
	expect(posts).toEqual([body(options)]);
});

test.each(["pricing", "insert"] as const)(
	"Runway withdrawal during %s rejects the request",
	async (stage) => {
		key = keyOf("runway-gen-4.5", "reference-to-video");
		let active = true;
		runtime = await open({
			active: () => active,
			feeds: async () => {
				if (stage === "pricing") active = false;
				return {};
			},
			afterWrite: () => {
				active = false;
			},
		});
		const value = {
			...request({ aspect_ratio: "16:9", duration: 5 }),
			draft: createDerivedVideoDraft(row(), prompt, undefined, [firstScene]),
		};
		const live = parseDerivedVideoRequest(value, "review");
		if (!live) throw Error("No live request");
		const review = await runtime.queue.review("owner", live);
		if (stage === "pricing") {
			expect(review).toEqual({ error: "invalid" });
		} else {
			if (!("token" in review)) throw Error(JSON.stringify(review));
			const click = parseDerivedVideoRequest(
				{ ...value, token: review.token, acceptUnknown: true },
				"submit",
			);
			if (!click) throw Error("No click");
			const result = await runtime.queue.submit("owner", click);
			expect(posts).toBeEmpty();
			expect(await runtime.jobs.list()).toBeEmpty();
			expect(result).toEqual({ error: "stale" });
		}
	},
);
