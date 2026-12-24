// G8b and G8e. Exercise the Poyo.ai video family's D2 cases on H3 Max image references
// and Veo Official images, plus Wan 3.0 video guidance through Review, Queue, tracking, automatic Save and Gallery.
// All provider responses use offline fixtures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedanceFixture } from "../../../../../tests/fixtures/video/seedance-2-frames";
import { derivedVerifiedOperations } from "../../../shared/media-catalog/derived-verified";
import { videoQualifiedClasses } from "../../../shared/media-catalog/eligibility";
import { validateBody } from "../../../shared/media-catalog/schema";
import {
	videoQueueRowFor as composerRowFor,
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../shared/media-catalog/video-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { klingReferenceKey } from "../../../shared/video-studio/kling-references";
import { hintDisplay } from "../../../shared/video-studio/poyo-references";
import { unknownVideoPriceAcceptance } from "../../../shared/video-studio/seedance-review";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../providers/poyo/catalog/video/dispositions";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { createPoyoVideo } from "../../providers/poyo/video";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import {
	contractFrames,
	contractReader,
	contractReferences,
	contractSubjectViews,
} from "./contract";
import { createDerivedVideoQueue, parseDerivedVideoRequest, statements } from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

const start = 1_800_000_000_000;
const credential = "fixture-wan-key";
const taskId = "h3-reference-task-1";
const resultUrl = "https://cdn.example.net/h3-reference.mp4?sig=signed-result-sentinel";
const prompt = "Image 1 walks through the scene of Image 2 at dusk";
const key = {
	provider: "poyo",
	model: "h3-max",
	route: "POST /api/generate/submit",
	operation: "reference-to-video",
} as const;
const references = [
	"https://images.example.com/subject.png?sig=signed-reference-sentinel",
	"https://media.example.org/style.jpg",
];
const options = { aspect_ratio: "16:9", duration: 5, resolution: "768p" };
const row = () => {
	const found = videoQueueRowFor(key);
	if (!found) throw new Error("h3-max reference-to-video does not queue.");
	return found;
};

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

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			credits_amount: 19,
			files: [{ file_type: "video", file_url: resultUrl }],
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
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });

beforeEach(async () => {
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

async function open(
	priced = false,
	removed = false,
	manualPins?: Record<string, string>,
	prompts?: ReturnType<typeof sentinelPrompts>["claims"],
) {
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
	});
	const gallery = createGallery(installation);
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			prompts,
			manualPins,
			rows: removed ? { row: () => undefined, schemas: () => undefined } : undefined,
			feeds: async () => (priced ? { poyo: decodePoyoPricingFeed(poyo), poyoBasis } : {}),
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
const request = (
	links: readonly string[] = references,
	token?: string,
	draft: Record<string, unknown> = {},
) => ({
	draft: {
		...createDerivedVideoDraft(row(), prompt, undefined, links),
		options,
		...draft,
	},
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: token !== undefined,
	...(token !== undefined && { token }),
});
const reviewOf = async (links: readonly string[] = references, draft = {}) => {
	if (!runtime) throw new Error("No runtime.");
	const parsed = parseDerivedVideoRequest(request(links, undefined, draft), "review");
	return parsed ? runtime.queue.review("owner", parsed) : ({ error: "unparsed" } as const);
};
/** Review, accept the unknown price and Queue: one claim, its dispatch awaited. */
async function queueOnce(links: readonly string[] = references) {
	if (!runtime) throw new Error("No runtime.");
	const review = await reviewOf(links);
	if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
	const click = parseDerivedVideoRequest(request(links, review.token), "submit");
	if (!click) throw new Error("The click does not parse.");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	return { id: claimed.jobId, click, review };
}
const body = (links: readonly string[] = references) => ({
	model: "h3-max",
	input: { prompt, ...options, reference_image_urls: links, enable_safety_checker: false },
});
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

describe("H3 Max is verified for image references", () => {
	test("the class qualifies only through H3 Max's registration, and Review names it", () => {
		expect(videoQualifiedClasses()).toContain("image references");
		const without = derivedVerifiedOperations.filter(
			({ key: entry }) => entry.operation !== "reference-to-video",
		);
		expect(videoQualifiedClasses(without)).not.toContain("image references");
		expect(derivedVideoWording(row()).samePath).toBe(
			`h3-max is verified on Poyo.ai for image references from public links. Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`,
		);
		expect(row().references).toMatchObject({
			wire: "reference_image_urls",
			min: 1,
			max: 9,
			order: { promised: true },
			hint: { template: "Image {n}", first: 1 },
		});
		// Its one MP4 comes from its model page's example.
		expect(row().count).toBeNull();
	});

	test("the composer shows each slot's token: slot 1 is Image 1 and slot 9 Image 9", () => {
		const composer = composerRowFor(key);
		if (!composer?.references) throw new Error("No composer references.");
		expect(Object.keys(composer.references).sort()).toEqual(["hint", "max", "min", "order"]);
		const shown = hintDisplay(composer.references, composer.references.max);
		expect(shown && "slots" in shown && [shown.slots[0], shown.slots[8]]).toEqual([
			"Image 1",
			"Image 9",
		]);
	});

	test("its price is unknown until Poyo.ai publishes a token formula, and Review says why beside the consent", async () => {
		runtime = await open();
		const review = await reviewOf();
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.requiresConsent).toBe(true);
		expect(review.wording.price).toBe(
			"H3 Max bills reference tokens that Poyo.ai computes on its server and never takes from the request, so its price is unknown until Poyo.ai publishes a usable token formula or rate.",
		);
	});

	test("Review binds tier, ratio, count, order, hint and H3 Max's shape note", async () => {
		runtime = await open();
		const review = await reviewOf();
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.references).toEqual([
			"768p · 16:9 · 2 reference images",
			"Gallery saves clips up to 1,920 px per edge and 2,073,600 px. A clip outside Gallery's limits is still charged and stays with Poyo.ai.",
			"Poyo.ai uses the references in this order.",
			"Poyo.ai names them in the prompt as Image 1 to Image 2, in this order.",
			"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
		]);
		// Review shows each reference by its index and host, never the link.
		expect(review.references).toEqual([
			"Reference image 1 · images.example.com",
			"Reference image 2 · media.example.org",
		]);
		expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
		if (!("input" in review.preview)) throw new Error("Missing Poyo.ai request preview.");
		expect(review.preview.input).toMatchObject({
			reference_image_urls: ["[Reference image 1 URL hidden]", "[Reference image 2 URL hidden]"],
		});
		// Every bound statement is stored with the claim.
		const { id } = await queueOnce();
		const stored = await installation.use((db) =>
			db.get<{ video_terms: string; contract: string }>(
				sql`SELECT video_terms, contract FROM image_job WHERE id=${id}`,
			),
		);
		expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(statements(review.wording));
		for (const statement of [...(review.wording.references ?? []), review.wording.price])
			expect(JSON.parse(stored?.video_terms ?? "[]")).toContain(statement);
		expect(contractReferences(stored?.contract ?? null)).toBe(2);
		expect(JSON.stringify(stored)).not.toContain("signed-reference-sentinel");
	});
});

test("Flux 3.1 signs ordered public references, pricing, framing and D4, then replays without the row", async () => {
	const model = "flux-3.1/reference-to-video";
	const operationKey = { ...key, model };
	const composer = composerRowFor(operationKey);
	if (!composer) throw new Error("Missing Flux reference composer.");
	expect(composer.references).toEqual({ min: 1, max: 8 });
	expect(composer.frames).toBeUndefined();
	const links = [
		...references,
		...Array.from({ length: 6 }, (_, i) => `http://media.example.org/${i}.webp`),
	];
	const draft = createDerivedVideoDraft(composer, prompt, undefined, links);
	expect(draft.options).toEqual({ resolution: "1080p", aspect_ratio: "4:3", duration: 5 });
	const value = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
	now = Date.parse(poyo.confirmedAt);
	runtime = await open(true);
	const ninth = parse(
		{ ...value, draft: { ...draft, references: [...links, links[0]] } },
		"review",
	);
	expect(await runtime.queue.review("owner", ninth)).toEqual({ error: "invalid" });
	expect(
		parseDerivedVideoRequest({
			...value,
			draft: { ...draft, options: { ...draft.options, image_urls: links } },
		}),
	).toBeNull();
	const low = {
		...draft,
		references: [links[0]],
		options: { resolution: "720p", aspect_ratio: "16:9", duration: 20 },
	};
	expect(
		await runtime.queue.review("owner", parse({ ...value, draft: low }, "review")),
	).toMatchObject({
		quote: { status: "known", perRequest: "520" },
		wording: {
			references: expect.arrayContaining([expect.stringContaining("Poyo.ai lists 1280 × 704")]),
		},
	});
	const review = await runtime.queue.review("owner", parse(value, "review"));
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	expect(review).toMatchObject({
		quote: { status: "known", perRequest: "230" },
		requiresAcknowledgement: true,
		requiresConsent: false,
		frames: [],
		preview: {
			input: { image_urls: links.map((_, i) => `[Reference image ${i + 1} URL hidden]`) },
		},
	});
	expect(review.references?.[0]).toBe("Reference image 1 · images.example.com");
	expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
	const terms = review.wording.references?.join(" ");
	for (const wording of [
		"1080p · 4:3 · 8 reference images",
		"Black Forest Labs",
		"fhd",
		"1632 × 1216",
		"still charged",
		"does not say whether order matters",
		"20 MB",
		"duration",
	])
		expect(terms).toContain(wording);
	const click = parse({ ...value, token: review.token, acknowledgeD4: true }, "submit");
	expect(await runtime.queue.submit("owner", { ...click, acknowledgeD4: false })).toEqual({
		error: "invalid",
	});
	const changed = { ...click, draft: { ...draft, references: [...links].reverse() } };
	expect(await runtime.queue.submit("owner", changed)).toEqual({ error: "invalid" });
	expect(posts).toEqual([]);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
	const stored = await installation.use((db) =>
		db.get<{ video_terms: string; contract: string; save_seconds: number }>(
			sql`SELECT video_terms, contract, save_seconds FROM image_job WHERE id=${claim.jobId}`,
		),
	);
	expect(stored?.save_seconds).toBe(20);
	expect(JSON.parse(stored?.contract ?? "{}")).not.toHaveProperty("frameAllowance");
	expect(contractReferences(stored?.contract ?? null)).toBe(8);
	expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(statements(review.wording));
	expect(JSON.stringify(stored)).not.toContain("signed-reference-sentinel");
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open(false, true);
	expect(await runtime.queue.submit("owner", click)).toEqual(claim);
	expect((await summary(claim.jobId))?.references?.at(-1)).toBe("Reference image 8");
	expect(posts).toEqual([{ model, input: { prompt, ...draft.options, image_urls: links } }]);
	expect(transfers).toBe(0);
});

describe("MAGI-2 public image references", () => {
	const operationKey = { ...key, model: "magi-2" };
	const ten = Array.from({ length: 10 }, (_, i) =>
		i % 2 === 0 ? references[0] : "http://media.example.org/one.jpg",
	);
	const requestFor = (links: readonly string[]) => {
		const composer = composerRowFor(operationKey);
		if (!composer) throw new Error("Missing MAGI-2 reference composer.");
		expect(composer.references).toEqual({ min: 1, max: 10 });
		const draft = createDerivedVideoDraft(composer, prompt, undefined, links);
		expect(draft.options).toEqual({ aspect_ratio: "16:9", duration: 5, generate_audio: true });
		return { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
	};

	// D6 grants a second of rounding. Seedance's 1248 × 1664 exception never applies here.
	test.each([
		["16:9", [references[0]], "1920 × 1080", null, null],
		["9:16", ten, "1080 × 1920", null, null],
		["1:1", ten, null, () => retimeClip(h264Aac(), 31, 2), true],
		["4:3", ten, null, () => retimeClip(h264Aac(), 31_001, 2_000), false],
		["3:4", ten, null, () => seedanceFixture("3:4"), false],
	] as const)(
		"binds %s to Review and queues the ordered image links",
		async (ratio, links, dimensions, delivered, savable) => {
			const value = requestFor(links);
			const { draft } = value;
			draft.options.aspect_ratio = ratio;
			if (ratio === "9:16")
				Object.assign(draft.options, { duration: 4, generate_audio: false, seed: 0 });
			if (ratio === "1:1") {
				Object.assign(draft.options, { duration: 30, seed: 2147483647 });
				draft.prompt = "a".repeat(15000);
			}
			now = Date.parse(poyo.confirmedAt);
			runtime = await open(true);
			const review = await runtime.queue.review("owner", parse(value, "review"));
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review).toMatchObject({
				quote: { status: "unknown" },
				requiresAcknowledgement: true,
				requiresConsent: true,
				preview: {
					input: {
						reference_image_urls: links.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
					},
				},
			});
			expect(review.references).toEqual(
				links.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`),
			);
			expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
			expect(review.wording.price).toContain("hasn’t verified the price estimate");
			const terms = review.wording.references?.join(" ");
			expect(terms).toContain(
				`1080p · ${ratio} · ${links.length} reference image${links.length === 1 ? "" : "s"}`,
			);
			expect(terms).toContain("does not say whether order matters");
			expect(terms).toContain("directly downloadable");
			if (dimensions) expect(terms).toContain(dimensions);
			else expect(terms).not.toContain(" × ");
			const click = parse(
				{ ...value, token: review.token, acknowledgeD4: true, acceptUnknown: true },
				"submit",
			);
			const claim = await runtime.queue.submit("owner", click);
			if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
			const input = {
				prompt: draft.prompt,
				...draft.options,
				resolution: "1080p",
				reference_image_urls: links,
			};
			expect(posts).toEqual([{ model: operationKey.model, input }]);
			if (!delivered) return;
			media = () => new Response(delivered(), { headers: { "content-type": "video/mp4" } });
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(claim.jobId);
			await settle();
			const job = await summary(claim.jobId);
			expect(job).toMatchObject({
				state: "completed",
				billing: { status: "reported", credits: "19" },
			});
			if (!savable) {
				expect(job).toMatchObject({ library: "unsupported", retryable: false });
				expect(await runtime.gallery.get(claim.jobId)).toBeNull();
			} else expect(job?.library).toBe("saved");
			expect(transfers).toBe(1);
			expect(posts).toHaveLength(1);
		},
	);

	test("refuses held ratios, invalid counts, mixed media, files and controls outside the schema", async () => {
		const value = requestFor(references);
		const { draft } = value;
		runtime = await open();
		for (const patch of [
			{ references: [] },
			{ references: [...ten, references[0]] },
			{ references: ["file:///tmp/frame.png"] },
			{ references: [{ file: "local" }] },
			{ references: ["https://localhost/a.png"] },
			{ frames: references },
			{ referenceVideo: references[0] },
			{ prompt: "  " },
			{ prompt: "a".repeat(15001) },
			...[
				{ aspect_ratio: "21:9" },
				{ aspect_ratio: "auto" },
				{ duration: 3 },
				{ duration: 31 },
				{ duration: 4.5 },
				{ seed: -1 },
				{ seed: 2147483648 },
				{ seed: 1.5 },
				{ generate_audio: "true" },
				{ image_urls: references },
				{ reference_video_urls: references },
				{ reference_audio_urls: references },
			].map((overrides) => ({ options: { ...draft.options, ...overrides } })),
		]) {
			const parsed = parseDerivedVideoRequest(
				{ ...value, draft: { ...draft, ...patch } },
				"review",
			);
			if (parsed) expect(await runtime.queue.review("owner", parsed)).toEqual({ error: "invalid" });
		}
		expect(posts).toEqual([]);
	});

	test("both consents and the original order are required before the first claim", async () => {
		const value = requestFor([...references, references[0]]);
		runtime = await open();
		const review = await runtime.queue.review("owner", parse(value, "review"));
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		const accepted = { ...value, token: review.token, acknowledgeD4: true, acceptUnknown: true };
		for (const field of ["acceptUnknown", "acknowledgeD4"]) {
			const omitted = Object.fromEntries(
				Object.entries(accepted).filter(([name]) => name !== field),
			);
			for (const attempt of [omitted, { ...accepted, [field]: false }]) {
				const parsed = parseDerivedVideoRequest(attempt, "submit");
				if (parsed)
					expect(await runtime.queue.submit("owner", parsed)).toEqual({ error: "invalid" });
			}
		}
		const changed = parse(
			{
				...accepted,
				draft: { ...value.draft, references: [references[1], references[0], references[0]] },
			},
			"submit",
		);
		expect(await runtime.queue.submit("owner", changed)).toEqual({ error: "invalid" });
		expect(await runtime.jobs.list()).toEqual([]);
		expect(posts).toEqual([]);
	});
});

const standard = "wan3.0-reference-to-video";
const prime = "wan3.0-prime-reference-to-video";
const url = "https://motion.example.org/input.mov?s=signed-reference-sentinel%2B1#start";
const guidance = "Use the camera movement in Video1 for a city sunrise.";
const settings = { ...options, resolution: "720p", audio: true, seed: 0 };
function guidanceRequest(model: string, token?: string) {
	const operationKey = { ...key, model };
	return {
		operationKey,
		draft: {
			model,
			operation: key.operation,
			prompt: guidance,
			options: settings,
			referenceVideo: ` ${url} `,
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: !!token,
		...(token && { token }),
	};
}
const expectedVideo = (model: string) => ({
	model,
	input: {
		prompt: guidance,
		...settings,
		reference_video_urls: [url],
		enable_safety_checker: false,
	},
});
function parse(value: unknown, action: "review" | "submit") {
	const live = parseDerivedVideoRequest(value, action);
	if (!live) throw new Error("Guidance request did not parse");
	return live;
}
async function guidanceReview(model: string) {
	if (!runtime) throw new Error("No runtime");
	const review = await runtime.queue.review("owner", parse(guidanceRequest(model), "review"));
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	return review;
}
async function queueVideo(model: string) {
	if (!runtime) throw new Error("No runtime");
	const review = await guidanceReview(model);
	const click = parse(guidanceRequest(model, review.token), "submit");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	return { id: claimed.jobId, click, review };
}
describe.each([standard, prime])("%s public video guidance", (model) => {
	test.each(["input echo", "damaged contract", "truncated proof"])(
		"after restart, %s allows replay and billing but no media",
		async (problem) => {
			runtime = await open();
			const { id, click } = await queueVideo(model);
			if (problem === "damaged contract")
				await installation.use((db) =>
					db.run(sql`UPDATE image_job SET contract='{' WHERE id=${id}`),
				);
			if (problem === "truncated proof")
				await installation.use((db) =>
					db.run(
						sql`UPDATE image_job SET binding=substr(binding,1,length(binding)-1) WHERE id=${id}`,
					),
				);
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open(false, true);
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			const output = problem === "input echo" ? url.split("#")[0] : resultUrl;
			status = () =>
				Response.json({
					code: 200,
					data: {
						task_id: taskId,
						status: "finished",
						credits_amount: 19,
						files: [{ file_type: "video", file_url: output }],
					},
				});
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			const job = await summary(id);
			expect(job?.billing).toMatchObject({ status: "reported", credits: "19" });
			expect([posts.length, reads, transfers, job?.library]).toEqual([1, 1, 0, "unsupported"]);
		},
	);

	test("a fresh rate is informational, consent covers the precise role and signed video URL", async () => {
		now = Date.parse(poyo.confirmedAt);
		runtime = await open(true);
		const review = await guidanceReview(model);
		expect(review).toMatchObject({
			quote: { status: "unknown" },
			requiresConsent: true,
			acceptUnknown: false,
			references: ["Reference video · motion.example.org"],
			preview: { input: { reference_video_urls: ["[Reference video URL hidden]"] } },
		});
		expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
		expect(review.quote).toMatchObject({
			advertisedSecondRate: { credits: model === standard ? "20" : "28" },
		});
		expect(review.wording.price).toContain("billed second");
		expect(review.wording.acceptance).toBe(unknownVideoPriceAcceptance);
		expect(review.wording.references?.[0]).toBe("720p · 16:9 · 1 reference video");
		expect(review.wording.references?.join(" ")).toContain("MOV");
		expect(review.wording.references?.join(" ")).toContain("Extend");
		expect(review.wording.references?.join(" ")).not.toContain("image references");
		expect(review.wording.samePath).toContain(standard);
		expect(review.wording.samePath).toContain(videoQueueRevisionDate);
		if (model === prime) expect(review.wording.samePath).toContain("not tested individually");
		const click = guidanceRequest(model, review.token);
		const { referenceVideo, ...rest } = click.draft;
		const image = { ...click, draft: { ...rest, references: [referenceVideo] } };
		for (const value of [
			image,
			{ ...click, acceptUnknown: false },
			{ ...click, draft: { ...rest, referenceVideo: `${url}1` } },
		])
			expect(await runtime.queue.submit("owner", parse(value, "submit"))).toEqual({
				error: "invalid",
			});
		const imageReview = await runtime.queue.review(
			"owner",
			parse({ ...image, token: undefined, acceptUnknown: false }, "review"),
		);
		expect(imageReview).toMatchObject({ quote: { status: "known" } });
		if ("token" in imageReview)
			expect(
				await runtime.queue.submit(
					"owner",
					parse({ ...click, token: imageReview.token }, "submit"),
				),
			).toEqual({ error: "invalid" });
		expect(posts).toHaveLength(0);
		await queueVideo(model);
		expect(posts).toEqual([expectedVideo(model)]);
	});
	test("a prior image claim replays unchanged after restart without the catalog row", async () => {
		runtime = await open();
		const {
			draft: { referenceVideo, ...rest },
			...value
		} = guidanceRequest(model);
		const image = { ...value, draft: { ...rest, references: [referenceVideo] } };
		const review = await runtime.queue.review("owner", parse(image, "review"));
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		const click = parse({ ...image, token: review.token, acceptUnknown: true }, "submit");
		const claimed = await runtime.queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open(false, true);
		expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
		expect((await summary(claimed.jobId))?.references).toEqual(["Reference image 1"]);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({ input: { reference_image_urls: [url] } });
	});
	test("480p at both output limits uses the billed-second rate and preserves optional settings", async () => {
		now = Date.parse(poyo.confirmedAt);
		runtime = await open(true);
		const value = guidanceRequest(model);
		for (const duration of [2, 15]) {
			const options = { ...settings, duration, resolution: "480p", seed: 2147483647, audio: false };
			const draft = {
				...value.draft,
				options,
				referenceVideo: "http://cdn.example.org/source.mp4",
			};
			const review = await runtime.queue.review("owner", parse({ ...value, draft }, "review"));
			expect(review).toMatchObject({
				quote: {
					status: "unknown",
					advertisedSecondRate: { credits: model === standard ? "10" : "13.6" },
				},
				preview: { input: options },
				requiresConsent: true,
			});
		}
		expect(posts).toHaveLength(0);
	});
	test.each(["MOV", "multiple"])("a billed %s result never enters Gallery", async (problem) => {
		runtime = await open();
		const { id } = await queueVideo(model);
		const file = { file_type: "video", file_url: resultUrl };
		status = () =>
			Response.json({
				code: 200,
				data: {
					task_id: taskId,
					status: "finished",
					credits_amount: 19,
					files: problem === "multiple" ? [file, file] : [file],
				},
			});
		media = () => {
			const bytes = Buffer.from(h264Aac());
			bytes.write("qt  ", 8);
			return new Response(bytes);
		};
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		const job = await summary(id);
		expect(job?.billing).toMatchObject({ status: "reported", credits: "19" });
		expect(job?.library).not.toBe("saved");
		expect(await runtime.gallery.get(id)).toBeNull();
		expect(transfers).toBe(problem === "multiple" ? 0 : 1);
		expect(posts).toHaveLength(1);
	});
	test("expiry of the informational rate invalidates consent without dispatch", async () => {
		now = Date.parse(poyo.confirmedAt);
		runtime = await open(true);
		const review = await guidanceReview(model);
		now += 31 * 86400_000;
		expect(
			await runtime.queue.submit("owner", parse(guidanceRequest(model, review.token), "submit")),
		).toMatchObject({
			error: "stale",
			review: { quote: { status: "unknown" }, requiresConsent: true, acceptUnknown: false },
		});
		expect(posts).toHaveLength(0);
	});
	test("bad roles, malformed links and options never reach the provider", async () => {
		runtime = await open();
		const value = guidanceRequest(model);
		for (const extra of [
			{ referenceVideo: [url] },
			{ references: [url] },
			{ frames: [] },
			{ referenceVideo: "http://user@example.com" },
			{ referenceVideo: "http://localhost" },
			{ referenceVideo: "" },
			{ prompt: " " },
			...[1, 16, 30].map((duration) => ({ options: { ...settings, duration } })),
			{ options: { ...settings, resolution: "4k" } },
			{ options: { ...settings, aspect_ratio: "adaptive" } },
			{ options: { ...settings, reference_image_urls: [] } },
		]) {
			const parsed = parseDerivedVideoRequest({ ...value, draft: { ...value.draft, ...extra } });
			if (parsed)
				expect(await runtime.queue.review("owner", parsed)).toMatchObject({ error: "invalid" });
		}
		expect(
			parseDerivedVideoRequest({
				...value,
				operationKey: key,
				draft: { ...value.draft, model: key.model },
			}),
		).toBeNull();
		expect(posts).toHaveLength(0);
	});
});
const veoModels = ["veo3.1-fast-official", "veo3.1-quality-official"] as const;
const veoLinks = [...references, references[0]];
function veoRequest(model: string) {
	const operationKey = { ...key, model };
	const row = composerRowFor(operationKey);
	if (!row) throw Error(model);
	return {
		operationKey,
		draft: createDerivedVideoDraft(
			row,
			prompt,
			undefined,
			veoLinks.map((link) => ` ${link} `),
		),
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
}
async function queueVeo(model: string) {
	if (!runtime) throw Error("No runtime");
	const request = veoRequest(model);
	const review = await runtime.queue.review("owner", parse(request, "review"));
	if (!("token" in review)) throw Error(JSON.stringify(review));
	const click = parse({ ...request, token: review.token, acceptUnknown: true }, "submit");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw Error(JSON.stringify(claimed));
	return { id: claimed.jobId, click, review };
}
test.each(veoModels)(
	"%s refuses missing unknown-price consent and forged reference settings before transfer",
	async (model) => {
		runtime = await open();
		const request = veoRequest(model);
		const { queue } = runtime;
		const review = await queue.review("owner", parse(request, "review"));
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.requiresConsent).toBe(true);
		const click = parse({ ...request, token: review.token }, "submit");
		expect(await queue.submit("owner", click)).toEqual({ error: "invalid" });
		for (const extra of [
			{ references },
			{ references: [...veoLinks, references[1]] },
			{ frames: references },
			{ options: { ...request.draft.options, duration: 4 } },
			{ options: { ...request.draft.options, generation_type: "frame" } },
		]) {
			const changed = parseDerivedVideoRequest(
				{
					...request,
					draft: { ...request.draft, ...extra },
					token: review.token,
					acceptUnknown: true,
				},
				"submit",
			);
			if (changed) expect(await queue.submit("owner", changed)).toHaveProperty("error");
		}
		expect(posts).toHaveLength(0);
	},
);
test.each(veoModels)(
	"%s signs exactly three ordered references and refuses a stale manual",
	async (model) => {
		const manualPins: Record<string, string> = { [model]: currentManualPins[model] };
		now = Date.parse(poyo.confirmedAt);
		runtime = await open(true, false, manualPins);
		const { queue } = runtime;
		const request = veoRequest(model);
		const review = await queue.review("owner", parse(request, "review"));
		if (!("token" in review)) throw Error(JSON.stringify(review));
		expect(review.quote).toMatchObject({
			status: "known",
			perRequest: model === veoModels[0] ? "120" : "384",
		});
		expect(review.references).toEqual([
			"Reference image 1 · images.example.com",
			"Reference image 2 · media.example.org",
			"Reference image 3 · images.example.com",
		]);
		expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
		expect(review.wording.references?.[0]).toBe("1080p · 16:9 · 3 reference images");
		const click = parse({ ...request, token: review.token }, "submit");
		for (const links of [
			[references[1], references[0], references[0]],
			[...references, references[1]],
		]) {
			expect(
				await queue.submit("owner", { ...click, draft: { ...click.draft, references: links } }),
			).toEqual({ error: "invalid" });
		}
		delete manualPins[model];
		expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(posts).toHaveLength(0);
		manualPins[model] = currentManualPins[model];
		const claimed = await queue.submit("owner", click);
		if (!("jobId" in claimed)) throw Error(JSON.stringify(claimed));
		const stored = await installation.use((db) =>
			db.get<{ video_terms: string; contract: string }>(
				sql`SELECT video_terms,contract FROM image_job WHERE id=${claimed.jobId}`,
			),
		);
		expect(contractReferences(stored?.contract ?? null)).toBe(3);
		expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(statements(review.wording));
		expect(JSON.stringify(stored)).not.toContain("signed-reference-sentinel");
	},
);
describe.each(["image", "video", ...veoModels])("D2 on Poyo.ai public %s references", (kind) => {
	const model = kind === "image" ? key.model : kind === "video" ? standard : kind;
	const send =
		kind === "image"
			? queueOnce
			: kind === "video"
				? () => queueVideo(standard)
				: () => queueVeo(model);
	const sentBody =
		kind === "image"
			? body
			: kind === "video"
				? () => expectedVideo(standard)
				: () => ({
						model,
						input: {
							prompt,
							image_urls: veoLinks,
							generation_type: "reference",
							resolution: "1080p",
							aspect_ratio: "16:9",
							duration: 8,
							sound: true,
							enable_safety_checker: false,
						},
					});
	const labels =
		kind === "video"
			? ["Reference video"]
			: (kind === "image" ? references : veoLinks).map((_, i) => `Reference image ${i + 1}`);
	test("acceptance: ordered references, an explicit ratio, one POST, then Save", async () => {
		runtime = await open();
		const { id } = await send();
		expect(posts).toEqual([sentBody()]);
		const sent = posts[0] as { input: Record<string, unknown> };
		if (kind === "image" || kind === "video") expect(sent.input.image_urls).toBeUndefined();
		const schemas = queueSchemas({ ...key, model });
		if (!schemas) throw new Error("No schemas.");
		expect(
			validateBody(schemas, sent.input, reviewedRules, {
				model,
				operation: "reference-to-video",
				dispositions: videoDispositions,
			}),
		).toEqual([]);
		const job = await summary(id);
		expect(job).toMatchObject({ state: "waiting", taskId });
		expect(job?.references).toEqual(labels);
		expect(JSON.stringify(await runtime.jobs.list())).not.toContain("signed-reference-sentinel");
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});

	test("confirmed rejection: an unusable reference is refused once, named as a reference, and never resent", async () => {
		submit = () =>
			Response.json({ code: 400, error: { type: "file_format_error", message: "unreadable" } });
		runtime = await open();
		const { id, click } = await send();
		expect(await summary(id)).toMatchObject({
			state: "rejected",
			retryable: false,
			message:
				kind === "video"
					? expect.stringContaining("MP4 or MOV")
					: "The provider refused a reference image before creating a task. Check that each URL is public and readable.",
		});
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toEqual([sentBody()]);
	});

	test("uncertain submission: an unreadable answer leaves the job unknown and it is never resubmitted", async () => {
		submit = () => new Response("upstream", { status: 502 });
		runtime = await open();
		const { id, click } = await send();
		expect(await summary(id)).toMatchObject({ state: "unknown" });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		now += 60_000;
		await runtime.jobs.refresh(id);
		expect(posts).toEqual([sentBody()]);
		expect(reads).toBe(0);
	});

	test("throttling: the limiter's answer closes the submit gate and nothing is sent again", async () => {
		submit = () =>
			Response.json(
				{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
				{ status: 429, headers: { "retry-after": "30" } },
			);
		runtime = await open();
		const { id } = await send();
		expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
		expect(posts).toEqual([sentBody()]);
	});

	test("expiry: automatic reads stop at the window, and Refresh reads the same task's status only", async () => {
		runtime = await open();
		const { id } = await send();
		now += 121_000;
		await runtime.jobs.resume();
		expect(await summary(id)).toMatchObject({ state: "waiting", canRefresh: true });
		status = finished;
		await runtime.jobs.refresh(id);
		await settle();
		expect(reads).toBe(1);
		expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
		expect(posts).toHaveLength(1);
	});

	test("failed download: three CDN failures, then Retry download saves with no POST", async () => {
		media = () => new Response(null, { status: 404 });
		runtime = await open();
		const { id } = await send();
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
		const { id, click } = await send();
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open(false, true);
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await runtime.queue.submit("other", click)).toEqual({ error: "invalid" });
		expect((await summary(id))?.references).toEqual(labels);
		expect(posts).toEqual([sentBody()]);
	});
});
describe("H3 Max reference results", () => {
	test("1080p 3:4 counts repeated inputs and queues once even when Gallery rejects the delivered size", async () => {
		// A valid 1248 × 1664 clip, qualified only for the matching Seedance 2 text cell.
		media = () =>
			new Response(seedanceFixture("3:4"), { headers: { "content-type": "video/mp4" } });
		runtime = await open();
		const links = [...references, references[0]];
		const draft = { options: { ...options, resolution: "1080p", aspect_ratio: "3:4" } };
		const review = await reviewOf(links, draft);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.references?.[0]).toBe("1080p · 3:4 · 3 reference images");
		const click = parse(request(links, review.token, draft), "submit");
		const claimed = await runtime.queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
		expect(posts[0]).toMatchObject({ input: { ...draft.options, reference_image_urls: links } });
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(claimed.jobId);
		await settle();
		const job = await summary(claimed.jobId);
		expect(job?.billing).toMatchObject({ status: "reported", credits: "19" });
		expect(job?.library).not.toBe("saved");
		expect(job?.state).toBe("completed");
		expect(await runtime.gallery.get(claimed.jobId)).toBeNull();
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});
});

describe("zero POSTs for every request H3 Max's references refuse", () => {
	const nine = Array.from({ length: 9 }, (_, index) => `https://images.example.com/${index}.png`);
	test("no reference, an empty list, ten references, a non-public link, frames or video beside them, or adaptive", async () => {
		runtime = await open();
		// An empty list never parses, as an empty frame list does not.
		expect(parseDerivedVideoRequest(request([]))).toBeNull();
		// Ten references parse under the class ceiling, and H3 Max's own 9 refuses them.
		expect(
			parseDerivedVideoRequest(request([...nine, "https://images.example.com/9.png"])),
		).not.toBeNull();
		for (const [name, links, draft] of [
			["no reference", [], {}],
			["ten references", [...nine, "https://images.example.com/9.png"], {}],
			["a link without a public host", ["http://localhost/a.png"], {}],
			["a link with credentials", ["https://user:pass@images.example.com/a.png"], {}],
			["frames beside references", references, { frames: ["https://images.example.com/f.png"] }],
			[
				"a video option beside references",
				references,
				{ options: { ...options, reference_video_urls: "https://v.example.com/a.mp4" } },
			],
			["adaptive", references, { options: { ...options, aspect_ratio: "adaptive" } }],
		] as const)
			expect([name, await reviewOf(links, draft)]).toEqual([
				name,
				expect.objectContaining({ error: expect.any(String) }),
			]);
		// The parser refuses the empty list before Review (`reviewOf` answers "unparsed").
		expect(await reviewOf([])).toEqual({ error: "unparsed" });
		expect(await reviewOf(nine)).toHaveProperty("token");
		expect(posts).toEqual([]);
	});

	test("missing consent, and a changed or reordered link after Review", async () => {
		runtime = await open();
		const review = await reviewOf();
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		const without = parseDerivedVideoRequest(
			{ ...request(references, review.token), acceptUnknown: false },
			"submit",
		);
		expect(await runtime.queue.submit("owner", without as never)).toEqual({ error: "invalid" });
		for (const links of [
			[references[1], references[0]],
			[references[0], "https://media.example.org/other.jpg"],
		]) {
			const changed = parseDerivedVideoRequest(request(links, review.token), "submit");
			expect(await runtime.queue.submit("owner", changed as never)).toEqual({ error: "invalid" });
		}
		expect(posts).toEqual([]);
	});

	test("stale consent: a price that changes after Review makes the claim stale", async () => {
		runtime = await open();
		const review = await reviewOf();
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		await runtime.close();
		runtime = undefined;
		// The key is replaced after Review: its record no longer matches.
		await providerStore(installation).save("poyo", "another-key", now, false, 1);
		runtime = await open();
		const click = parseDerivedVideoRequest(request(references, review.token), "submit");
		expect(await runtime.queue.submit("owner", click as never)).toMatchObject({ error: "stale" });
		expect(posts).toEqual([]);
	});
});

test.each([1, 10])(
	"Kling 4.0 signs and replays %i ordered public images without retaining links",
	async (count) => {
		const model = "kling-4.0";
		const operationKey = { ...key, model };
		const composer = composerRowFor(operationKey);
		if (!composer) throw new Error("Missing Kling reference composer");
		const links = Array.from({ length: count }, (_, i) => references[i % 2]);
		const text = "Use @Image1 and @image_1 together";
		const draft = createDerivedVideoDraft(
			composer,
			text,
			undefined,
			links.map((link) => ` ${link} `),
		);
		expect(draft.options).toEqual({ duration: 5, resolution: "1080p", aspect_ratio: "16:9" });
		const value = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
		now = Date.parse(poyo.confirmedAt);
		runtime = await open(count === 10);
		const { queue } = runtime;
		for (const change of [
			{ references: [] },
			{ references: [...Array(11).fill(links[0])] },
			{ references: [{ file: "local" }] },
			{ references: ["file:///tmp/image.png"] },
			{ references: [null] },
			{ frames: [links[0]] },
			{ referenceVideo: links[0] },
			...[
				{ aspect_ratio: "auto" },
				{ resolution: "720p", aspect_ratio: "auto" },
				{ aspect_ratio: "21:9" },
				{ duration: null },
				{ callback_url: links[0] },
				{ image_urls: links },
				{ enable_safety_checker: false },
			].map((overrides) => ({ options: { ...draft.options, ...overrides } })),
		]) {
			const candidate = parseDerivedVideoRequest(
				{ ...value, draft: { ...draft, ...change } },
				"review",
			);
			if (candidate) expect(await queue.review("owner", candidate)).toEqual({ error: "invalid" });
		}
		const review = await queue.review("owner", parse(value, "review"));
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review).toMatchObject({
			quote: count === 10 ? { status: "known", perRequest: "212.5" } : { status: "unknown" },
			requiresConsent: count === 1,
			requiresAcknowledgement: true,
			references: links.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`),
			preview: {
				input: {
					reference_image_urls: links.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
				},
			},
		});
		const signed = statements(review.wording).join(" ");
		for (const part of [
			"1080p",
			"16:9",
			"5 seconds",
			"SDR",
			`@Image${count}`,
			"30 MB",
			"300 px",
			"2:5",
			"11,000",
			"charged",
		])
			expect(signed).toContain(part);
		expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
		const click = parse(
			{
				...value,
				token: review.token,
				acceptUnknown: count === 1,
				...(count === 10 && { acceptTerms: true }),
				acknowledgeD4: true,
			},
			"submit",
		);
		for (const altered of [
			{ ...click, acknowledgeD4: false },
			...(count === 1
				? [{ ...click, acceptUnknown: false }]
				: [
						{ ...click, acceptTerms: false },
						{ ...click, draft: { ...draft, references: [...links].reverse() } },
					]),
			{ ...click, draft: { ...draft, references: [`${links[0]}-edit`, ...links.slice(1)] } },
		])
			expect(await queue.submit("owner", altered)).toEqual({ error: "invalid" });
		expect(posts).toEqual([]);
		const claim = await queue.submit("owner", click);
		if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
		const stored = await installation.use((db) =>
			db.get<{ video_terms: string; contract: string }>(
				sql`SELECT video_terms,contract FROM image_job WHERE id=${claim.jobId}`,
			),
		);
		expect(contractReferences(stored?.contract ?? null)).toBe(count);
		expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(statements(review.wording));
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open(false, true);
		expect(await runtime.queue.submit("owner", click)).toEqual(claim);
		const job = await summary(claim.jobId);
		expect(job?.references).toEqual(links.map((_, i) => `Reference image ${i + 1}`));
		expect(JSON.stringify({ stored, job })).not.toMatch(
			/images\.example|media\.example|signed-reference-sentinel/,
		);
		expect(posts).toEqual([
			{
				model,
				input: {
					prompt: text,
					...draft.options,
					dynamic_range: "sdr",
					reference_image_urls: links,
				},
			},
		]);
		expect(transfers).toBe(0);
	},
);

const opening = "https://opening.example.org/first?sig=private-opening#frame";
const cast = ["front", "left", "front", "right", "back"].map(
	(name) => `http://cast.example.org/${name}?sig=private-view#${name}`,
);
const grouped = [cast.slice(0, 2), cast.slice(2)];
const klingPrompt = "Move @Element1 past @Element2 in @Image1 and @image_1";
function klingRequest(start: boolean, subjects: boolean, resolution = "1080p") {
	const composer = composerRowFor(klingReferenceKey);
	if (!composer) throw new Error("Missing Kling reference composer");
	const draft = createDerivedVideoDraft(composer, klingPrompt, undefined, references);
	draft.options.resolution = resolution;
	if (start) draft.startImage = ` ${opening} `;
	if (subjects) draft.subjects = grouped.map((group) => group.map((url) => ` ${url} `));
	return { draft, operationKey: klingReferenceKey, count: 1, retryLimit: 0, acceptUnknown: false };
}

for (const [start, subjects, priced] of [
	[true, false, true],
	[false, true, false],
	[true, true, true],
	[true, true, false],
] as const)
	test(`Kling reference Review and replay with start=${start} subjects=${subjects} fresh rate=${priced}`, async () => {
		now = Date.parse(poyo.confirmedAt);
		const value = klingRequest(start, subjects, start && subjects ? "1080p" : "720p");
		const { draft } = value;
		const flat = draft.subjects?.flat() ?? [];
		const sentinel = sentinelPrompts(installation);
		const privateMedia = [
			"opening.example.org",
			"cast.example.org",
			"private-opening",
			"private-view",
			"signed-reference-sentinel",
			"images.example.com",
			"media.example.org",
		];
		try {
			if (!priced) await sentinel.turnOffAndExpectNone(privateMedia);
			runtime = await open(priced, false, undefined, sentinel.claims);
			const { queue } = runtime;
			const review = await queue.review("owner", parse(value, "review"));
			if (!("token" in review)) throw new Error("No Kling Review");
			expect(review).toMatchObject({
				blockers: [],
				requiresAcknowledgement: true,
				requiresConsent: !priced,
				quote: priced
					? { status: "known", perRequest: start && subjects ? "212.5" : "142.5" }
					: { status: "unknown" },
				frames: start ? ["Starting frame · opening.example.org"] : [],
				references: [
					"Reference image 1 · images.example.com",
					"Reference image 2 · media.example.org",
					...(subjects
						? [
								"@Element1 · view 1 (front) · cast.example.org",
								"@Element1 · view 2 · cast.example.org",
								"@Element2 · view 1 (front) · cast.example.org",
								"@Element2 · view 2 · cast.example.org",
								"@Element2 · view 3 · cast.example.org",
							]
						: []),
				],
			});
			expect(JSON.stringify(review)).not.toMatch(
				/private-opening|private-view|signed-reference-sentinel|#frame/,
			);
			if (subjects)
				expect(review.preview).toMatchObject({
					input: {
						kling_elements: grouped.map((urls, i) => ({
							element_input_urls: urls.map(
								(_, j) => `[@Element${i + 1} · view ${j + 1}${j ? "" : " (front)"} URL hidden]`,
							),
						})),
					},
				});
			const signed = statements(review.wording).join(" ");
			for (const part of [
				videoQueueRevisionDate,
				"Offline fixtures",
				"balance endpoint",
				"per-key model access",
				"full links",
				"30 MB",
				"selected ratio",
				"30 seconds",
				`${2 + Number(start) + (subjects ? 5 : 0)} of 10 public links`,
				`${2 + Number(start) + (subjects ? 2 : 0)} of 15 provider assets`,
			])
				expect(signed).toContain(part);
			const click = parse(
				{
					...value,
					token: review.token,
					acknowledgeD4: true,
					acceptUnknown: !priced,
					...(priced && { acceptTerms: true }),
				},
				"submit",
			);
			for (const altered of [
				{ ...click, acknowledgeD4: false },
				priced ? { ...click, acceptTerms: false } : { ...click, acceptUnknown: false },
				{ ...click, draft: { ...draft, references: [...references].reverse() } },
				...(start
					? [
							{
								...click,
								draft: {
									...draft,
									startImage: references[0],
									references: [opening, references[1]],
								},
							},
						]
					: []),
				...(subjects
					? [
							[...(draft.subjects ?? [])].reverse(),
							[flat.slice(0, 3), flat.slice(3)],
							[[cast[1], cast[0]], grouped[1]],
							[[cast[0], `${cast[1]}edited`], grouped[1]],
						].map((subjects) => ({ ...click, draft: { ...draft, subjects } }))
					: []),
			])
				expect(await queue.submit("owner", altered)).toEqual({ error: "invalid" });
			expect(posts).toEqual([]);
			const claim = await queue.submit("owner", click);
			if (!("jobId" in claim)) throw new Error("No Kling claim");
			const stored = await installation.use((db) =>
				db.get<{ contract: string; video_terms: string }>(
					sql`SELECT contract,video_terms FROM image_job WHERE id=${claim.jobId}`,
				),
			);
			if (!stored) throw new Error("Missing claim");
			expect(JSON.parse(stored.video_terms)).toEqual(statements(review.wording));
			expect(contractReader(stored.contract, "video", "poyo", klingReferenceKey)).toBe("current");
			expect(contractReferences(stored.contract)).toBe(2);
			expect(contractFrames(stored.contract)).toEqual(start ? ["start"] : undefined);
			expect(contractSubjectViews(stored.contract)).toEqual(subjects ? [2, 3] : undefined);
			if (start && subjects && priced)
				for (const patch of [
					{ frames: ["end"] },
					{ frames: ["start", "end"] },
					{ statusRoute: null },
					{ result: null },
					{ rowDigest: null },
					{ rowDigest: "invalid" },
					{ revision: "invalid" },
					{ subjectViews: [] },
					{ subjectViews: [1, 2] },
					{ subjectViews: [2, 5] },
					{ subjectViews: [4, 4] },
					{ referenceAudio: false },
					{ shared: { "2": 1 } },
					{ mediaCounts: { video: 1 } },
					{ references: 0 },
					{ referenceVideo: true },
					{ operationKey: { ...klingReferenceKey, model: "kling-4.0-flash" } },
				]) {
					const bad = JSON.stringify({ ...JSON.parse(stored.contract), ...patch });
					expect(contractReader(bad, "video", "poyo", klingReferenceKey)).toBe("held");
					expect([contractReferences(bad), contractSubjectViews(bad), contractFrames(bad)]).toEqual(
						[undefined, undefined, undefined],
					);
				}
			expect(posts).toEqual([
				{
					model: "kling-4.0",
					input: {
						prompt: klingPrompt,
						...draft.options,
						dynamic_range: "sdr",
						reference_image_urls: references,
						...(start && { image_urls: [opening] }),
						...(subjects && {
							kling_elements: grouped.map((element_input_urls) => ({ element_input_urls })),
						}),
					},
				},
			]);
			await sentinel.settle();
			if (priced) {
				const saved = await sentinel.store.read(claim.jobId);
				expect(saved?.prompt).toBe(klingPrompt);
				const snapshot = JSON.parse(saved?.draft ?? "null");
				expect(snapshot).toEqual({
					v: 1,
					provider: "poyo",
					model: "kling-4.0",
					operation: "reference-to-video",
					options: draft.options,
					text: {},
				});
				const next = videoPrefill(snapshot, klingPrompt);
				expect(next).toMatchObject({
					derived: klingReferenceKey,
					options: draft.options,
					message: expect.stringContaining("Attach"),
				});
				const composer = composerRowFor(klingReferenceKey);
				if (!composer) throw new Error("Missing composer");
				expect(createDerivedVideoDraft(composer, next.draft.prompt)).toEqual({
					model: klingReferenceKey.model,
					operation: klingReferenceKey.operation,
					prompt: klingPrompt,
					references: [""],
					options: expect.anything(),
				});
				await sentinel.turnOffAndExpectNone([...privateMedia, klingPrompt]);
			} else await sentinel.expectNone([...privateMedia, klingPrompt]);
			sentinel.expectQuiet(privateMedia);
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open(false, true);
			expect(await runtime.queue.submit("owner", click)).toEqual(claim);
			const job = await summary(claim.jobId);
			expect(job?.references).toEqual([
				"Reference image 1",
				"Reference image 2",
				...(subjects ? ["@Element1 · 2 views", "@Element2 · 3 views"] : []),
			]);
			for (const marker of privateMedia)
				expect(JSON.stringify({ stored, job })).not.toContain(marker);
			expect(posts).toHaveLength(1);
			expect(transfers).toBe(0);
		} finally {
			await sentinel.close();
		}
	});

test.each(["price", "manual", "key"] as const)(
	"Kling mixed references stale on %s change before claim",
	async (change) => {
		now = Date.parse(poyo.confirmedAt);
		const pins: Record<string, string> = { "kling-4.0": currentManualPins["kling-4.0"] };
		runtime = await open(true, false, pins);
		const value = klingRequest(true, true);
		const review = await runtime.queue.review("owner", parse(value, "review"));
		if (!("token" in review)) throw new Error("Review failed");
		const click = parse(
			{ ...value, token: review.token, acknowledgeD4: true, acceptTerms: true },
			"submit",
		);
		if (change === "price") now += pricingMaxAgeMs + 1;
		if (change === "manual") pins["kling-4.0"] = "0".repeat(64);
		if (change === "key")
			await providerStore(installation).save("poyo", "replacement", now, false, 1);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(posts).toEqual([]);
	},
);

test("Kling additions reject local slots, malformed subjects, private links and other keys before dispatch", async () => {
	const value = klingRequest(true, true);
	const { draft } = value;
	for (const link of [
		null,
		1,
		"",
		{},
		{ kind: "file", stage: "secret" },
		"HTTP://host.example.org/",
		"data:image/png,abc",
		"https://user@public.example.org/a",
		"http://127.0.0.1/x",
		opening.padEnd(8193),
	]) {
		for (const patch of [
			{ startImage: link },
			{ references: [link] },
			{ subjects: [[cast[1], link]] },
		])
			expect(parseDerivedVideoRequest({ ...value, draft: { ...draft, ...patch } })).toBeNull();
	}
	for (const patch of [
		{ subjects: [] },
		{ subjects: [[]] },
		{ subjects: [cast] },
		{ subjects: [{ id: 1 }] },
		{ subjects: [{ element_input_urls: cast }] },
		{ startImage: [opening] },
		{ frames: [opening] },
		{ references: Array(5).fill(opening) },
		{ subjects: Array(5).fill(cast.slice(0, 2)) },
		{ references: [] },
		{ referenceVideo: opening },
		{ audio: opening },
		{ referenceAudio: opening },
	]) {
		expect(parseDerivedVideoRequest({ ...value, draft: { ...draft, ...patch } })).toBeNull();
	}
	for (const model of ["kling-4.0-flash", "kling-o3/4K", "h3-max", "happywan"])
		expect(
			parseDerivedVideoRequest({
				...value,
				operationKey: { ...klingReferenceKey, model },
				draft: { ...draft, model },
			}),
		).toBeNull();
	const adapter = createPoyoVideo(fetch);
	expect(
		await adapter.submit(
			"fixture",
			{ model: "kling-4.0", input: null } as never,
			klingReferenceKey,
		),
	).toEqual({ kind: "rejected", reason: "validation" });
	const input = {
		prompt: klingPrompt,
		...draft.options,
		dynamic_range: "sdr",
		reference_image_urls: references,
		image_urls: [opening],
		kling_elements: grouped.map((element_input_urls) => ({ element_input_urls })),
	};
	for (const patch of [
		{ image_urls: [opening, opening] },
		{ kling_elements: [{ id: 1 }] },
		{ kling_elements: [{ element_input_urls: [opening, ` ${opening}`] }] },
		{ aspect_ratio: "auto" },
		{ enable_safety_checker: false },
		{ reference_image_urls: [] },
	])
		expect(
			await adapter.submit(
				"fixture",
				{ model: "kling-4.0", input: { ...input, ...patch } } as never,
				klingReferenceKey,
			),
		).toEqual({ kind: "rejected", reason: "validation" });
	expect(posts).toEqual([]);
});

test("Runway signs one reference, excludes its address from Save and replays after withdrawal", async () => {
	const model = "runway-gen-4.5";
	const operationKey = { ...key, model };
	const composer = composerRowFor(operationKey);
	if (!composer) throw new Error("Missing Runway reference composer.");
	expect(composer.references).toEqual({ min: 1, max: 1 });
	expect(composer.frames).toBeUndefined();
	const links = [`${references[0]}#private`];
	const draft = createDerivedVideoDraft(composer, prompt, undefined, links);
	expect(draft.options).toEqual({ aspect_ratio: "16:9", duration: 5 });
	const value = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
	now = Date.parse(poyo.confirmedAt);
	runtime = await open(true);
	for (const invalid of [
		{ references: [] },
		{ references },
		{ frames: links },
		{ references: ["http://127.0.0.1/image"] },
		{ prompt: "x".repeat(1801) },
		{ options: { ...draft.options, seed: 1.5 } },
		{ options: { ...draft.options, image_urls: links } },
		{ options: { ...draft.options, reference_video_urls: links } },
	]) {
		const parsed = parseDerivedVideoRequest(
			{ ...value, draft: { ...draft, ...invalid } },
			"review",
		);
		if (parsed) expect(await runtime.queue.review("owner", parsed)).toEqual({ error: "invalid" });
	}
	expect(
		await runtime.queue.review(
			"owner",
			parse(
				{
					...value,
					draft: { ...draft, options: { duration: 10, aspect_ratio: "21:9", seed: 123 } },
				},
				"review",
			),
		),
	).toMatchObject({
		quote: { status: "known", perRequest: "150" },
		preview: { input: { duration: 10, aspect_ratio: "21:9", seed: 123 } },
	});
	const review = await runtime.queue.review("owner", parse(value, "review"));
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	expect(review).toMatchObject({
		quote: { status: "known", perRequest: "75" },
		requiresAcknowledgement: false,
		requiresConsent: false,
		preview: { input: { image_urls: ["[Reference image 1 URL hidden]"] } },
	});
	expect(JSON.stringify(review)).not.toContain("signed-reference-sentinel");
	const terms = statements(review.wording).join(" ");
	for (const phrase of [
		"Runway",
		"guidance",
		"opening frame",
		"not tested individually",
		"1,584 px per edge and 1,064,448 px",
		"still charged",
		"query and fragment",
	])
		expect(terms).toContain(phrase);
	expect(terms).not.toContain("order matters");
	const click = parse({ ...value, token: review.token }, "submit");
	expect(
		await runtime.queue.submit("owner", {
			...click,
			draft: { ...draft, references: [references[0]] },
		}),
	).toEqual({ error: "invalid" });
	expect(posts).toEqual([]);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
	const input = {
		prompt,
		aspect_ratio: "16:9",
		duration: 5,
		image_urls: links,
		enable_safety_checker: false,
	};
	expect(posts).toEqual([{ model, input }]);
	const schemas = queueSchemas(operationKey);
	if (!schemas) throw new Error("Missing Runway schemas.");
	expect(
		validateBody(schemas, input, reviewedRules, {
			model,
			operation: key.operation,
			dispositions: videoDispositions,
		}),
	).toEqual([]);
	const stored = await installation.use((db) =>
		db.get<{ video_terms: string; contract: string; save_seconds: number; binding: string }>(
			sql`SELECT video_terms,contract,save_seconds,binding FROM image_job WHERE id=${claim.jobId}`,
		),
	);
	expect(stored?.save_seconds).toBe(10);
	expect(stored?.binding).toStartWith("poyo2.");
	expect(contractReferences(stored?.contract ?? null)).toBe(1);
	expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(statements(review.wording));
	expect(JSON.stringify(stored)).not.toContain("signed-reference-sentinel");
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open(false, true);
	expect(await runtime.queue.submit("owner", click)).toEqual(claim);
	status = () =>
		Response.json({
			code: 200,
			data: {
				task_id: taskId,
				status: "finished",
				credits_amount: 75,
				files: [{ file_type: "video", file_url: references[0] }],
			},
		});
	now += 10_000;
	await runtime.jobs.refresh(claim.jobId);
	await settle();
	expect([posts.length, reads, transfers, (await summary(claim.jobId))?.library]).toEqual([
		1,
		1,
		0,
		"unsupported",
	]);
});

test("Runway requires unknown-price consent and sends one ordered reference", async () => {
	const model = "runway-gen-4.5";
	const operationKey = { ...key, model };
	const row = composerRowFor(operationKey);
	if (!row) throw new Error(model);
	const links = [references[1]];
	const draft = createDerivedVideoDraft(row, "a".repeat(1800), undefined, links);
	Object.assign(draft.options, {
		duration: 10,
		aspect_ratio: "3:4",
		seed: Number.MAX_SAFE_INTEGER,
	});
	const value = { draft, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
	runtime = await open();
	const review = await runtime.queue.review("owner", parse(value, "review"));
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	expect(review).toMatchObject({ quote: { status: "unknown" }, requiresConsent: true });
	const click = parse({ ...value, token: review.token }, "submit");
	expect(await runtime.queue.submit("owner", click)).toEqual({ error: "invalid" });
	expect(posts).toEqual([]);
	const claim = await runtime.queue.submit("owner", { ...click, acceptUnknown: true });
	if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
	const input = {
		prompt: "a".repeat(1800),
		aspect_ratio: "3:4",
		duration: 10,
		seed: 9_007_199_254_740_991,
		image_urls: links,
		enable_safety_checker: false,
	};
	expect(JSON.stringify(posts)).toBe(JSON.stringify([{ model, input }]));
	expect(transfers).toBe(0);
});
