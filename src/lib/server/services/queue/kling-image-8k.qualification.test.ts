// Poyo.ai kling-4.0-image's 8K tier on the 8K Gallery profile (catalog engine spec, "Gallery size
// limits", G13b). The row is closed-absent: each case runs a derived Review that states the 8K
// profile's limits and an acknowledged Queue whose body carries resolution 8K at size 1:1, through
// the shipped tracking, automatic Save and Gallery. The result is the 8192² stored RGBA PNG at
// the profile's 257 MiB bound. Every provider response is an offline fixture; no live call is made.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import {
	type GalleryBounds,
	generateGalleryBounds,
} from "../../../../../tests/fixtures/gallery-bounds";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { largeProfile } from "../../../shared/gallery/limits";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { largeGalleryStatement } from "../../../shared/image-studio/derived-review";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const start = 1_800_000_000_000;
const credential = "fixture-kling-key";
const taskId = "kling-8k-task-1";
const resultUrl = "https://cdn.example.net/kling-8k.png?sig=signed-result-sentinel";
const prompt = "A glacier at noon, every crevasse sharp";
const key = {
	provider: "poyo",
	model: "kling-4.0-image",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
// "8K is 8192x8192 at 1:1", the one size Poyo.ai documents for the tier.
const options = { resolution: "8K", size: "1:1" } as const;

const fixtures = ["png67", "overEncoded67"] as const;
let bounds: GalleryBounds<(typeof fixtures)[number]>;
beforeAll(async () => {
	bounds = await generateGalleryBounds(fixtures);
}, 120_000);
afterAll(() => bounds?.remove(), 60_000);

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: { model: string; input: Record<string, unknown> }[];
let reads: number;
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response | Promise<Response>;
/** Automatic reads the tracker schedules; none fires unless a case runs it. */
let scheduled: (() => Promise<void>)[];
let delays: number[];

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "image", file_url: resultUrl }],
		},
	});
/** The fixture's bytes streamed from disk, declaring their length as the CDN does. */
const served = (fixture: (typeof fixtures)[number]) => () => {
	const file = bounds.files[fixture];
	return new Response(Bun.file(file.path).stream(), {
		headers: { "content-type": "image/png", "content-length": String(file.size) },
	});
};
const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 100 } });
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

beforeEach(async () => {
	now = start;
	posts = [];
	reads = 0;
	transfers = 0;
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = served("png67");
	scheduled = [];
	delays = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	// A balance-verified key without the Seedream check serves every derived row.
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
		scheduleRead: (read, delay) => {
			scheduled.push(read);
			delays.push(delay);
			return () => {};
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
	});
	const gallery = createGallery(installation);
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => ({}),
		() => now,
	);
	// Startup as the runtime runs it: a claim a crash left behind counts one try (D9).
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
/** Restart on the same data directory, after a clean close or, with `crashed`, without one. */
async function restart(crashed = false) {
	if (crashed) runtime?.jobs.close();
	else await runtime?.close();
	runtime = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
}
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
const request = (token?: string) => ({
	draft: { ...createDerivedDraft(queueRowFor(key) as ImageQueueRow, prompt), options },
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: token !== undefined,
	...(token !== undefined && { token, acknowledgeD4: true }),
});
/** Review, acknowledge D4, accept the unknown price and Queue: one claim, its dispatch awaited. */
async function queueOnce() {
	if (!runtime) throw new Error("No runtime.");
	const reviewed = parseDerivedRequest(request(), "review");
	if (!reviewed) throw new Error("The Kling draft does not review.");
	const review = await runtime.queue.review("owner", reviewed);
	if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
	const click = parseDerivedRequest(request(review.token), "submit");
	if (!click) throw new Error("The click does not parse.");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	return { id: claimed.jobId, click, review };
}
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);
const intent = (id: string) =>
	installation.use((db) =>
		db.get(sql`SELECT save_due, save_hold, save_attempt, save_tries FROM image_job WHERE id=${id}`),
	);
/** Complete the job with one status read, then wait for its automatic save. */
async function complete(id: string) {
	status = finished;
	now += 10_000;
	await runtime?.jobs.refresh(id);
	await settle();
}

test("the queued row offers 8K at every size, and Review states the 8K profile's limits", async () => {
	const row = queueRowFor(key) as ImageQueueRow;
	expect(row.fields.find(({ wire }) => wire === "resolution")?.values).toEqual(["2K", "4K", "8K"]);
	expect(row.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
	runtime = await open();
	const reviewed = parseDerivedRequest(request(), "review");
	if (!reviewed) throw new Error("The Kling draft does not review.");
	const review = await runtime.queue.review("owner", reviewed);
	if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
	expect(review.wording.gallery).toBe(
		`Poyo.ai’s 8K example at 1:1 is 8192 × 8192. ${largeGalleryStatement}`,
	);
	expect(review.requiresAcknowledgement).toBe(true);
	expect(posts).toEqual([]);
});

test("acceptance: one POST with resolution 8K, then the 257 MiB 8K PNG saves to Gallery", async () => {
	runtime = await open();
	const { id } = await queueOnce();
	expect(posts).toHaveLength(1);
	expect(posts[0]).toMatchObject({ model: key.model, input: { prompt, ...options } });
	// A closed-absent row omits the filtering field after its acknowledgement (D4).
	expect(posts[0]?.input).not.toHaveProperty("enable_safety_checker");
	expect(await summary(id)).toMatchObject({ state: "waiting", taskId });
	await complete(id);
	expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
	const [saved] = await runtime.gallery.list();
	expect(saved).toMatchObject({
		jobId: id,
		mime: "image/png",
		width: 8192,
		height: 8192,
		size: largeProfile.bytes,
		available: true,
	});
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
}, 60_000);

test("confirmed rejection: one POST, the job is rejected and nothing is resent", async () => {
	submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
	runtime = await open();
	const { id } = await queueOnce();
	expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
	await restart();
	expect(posts).toHaveLength(1);
});

test("uncertain submission: an unreadable answer leaves the job unknown and it is never resubmitted", async () => {
	submit = () => new Response("upstream", { status: 502 });
	runtime = await open();
	const { id } = await queueOnce();
	expect(await summary(id)).toMatchObject({ state: "unknown" });
	await restart();
	now += 60_000;
	await runtime?.jobs.refresh(id);
	expect(posts).toHaveLength(1);
	expect(reads).toBe(0);
});

test("failed download: three CDN failures end in Download failed, and Retry download saves the 8K PNG with no POST", async () => {
	media = () => new Response(null, { status: 404 });
	runtime = await open();
	const { id } = await queueOnce();
	await complete(id);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(transfers).toBe(3);
	expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
	media = served("png67");
	expect(await runtime.autoSave.retry(id)).toBe(true);
	await settle();
	expect(await summary(id)).toMatchObject({ library: "saved" });
	expect(posts).toHaveLength(1);
}, 60_000);

test("failed download: a declared length one byte over 257 MiB is a failed download, never saved", async () => {
	expect(bounds.files.overEncoded67.size).toBe(largeProfile.bytes + 1);
	media = served("overEncoded67");
	runtime = await open();
	const { id } = await queueOnce();
	await complete(id);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(transfers).toBe(3);
	expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
	expect(await runtime.gallery.list()).toEqual([]);
	expect(posts).toHaveLength(1);
}, 60_000);

test("tracking path: at 150 s the job is still tracked, and the scheduled read saves the 8K PNG with no Refresh", async () => {
	runtime = await open();
	const { id } = await queueOnce();
	// Poyo.ai's page says one 8K image takes about 2.5 minutes; its first span is 300 s.
	now += 150_000;
	expect(await summary(id)).toMatchObject({ state: "waiting", tracking: "automatic" });
	expect(reads).toBe(0);
	status = finished;
	// The read scheduled at acknowledgement fires inside the span.
	for (const read of scheduled.splice(0)) await read();
	await settle();
	expect(reads).toBe(1);
	expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
}, 60_000);

test("Poyo.ai's 300 s first span holds: at 301 s no automatic read is sent, and one timer waits for 600 s", async () => {
	runtime = await open();
	const { id } = await queueOnce();
	const acknowledged = now;
	const queued = scheduled.splice(0);
	now += 301_000;
	// A read queued before the span ended reads nothing after it, and re-arms for the next span.
	for (const read of queued) await read();
	expect(reads).toBe(0);
	expect(scheduled).toHaveLength(1);
	expect(delays.at(-1)).toBe(acknowledged + 600_000 - now);
	expect(await summary(id)).toMatchObject({
		state: "waiting",
		tracking: "resting",
		checksResumeAt: acknowledged + 600_000,
		canRefresh: true,
	});
}, 60_000);

test("replay across restart: the same click returns the same job with no second POST", async () => {
	runtime = await open();
	const { id, click } = await queueOnce();
	await restart();
	expect(await runtime?.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(await runtime?.queue.submit("other", click)).toEqual({ error: "invalid" });
	expect(posts).toHaveLength(1);
});

test("a crash during the 8K save counts one try, and the save completes after the backoff", async () => {
	// The transfer starts and never ends; the process stops there without close().
	let started = 0;
	media = () => {
		started++;
		return new Promise<Response>(() => {});
	};
	runtime = await open();
	const { id } = await queueOnce();
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(id);
	for (let wait = 0; !started && wait < 200; wait++) await Bun.sleep(5);
	expect(started).toBe(1);
	expect(await intent(id)).toMatchObject({ save_tries: 0 });
	expect((await intent(id))?.save_attempt).not.toBeNull();
	await restart(true);
	expect(await intent(id)).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	expect(await summary(id)).toMatchObject({ retryable: false });
	media = served("png67");
	now += 30_000;
	runtime?.autoSave.start();
	await settle();
	expect(await summary(id)).toMatchObject({ library: "saved" });
	expect(transfers).toBe(2);
	expect(posts).toHaveLength(1);
}, 60_000);
