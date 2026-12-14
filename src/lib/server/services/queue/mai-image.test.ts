// G6 closed-absent image representatives. MAI 2.7 qualifies custom WIDTHxHEIGHT
// and Recraft V4.1 qualifies preferred palette and background colors. Each runs
// the seven D2 cases through Review, claim, tracking and Gallery with offline fixtures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { webpFixtures } from "../../../../../tests/fixtures/webp";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { qualifiedClasses } from "../../../shared/media-catalog/eligibility";
import {
	queueRevision,
	queueRevisionDate,
	queueRowFor,
} from "../../../shared/media-catalog/image-queue";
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
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

const start = 1_800_000_000_000;
const credential = "fixture-mai-key";
const taskId = "mai-task-1";
const resultUrl = "https://cdn.example.net/image?sig=signed-result-sentinel";
const prompt = "A tidal pool at low tide, seen from above";
const key = {
	provider: "poyo",
	model: "mai-image-2.7",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
const options = {
	background: "opaque",
	output_format: "png",
	resolution: "1K",
	size: "2048x1536",
} as const;
// A closed-absent row omits the filtering field after its acknowledgement (D4).
const mai = { key, options, input: { prompt, ...options } };
const recraft = {
	key: { ...key, model: "recraft-v4.1" },
	options: { size: "1:1", colors: "#ff0102,#00abff", background_color: "#002233" },
	input: {
		prompt,
		size: "1:1",
		colors: [
			{ r: 255, g: 1, b: 2 },
			{ r: 0, g: 171, b: 255 },
		],
		background_color: { r: 0, g: 34, b: 51 },
	},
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
			files: [{ file_type: "image", file_url: resultUrl }],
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

beforeEach(async () => {
	now = start;
	posts = [];
	reads = 0;
	transfers = 0;
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = () => new Response(referencePng, { headers: { "content-type": "image/png" } });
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

async function open(overrides?: DerivedQueueOptions) {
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
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => ({}),
		() => now,
		undefined,
		undefined,
		overrides,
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
const requestFor = ({ key, options }: typeof mai | typeof recraft, token?: string) => ({
	draft: { ...createDerivedDraft(queueRowFor(key) as ImageQueueRow, prompt), options },
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: token !== undefined,
	...(token !== undefined && { token, acknowledgeD4: true }),
});
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

test("mai-image-2.7 is verified for custom sizes: the class is qualified and Review names it", () => {
	const row = queueRowFor(key);
	expect(row?.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
	expect(row?.fields.find(({ wire }) => wire === "size")?.custom).toEqual({
		multipleOf: 16,
		minSide: 768,
		maxPixels: 4_194_304,
	});
	expect(qualifiedClasses()).toContain("custom size");
	expect(derivedWording(row as ImageQueueRow).samePath).toBe(
		`mai-image-2.7 is verified on Poyo.ai for custom size options. Options from Poyo.ai's schema dated ${queueRevisionDate} (${queueRevision.slice(0, 7)}).`,
	);
	// A size outside the documented range never reaches Queue.
	const draft = {
		...createDerivedDraft(row as ImageQueueRow, prompt),
		options: { ...options, size: "2050x1536" },
	};
	expect(validateDerivedDraft(row as ImageQueueRow, draft).ok).toBe(false);
});

test.each(["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"])(
	"%s signs the caveat, invalidates a changed palette and submits once",
	async (model) => {
		let stale = false;
		runtime = await open({
			wording: (row, options) => {
				const terms = derivedWording(row, options);
				return stale ? { ...terms, colorNote: "Changed" } : terms;
			},
		});
		const choice = { ...recraft, key: { ...recraft.key, model } };
		const parsed = parseDerivedRequest(requestFor(choice));
		if (!parsed) throw new Error(model);
		const review = await runtime.queue.review("owner", parsed);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.requiresConsent).toBe(true);
		expect(review.wording.colorNote).toContain("preferences");
		const click = requestFor(choice, review.token);
		const send = async (value: unknown) => {
			const live = parseDerivedRequest(value, "submit");
			if (!live || !runtime) throw new Error("Missing claim");
			return runtime.queue.submit("owner", live);
		};
		expect(await send({ ...click, acceptUnknown: false })).toEqual({ error: "invalid" });
		for (const changes of [{ colors: "#00abff,#ff0102" }, { background_color: "#002232" }]) {
			expect(
				await send({
					...click,
					draft: { ...click.draft, options: { ...click.draft.options, ...changes } },
				}),
			).toEqual({ error: "invalid" });
		}
		expect(
			parseDerivedRequest(
				{
					...click,
					draft: { ...click.draft, options: { ...click.draft.options, colors: "#fff" } },
				},
				"submit",
			),
		).toBeNull();
		stale = true;
		expect(await send(click)).toMatchObject({ error: "stale" });
		expect([posts.length, transfers]).toEqual([0, 0]);
		stale = false;
		const equivalent = {
			...click,
			draft: { ...click.draft, options: { ...click.draft.options, colors: " #FF0102 , #00aBff " } },
		};
		const first = await send(equivalent);
		expect(first).toHaveProperty("jobId");
		// The seven D2 cases below already restart Standard and check owner identity.
		if (model !== recraft.key.model) {
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
		}
		expect(await send(click)).toEqual(first);
		expect(posts).toEqual([{ model, input: recraft.input }]);
	},
);

describe.each([mai.key.model, recraft.key.model])("%s closed image D2", (model) => {
	const scenario = model === mai.key.model ? mai : recraft;
	const body = { model: scenario.key.model, input: scenario.input };
	const request = (token?: string) => requestFor(scenario, token);
	let original: () => Response;
	beforeEach(async () => {
		if (scenario === recraft) {
			const webp = (await webpFixtures()).saves.lossless;
			media = () =>
				new Response(new Uint8Array(webp), { headers: { "content-type": "image/webp" } });
		}
		original = media;
	});
	/** Review, acknowledge D4, accept the unknown price and Queue: one claim, its dispatch awaited. */
	async function queueOnce() {
		if (!runtime) throw new Error("No runtime.");
		const reviewed = parseDerivedRequest(request(), "review");
		if (!reviewed) throw new Error("The draft does not review.");
		const review = await runtime.queue.review("owner", reviewed);
		if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
		const click = parseDerivedRequest(request(review.token), "submit");
		if (!click) throw new Error("The click does not parse.");
		const claimed = await runtime.queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
		return { id: claimed.jobId, click };
	}
	test("without the acknowledgement Queue sends nothing", async () => {
		runtime = await open();
		const reviewed = parseDerivedRequest(request(), "review");
		if (!reviewed) throw new Error("The draft does not review.");
		const review = await runtime.queue.review("owner", reviewed);
		if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
		expect(review.requiresAcknowledgement).toBe(true);
		const { acknowledgeD4: _ack, ...bare } = request(review.token) as Record<string, unknown>;
		const click = parseDerivedRequest(bare, "submit");
		expect(await runtime.queue.submit("owner", click as never)).toEqual({ error: "invalid" });
		expect(posts).toEqual([]);
	});

	test("acceptance: one POST, then the completed image saves to Gallery", async () => {
		runtime = await open();
		const { id } = await queueOnce();
		expect(posts).toEqual([body]);
		expect(await summary(id)).toMatchObject({ state: "waiting", taskId });
		status = finished;
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});

	test("confirmed rejection: one POST, the job is rejected and nothing is resent", async () => {
		submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
		runtime = await open();
		const { id } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(posts).toEqual([body]);
	});

	test("uncertain submission: an unreadable answer leaves the job unknown and it is never resubmitted", async () => {
		submit = () => new Response("upstream", { status: 502 });
		runtime = await open();
		const { id } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "unknown" });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		now += 60_000;
		await runtime.jobs.refresh(id);
		expect(posts).toEqual([body]);
		expect(reads).toBe(0);
	});

	test("throttling: the limiter's answer closes the submit gate and the job is not sent again", async () => {
		submit = () =>
			Response.json(
				{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
				{ status: 429, headers: { "retry-after": "30" } },
			);
		runtime = await open();
		const { id } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
		const gate = await installation.use((db) =>
			db.get<{ submit_after: number }>(
				sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
			),
		);
		expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
		expect(posts).toEqual([body]);
	});

	test("expiry: automatic reads stop at the polling window, and Refresh still reads the same task", async () => {
		runtime = await open();
		const { id } = await queueOnce();
		now += 301_000;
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
		media = original;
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
		expect(posts).toEqual([body]);
	});
});
