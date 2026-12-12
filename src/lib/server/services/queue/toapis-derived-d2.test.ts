// D2 representatives on the derived ToAPIs image path, using offline provider fixtures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { qwenNegativePromptKey } from "../../../shared/image-studio/qwen-negative-prompt";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { imagePrefill } from "../prompts/image-prefill";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const start = 1_800_000_000_000;
const credential = ["fixture", "toapis", "h3", "key"].join("-");
const taskId = "tsk_img_lantern_1";
const resultUrl = "https://cdn.example.net/lantern.png?sig=signed-result-sentinel";
const prompt = "A glass lantern on a mossy stone, morning mist";
// Re-read 2026-12-11. The model guide's lines 138–140, 197–212 and 266–282 document the field,
// the standard text request, and omission. Lines 80–84 pin one image; 293–342 show its task and expiry.
// https://docs.toapis.com/docs/en/api-reference/images/qwen-image-3.0/generation.md
// f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619
// The status guide's completed example shows one result URL with expires_at in Unix seconds
// (208–215, 359–381). The guide documents optional billing (387–403), polling and throttling
// (470–475, 530), and 30-day image retention (514–522).
// https://docs.toapis.com/docs/en/api-reference/tasks/image-status.md
// 6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f
const negativeMarker = "orchard diffraction sentinel";
const negative = `  Avoid ${negativeMarker}\nand grain.  `;
const negativeWire = "metadata.negative_prompt";

describe.each([
	["minimax-h3-image", "text-to-image"],
	["minimax-h3-image", "reference-image-edit"],
	[qwenNegativePromptKey.model, qwenNegativePromptKey.operation],
	// Same request and task contract on Pro; only the standard key qualifies the class.
	["qwen-image-3.0-pro", "text-to-image"],
] as const)("%s %s", (model, operation) => {
	const qwen = model !== "minimax-h3-image";
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation,
	} as const;
	const h3Options = {
		aspect_ratio: "7:5",
		resolution: "2K",
		output_format: "png",
		aigc_watermark: false,
		...(operation === "text-to-image" && { disable_prompt_enhanced: true }),
	} as const;
	const qwenOptions = {
		size: "1:1",
		resolution: "2K",
		watermark: false,
		"metadata.prompt_extend": true,
		[negativeWire]: negative,
	};
	const options = qwen ? qwenOptions : h3Options;
	const links = Array.from(
		{ length: 16 },
		(_, index) => `https://media.example.net/ref-${index}.png`,
	);
	const draftReferences =
		operation === "reference-image-edit"
			? { references: links.map((url) => ({ kind: "url" as const, url })) }
			: {};
	const body = {
		model: key.model,
		prompt,
		...(qwen
			? {
					size: "1:1",
					resolution: "2K",
					watermark: false,
					metadata: { prompt_extend: true, negative_prompt: negative },
				}
			: h3Options),
		n: 1,
		disable_nsfw: false,
		...(operation === "reference-image-edit" && {
			image_urls: links,
			disable_prompt_enhanced: false,
		}),
	};

	let now: number;
	let directory: string;
	let installation: RuntimeInstallation;
	let runtime: Awaited<ReturnType<typeof open>> | undefined;
	let sentinel: SentinelPrompts | undefined;
	let posts: unknown[];
	let reads: number;
	let transfers: number;
	let submit: () => Response;
	let status: () => Response;
	let media: () => Response;

	const finished = (expiresAt = start + 30 * 24 * 60 * 60 * 1000) =>
		Response.json({
			id: taskId,
			object: "generation.task",
			model,
			status: "completed",
			progress: 100,
			expires_at: expiresAt / 1000,
			result: { type: "image", data: [{ url: resultUrl }] },
		});
	const fetch: CheckFetch = async (url, init) => {
		if (init.method !== "POST") reads++;
		expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
		if (init.method === "POST") {
			expect(url).toBe("https://toapis.com/v1/images/generations");
			posts.push(JSON.parse(String(init.body)));
			return submit();
		}
		expect(url).toBe(`https://toapis.com/v1/images/generations/${taskId}`);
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
		submit = () =>
			Response.json(
				qwen
					? {
							id: taskId,
							object: "generation.task",
							model,
							status: "queued",
							progress: 0,
							created_at: start / 1000,
						}
					: { id: taskId, status: "pending" },
			);
		status = () => Response.json({ id: taskId, status: "processing" });
		media = () => new Response(referencePng, { headers: { "content-type": "image/png" } });
		directory = await createOwnerDirectory();
		installation = await openRuntimeInstallation(directory);
		await providerStore(installation).save("toapis", credential, now, false, 0);
		await installation.use((conn) =>
			recordSnapshot(conn, {
				origin: "https://toapis.com",
				scope: "image",
				revision: 1,
				generation: 1,
				checkedAt: now,
				result: { outcome: "succeeded", models: [key.model] },
			}),
		);
	});
	afterEach(async () => {
		await runtime?.close();
		runtime = undefined;
		await sentinel?.close();
		sentinel = undefined;
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	});

	async function open(removed = false) {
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
			{
				prompts: sentinel?.claims,
				...(removed && { rows: { row: () => undefined, schemas: () => undefined } }),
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
	const request = (token?: string, chosen = options) => ({
		draft: {
			...createDerivedDraft(queueRowFor(key) as ImageQueueRow, prompt),
			options: chosen,
			...draftReferences,
		},
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: token !== undefined,
		...(token !== undefined && { token }),
	});
	/** Review, accept the unknown price and Queue: one claim, its dispatch awaited. */
	async function queueOnce(chosen = options) {
		if (!runtime) throw new Error("No runtime.");
		const reviewed = parseDerivedRequest(request(undefined, chosen), "review");
		if (!reviewed) throw new Error(`The ${model} draft does not review.`);
		const review = await runtime.queue.review("owner", reviewed);
		if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
		const click = parseDerivedRequest(request(review.token, chosen), "submit");
		if (!click) throw new Error("The click does not parse.");
		const claimed = await runtime.queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
		return { id: claimed.jobId, click };
	}
	const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);
	async function changeCredential(change: "replace" | "remove") {
		const store = providerStore(installation);
		if (change === "replace") {
			expect(await store.save("toapis", "replacement-key", now, false, 1)).toBe(true);
		} else {
			await store.remove("toapis");
		}
	}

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

	// Pro shares the standard model's recovery path. Only its request body differs.
	if (model === "qwen-image-3.0-pro") return;

	test("confirmed rejection: one POST, the job is rejected and nothing is resent", async () => {
		submit = () =>
			Response.json(
				{
					error: qwen ? { code: "invalid_request", message: negative } : { code: "invalid_params" },
				},
				{ status: 400 },
			);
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
				{ error: { code: "rate_limit_exceeded", message: "fixture limiter" } },
				{ status: 429, headers: { "retry-after": "30", "X-RateLimit-Category": "async_submit" } },
			);
		runtime = await open();
		const { id } = await queueOnce();
		expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
		const gate = await installation.use((db) =>
			db.get<{ submit_after: number }>(
				sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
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
		status = qwen ? () => finished(start) : finished;
		await runtime.jobs.refresh(id);
		await settle();
		expect(reads).toBe(1);
		expect(await summary(id)).toMatchObject({
			state: "completed",
			library: qwen ? "expired" : "saved",
		});
		if (qwen) expect(transfers).toBe(0);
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
		media = () => new Response(referencePng, { headers: { "content-type": "image/png" } });
		expect(await runtime.autoSave.retry(id)).toBe(true);
		await settle();
		expect(await summary(id)).toMatchObject({ library: "saved" });
		expect(posts).toHaveLength(1);
	});

	test.each(["replace", "remove"] as const)(
		"credential %s after acknowledgement pauses the original task without a status read",
		async (change) => {
			runtime = await open();
			const { id } = await queueOnce();
			await changeCredential(change);
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			expect(reads).toBe(0);
			expect(await summary(id)).toMatchObject({
				state: "waiting",
				tracking: "paused",
				message:
					"Status and downloads of unsaved results require the original API key for this job.",
				canRefresh: false,
			});
		},
	);

	test.each(["replace", "remove"] as const)(
		"credential %s pauses automatic Save and blocks Retry download for an unsaved result",
		async (change) => {
			media = () => new Response(null, { status: 404 });
			runtime = await open();
			const { id } = await queueOnce();
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({ state: "completed", library: "waiting" });
			expect(transfers).toBe(1);

			await changeCredential(change);
			now += 30_000;
			runtime.autoSave.start();
			await settle();
			expect(await summary(id)).toMatchObject({ library: "needs-key", retryable: false });
			expect(await runtime.autoSave.retry(id)).toBe(false);
			expect(reads).toBe(1);
			expect(transfers).toBe(1);
			expect(posts).toEqual([body]);
		},
	);

	test("replay across restart: the same click returns the same job with no second POST", async () => {
		runtime = await open();
		const { id, click } = await queueOnce();
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open(true);
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await runtime.queue.submit("other", click)).toEqual({ error: "invalid" });
		expect(posts).toEqual([body]);
	});

	if (qwen) {
		test.each(["", " \t\n "])(
			"a blank negative prompt (%j) is absent from the dispatched metadata",
			async (blank) => {
				runtime = await open();
				await queueOnce({ ...qwenOptions, [negativeWire]: blank });
				expect(posts).toEqual([{ ...body, metadata: { prompt_extend: true } }]);
			},
		);

		test("Review binds both the presence and exact text of the negative prompt", async () => {
			runtime = await open();
			const draft = request();
			const reviewed = parseDerivedRequest(draft, "review");
			if (!reviewed) throw new Error("The Qwen draft does not review.");
			const review = await runtime.queue.review("owner", reviewed);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			for (const replacement of ["", ` ${negative}`]) {
				const submitted = request(review.token);
				const click = parseDerivedRequest(
					{
						...submitted,
						draft: { ...submitted.draft, options: { ...options, [negativeWire]: replacement } },
					},
					"submit",
				);
				if (!click) throw new Error("The modified click does not parse.");
				expect(await runtime.queue.submit("owner", click)).toEqual({ error: "invalid" });
			}
			expect(posts).toEqual([]);
			expect(await runtime.jobs.list()).toEqual([]);
		});

		test("the negative prompt follows Save prompts and stays out of other files and Jobs", async () => {
			sentinel = sentinelPrompts(installation);
			submit = () =>
				Response.json({ error: { code: "invalid_request", message: negative } }, { status: 400 });
			runtime = await open();
			const { id } = await queueOnce();
			await sentinel.expectOnlyInPrompts([negativeMarker]);
			const saved = await sentinel.store.read(id);
			if (!saved?.prompt) throw new Error("Missing Qwen saved draft.");
			const draft = JSON.parse(saved.draft);
			expect(draft.text).toEqual({ [negativeWire]: negative });
			expect(draft.options).not.toHaveProperty([negativeWire]);
			expect(imagePrefill(draft, saved.prompt, "toapis")).toMatchObject({
				composer: { request: { options: { [negativeWire]: negative } } },
			});
			expect(JSON.stringify(await summary(id))).not.toContain(negativeMarker);
			await sentinel.turnOffAndExpectNone([negativeMarker]);
			const next = await queueOnce();
			expect(next.id).not.toBe(id);
			await sentinel.expectNone([negativeMarker]);
			sentinel.expectQuiet([negativeMarker]);
			expect(posts).toEqual([body, body]);
		});
	}
});
