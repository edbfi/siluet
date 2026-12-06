// G8b T5: H3 Max's image references from public links, verified for the Poyo.ai video family
// (catalog engine spec, "References", Check 13; D2 "Verification by contract family"). Each case
// runs a derived video Review and a Queue whose body sends ordered `reference_image_urls`, through
// the shipped tracking, automatic Save and Gallery. Every provider response is an offline fixture
// authored from Poyo.ai's H3 Max documentation; no live call is made.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac, setField } from "../../../../../tests/fixtures/video/mp4-boxes";
import { derivedVerifiedOperations } from "../../../shared/media-catalog/derived-verified";
import { videoQualifiedClasses } from "../../../shared/media-catalog/eligibility";
import { reviewedRules } from "../../../shared/media-catalog/rules";
import { validateBody } from "../../../shared/media-catalog/schema";
import {
	videoQueueRowFor as composerRowFor,
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../shared/media-catalog/video-queue";
import { videoDispositions } from "../../../shared/media-catalog/video-rules";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { hintDisplay } from "../../../shared/video-studio/poyo-references";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { contractReferences } from "./contract";
import { createDerivedVideoQueue, parseDerivedVideoRequest, statements } from "./derived-video";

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

async function open() {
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
		{ now: () => now, feeds: async () => ({}) },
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

	test("Review binds the reference-mode statement, the order promise, the hint and H3 Max's shape note", async () => {
		runtime = await open();
		const review = await reviewOf();
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.references).toEqual([
			"Gallery saves clips up to 1,920 px per edge and 2,073,600 px. At 768p and 16:9, Siluet expects a 1365 × 768 clip, but Poyo.ai does not state reference-mode frame sizes. A clip outside Gallery's limits is still charged and stays with Poyo.ai.",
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

describe("the seven D2 cases on H3 Max references", () => {
	test("acceptance: ordered references, an explicit ratio, no image_urls, one POST, then Save", async () => {
		runtime = await open();
		const { id } = await queueOnce();
		expect(posts).toEqual([body()]);
		const sent = posts[0] as { input: Record<string, unknown> };
		expect(sent.input.image_urls).toBeUndefined();
		const schemas = queueSchemas(key);
		if (!schemas) throw new Error("No schemas.");
		expect(
			validateBody(schemas, sent.input, reviewedRules, {
				model: "h3-max",
				operation: "reference-to-video",
				dispositions: videoDispositions,
			}),
		).toEqual([]);
		const job = await summary(id);
		expect(job).toMatchObject({ state: "waiting", taskId });
		expect(job?.references).toEqual(["Reference image 1", "Reference image 2"]);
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
		const { id, click } = await queueOnce();
		expect(await summary(id)).toMatchObject({
			state: "rejected",
			retryable: false,
			message:
				"The provider refused a reference image before creating a task. Check that each URL is public and readable.",
		});
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toEqual([body()]);
	});

	test("uncertain submission: an unreadable answer leaves the job unknown and it is never resubmitted", async () => {
		submit = () => new Response("upstream", { status: 502 });
		runtime = await open();
		const { id, click } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "unknown" });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		now += 60_000;
		await runtime.jobs.refresh(id);
		expect(posts).toEqual([body()]);
		expect(reads).toBe(0);
	});

	test("throttling: the limiter's answer closes the submit gate and nothing is sent again", async () => {
		submit = () =>
			Response.json(
				{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
				{ status: 429, headers: { "retry-after": "30" } },
			);
		runtime = await open();
		const { id } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
		expect(posts).toEqual([body()]);
	});

	test("expiry: automatic reads stop at the window, and Refresh reads the same task's status only", async () => {
		runtime = await open();
		const { id } = await queueOnce();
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
		const { id } = await queueOnce();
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
		const { id, click } = await queueOnce();
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await runtime.queue.submit("other", click)).toEqual({ error: "invalid" });
		expect((await summary(id))?.references).toEqual(["Reference image 1", "Reference image 2"]);
		expect(posts).toEqual([body()]);
	});

	test("a 1080p 16:9 clip that comes back 1920 × 1088 is charged and held, with no retry", async () => {
		const avc1 = "moov/trak#0/mdia/minf/stbl/stsd/avc1";
		media = () =>
			new Response(setField(setField(h264Aac(), avc1, 24, 1920, 2), avc1, 26, 1088, 2), {
				headers: { "content-type": "video/mp4" },
			});
		runtime = await open();
		const review = await reviewOf(references, {
			options: { ...options, resolution: "1080p" },
		});
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.wording.references?.[0]).toContain(
			"At 1080p and 16:9, Siluet expects a 1920 × 1080 clip",
		);
		const click = parseDerivedVideoRequest(
			{
				...request(references, review.token),
				draft: { ...request(references).draft, options: { ...options, resolution: "1080p" } },
			},
			"submit",
		);
		const claimed = await runtime.queue.submit("owner", click as never);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(claimed.jobId);
		await settle();
		const job = await summary(claimed.jobId);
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
