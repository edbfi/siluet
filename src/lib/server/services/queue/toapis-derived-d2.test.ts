// D2 representatives on the derived ToAPIs image path, using offline provider fixtures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { toapisQueueRows, toapisSchemas } from "../../../../../scripts/media-catalog/toapis-derive";
import {
	beforeThinking,
	geminiOutputModels,
	geminiRecordings,
	invalidThinking,
	samplingRepresentative,
	samplingRequest,
	withdrawGeminiRule,
} from "../../../../../tests/fixtures/gemini-sampling";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { qwenNegativePromptKey } from "../../../shared/image-studio/qwen-negative-prompt";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { geminiOutput } from "../../../shared/media-catalog/gemini-output";
import { geminiThinking } from "../../../shared/media-catalog/gemini-thinking";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { imageQueueRowFor } from "../../../shared/media-catalog/image-queue-row";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { gemini31FlashOfficialPage } from "../../../shared/media-catalog/toapis/gemini-3.1-flash-official";
import { seedream50Page } from "../../../shared/media-catalog/toapis/seedream-5.0";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { toapisRateExpiryMs } from "../../../shared/pricing/toapis-feed";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { imagePrefill } from "../prompts/image-prefill";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { derivedRows, parseDerivedRequest } from "./derived";
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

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
// Seedream 5.0 (2026-12-19), 42, 142–153, 163–172, 183 and 283–297 document the ID,
// 2K PNG, Standard, one output and omission. The optimization default is undocumented.
// Lines 223–279 cover the task and result, with the same status guide as Qwen above.
// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0/generation.md
// b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5
const optimization = "metadata.optimize_prompt_options";
const negativeMarker = "orchard diffraction sentinel";
const negative = `  Avoid ${negativeMarker}\nand grain.  `;
const negativeWire = "metadata.negative_prompt";

describe.each([
	...geminiOutputModels.map((model) => [model, "text-to-image"] as const),
	["minimax-h3-image", "text-to-image"],
	["minimax-h3-image", "reference-image-edit"],
	[qwenNegativePromptKey.model, qwenNegativePromptKey.operation],
	// Same request and task contract on Pro; only the standard key qualifies the class.
	["qwen-image-3.0-pro", "text-to-image"],
	["doubao-seedream-5-0", "text-to-image"],
	["doubao-seedream-5-0-pro", "text-to-image"],
	["doubao-seedream-5-0-pro-global", "text-to-image"],
] as const)("%s %s", (model, operation) => {
	const gemini = model.startsWith("gemini-");
	const [first, ...others] = geminiRecordings(model);
	const sampling = samplingRequest(model, first.selection, first.output, first.thinking);
	const safety = model === samplingRepresentative;
	const threshold = "metadata.safetySettings.HARM_CATEGORY_CIVIC_INTEGRITY.threshold";
	const qwen = model.startsWith("qwen-");
	const seedream = model.startsWith("doubao-seedream-");
	const representative = model === "doubao-seedream-5-0";
	const fullTask = qwen || seedream || gemini;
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
	const defaults = {
		size: "1:1",
		"metadata.resolution": "2K",
		"metadata.watermark": false,
		"metadata.output_format": "png",
	};
	const metadata = {
		resolution: "2K",
		watermark: false,
		output_format: "png",
	};
	const options: Record<string, string | boolean | number> = gemini
		? { size: "1:1", ...sampling.options, ...(safety && { [threshold]: "BLOCK_ONLY_HIGH" }) }
		: seedream
			? {
					...defaults,
					[optimization]: "standard",
					...(representative && { "metadata.tools": "web_search" }),
				}
			: qwen
				? qwenOptions
				: h3Options;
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
		...(gemini
			? {
					size: "1:1",
					metadata: {
						...sampling.wire.metadata,
						...(safety && {
							safetySettings: [
								{ category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_ONLY_HIGH" },
							],
						}),
					},
				}
			: seedream
				? {
						size: "1:1",
						metadata: {
							...metadata,
							optimize_prompt_options: { mode: "standard" },
							...(representative && { tools: [{ type: "web_search" }] }),
						},
					}
				: qwen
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
	let lastPost: string;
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
			expect(url).toBe("https://api.toapis.com/v1/images/generations");
			lastPost = String(init.body);
			posts.push(JSON.parse(lastPost));
			return submit();
		}
		expect(url).toBe(`https://api.toapis.com/v1/images/generations/${taskId}`);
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
				fullTask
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
				origin: "https://api.toapis.com",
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

	async function open(
		overrides: DerivedQueueOptions = {},
		loadFeeds: () => Promise<PricingFeeds> = async () => ({}),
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
		const queue = await createSubmissionQueue(
			installation,
			store.credential,
			jobs,
			loadFeeds,
			() => now,
			undefined,
			undefined,
			{
				prompts: sentinel?.claims,
				...overrides,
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
	async function queueOnce(chosen = options, rows?: DerivedQueueOptions["rows"]) {
		if (!runtime) throw new Error("No runtime.");
		const reviewed = parseDerivedRequest(request(undefined, chosen), "review", rows);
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
		if (gemini) {
			// The requested JPEG stays in the job. Gallery identifies the actual delivery.
			const job = await imageJobStore(installation).get(id);
			expect(JSON.parse(job?.contract ?? "{}").formats).toEqual({
				sent: "image/jpeg",
				expected: "image/jpeg",
			});
			expect(await runtime.gallery.headImage(id)).toMatchObject({ mime: "image/png" });
		}
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});

	if (seedream)
		test("Model default omits optimization on the wire and in the saved draft", async () => {
			sentinel = sentinelPrompts(installation);
			runtime = await open();
			const { id } = await queueOnce(defaults);
			await sentinel.settle();
			const saved = await sentinel.store.read(id);
			if (!saved?.prompt) throw new Error("Missing Seedream draft");
			expect(JSON.parse(saved.draft).options).toEqual(defaults);
			expect(posts).toEqual([{ ...body, metadata }]);
		});
	if (model === "doubao-seedream-5-0-pro-global")
		test("Pro Global needs its own listing and consent even with a fresh Standard price", async () => {
			const bundled = await loadBundledPricing("toapis");
			if (bundled?.provider !== "toapis") throw new Error("Missing ToAPIs feed");
			const toapis = { ...bundled, observedAt: new Date(now).toISOString().replace(".000Z", "Z") };
			runtime = await open({}, async () => ({ toapis }));
			const input = parseDerivedRequest(request(), "review");
			if (!input) throw new Error("Missing Pro Global draft");
			const review = await runtime.queue.review("owner", input);
			if (!("token" in review)) throw new Error("Missing Pro Global Review");
			expect(review).toMatchObject({
				quote: { status: "unknown", reason: "rate-unavailable" },
				requiresConsent: true,
				access: { state: "listed" },
			});
			const click = parseDerivedRequest(request(review.token), "submit");
			if (!click) throw new Error("Missing Pro Global submission");
			expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
			const standard = "doubao-seedream-5-0";
			await installation.use((conn) =>
				recordSnapshot(conn, {
					origin: "https://api.toapis.com",
					scope: "image",
					revision: 1,
					generation: 2,
					checkedAt: now,
					result: { outcome: "succeeded", models: [standard] },
				}),
			);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { access: { state: "absent" } },
			});
			const base = request();
			const switched = {
				...base,
				draft: { ...base.draft, model: standard },
				operationKey: { ...key, model: standard },
			};
			const priced = parseDerivedRequest(switched);
			const other = parseDerivedRequest(
				{ ...switched, token: review.token, acceptUnknown: true },
				"submit",
			);
			if (!priced || !other) throw new Error("Missing Standard request");
			expect(await runtime.queue.review("owner", priced)).toMatchObject({
				quote: { status: "known", usd: { perRequest: "0.0315" } },
				access: { state: "listed" },
			});
			expect(await runtime.queue.submit("owner", other)).toEqual({ error: "invalid" });
			expect(posts).toEqual([]);
		});
	if (gemini) {
		test.each(others)(
			"output, sampling and thinking %j preserve presence and numbers through Run again",
			async ({ selection, output, thinking, priorDefault }) => {
				sentinel = sentinelPrompts(installation);
				submit = () =>
					Response.json({ error: { code: "invalid_params", message: prompt } }, { status: 400 });
				runtime = await open();
				const expected = samplingRequest(model, selection, output, thinking);
				const chosen = { size: "1:1", ...expected.options };
				const { id } = await queueOnce(chosen);
				await sentinel.expectOnlyInPrompts([prompt]);
				const saved = await sentinel.store.read(id);
				if (!saved?.prompt) throw new Error("Missing Gemini draft");
				const draft = JSON.parse(saved.draft);
				expect(draft.options).toEqual(chosen);
				const restored = imagePrefill(draft, saved.prompt, "toapis");
				expect(restored.composer.request.options).toEqual(chosen);
				expect(restored.message).toBe("");
				const sent = { model, prompt, size: "1:1", n: 1, disable_nsfw: false, ...expected.wire };
				expect(posts).toEqual([sent]);
				if (priorDefault) expect(lastPost).toBe(JSON.stringify(sent));
				if (model === samplingRepresentative && selection.temperature === 0) {
					await sentinel.turnOffAndExpectNone([prompt]);
					const next = await queueOnce(chosen);
					expect(await sentinel.store.read(next.id)).toBeNull();
					await sentinel.expectNone([prompt]);
				}
				sentinel.expectQuiet([prompt]);
			},
		);
		test("Review distinguishes omission from explicit defaults and requires exact access and consent", async () => {
			let withdrawOutput = false;
			let duringPricing = false;
			let withdrawn = false;
			runtime = await open(
				{
					rows: safety
						? withdrawGeminiRule(derivedRows, () => withdrawn, "safetySettings")
						: { ...derivedRows, row: (key) => (withdrawn ? undefined : queueRowFor(key)) },
					wording: (...args) => {
						const wording = derivedWording(...args);
						return withdrawOutput ? { ...wording, output: undefined } : wording;
					},
				},
				async () => {
					if (duringPricing) withdrawn = true;
					return {};
				},
			);
			const omitted = {
				size: "1:1",
				...samplingRequest(model, {}, { mimeType: "image/jpeg" }).options,
			};
			for (const quality of ["0", 0.1, -1, 101]) {
				const malformed = request(undefined, { ...omitted, [geminiOutput.quality]: quality });
				expect(parseDerivedRequest(malformed, "review")).toBeNull();
			}
			for (const change of invalidThinking(model))
				expect(parseDerivedRequest(request(undefined, { ...omitted, ...change }))).toBeNull();
			const input = parseDerivedRequest(request(undefined, omitted), "review");
			if (!input) throw new Error("Missing Gemini draft");
			const review = await runtime.queue.review("owner", input);
			if (!("token" in review)) throw new Error("Missing Gemini Review");
			expect(review).toMatchObject({
				wording: {
					output: { mime: "image/jpeg", quality: expect.stringContaining("undocumented") },
				},
				quote: { status: "unknown" },
				requiresConsent: true,
				access: { state: "listed" },
			});
			for (const [wire, value] of [
				[threshold, "BLOCK_ONLY_HIGH"],
				[geminiOutput.mime, "image/webp"],
				[geminiOutput.quality, 0],
				[geminiThinking.level, "HIGH"],
				[geminiThinking.budget, 0],
				["metadata.temperature", 1],
				["metadata.topP", 0.95],
				["metadata.topP", 0],
			] as const) {
				const click = parseDerivedRequest(
					request(review.token, { ...omitted, [wire]: value }),
					"submit",
				);
				if (!click) throw new Error("Missing modified click");
				expect(await runtime.queue.submit("owner", click)).toEqual({ error: "invalid" });
			}
			const click = parseDerivedRequest(request(review.token, omitted), "submit");
			if (!click) throw new Error("Missing original click");
			expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
			duringPricing = true;
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			expect(withdrawn).toBeTrue();
			duringPricing = false;
			withdrawn = false;
			withdrawOutput = true;
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			withdrawOutput = false;
			await installation.use((conn) =>
				recordSnapshot(conn, {
					origin: "https://api.toapis.com",
					scope: "image",
					revision: 1,
					generation: 2,
					checkedAt: now,
					result: { outcome: "succeeded", models: geminiOutputModels.filter((id) => id !== model) },
				}),
			);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			expect(posts).toEqual([]);
			expect(await runtime.jobs.list()).toEqual([]);
		});
		if (first.thinking !== undefined)
			test.each([
				[
					"omission",
					undefined,
					"The model chooses how much to think. ToAPIs states no exact default.",
				],
				["level", "HIGH", "Thinking level set to HIGH."],
				["budget", 0, "Legacy thinking budget set to 0 tokens."],
			] as const)(
				"claim rechecks the signed thinking %s after pricing",
				async (_choice, thinking, statement) => {
					let duringPricing = false;
					let withdrawn = false;
					runtime = await open(
						{
							rows: withdrawGeminiRule(derivedRows, () => withdrawn && thinking === undefined),
							wording: (...args) => {
								const wording = derivedWording(...args);
								return withdrawn && thinking !== undefined
									? { ...wording, thinking: undefined }
									: wording;
							},
						},
						async () => {
							withdrawn = duringPricing;
							return {};
						},
					);
					const chosen = {
						size: "1:1",
						...samplingRequest(model, {}, undefined, thinking).options,
					};
					const input = parseDerivedRequest(request(undefined, chosen));
					if (!input) throw new Error("Missing thinking draft");
					const review = await runtime.queue.review("owner", input);
					if (!("token" in review)) throw new Error("Missing thinking Review");
					expect(review).toMatchObject({ wording: { thinking: statement } });
					const change = samplingRequest(model, {}, undefined, thinking === "HIGH" ? 0 : "HIGH");
					const edited = parseDerivedRequest(
						request(review.token, { size: "1:1", ...change.options }),
						"submit",
					);
					if (!edited) throw new Error("Missing modified thinking submission");
					expect(await runtime.queue.submit("owner", edited)).toEqual({ error: "invalid" });
					const click = parseDerivedRequest(request(review.token, chosen), "submit");
					if (!click) throw new Error("Missing thinking submission");
					duringPricing = true;
					expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
					expect(withdrawn).toBeTrue();
					expect(posts).toEqual([]);
					expect(await runtime.jobs.list()).toEqual([]);
				},
			);
		if (model !== samplingRepresentative) return;
		test.each([
			["sampling", "bd809621f38eae473b98ee3af7c28cf0c14d29d87aaf03740f843cc07ceb3ce9"],
			["output formats", "0aa368a522e95a208a4cb68eb0fcb2213985cc89bac0e1fcd6f857df9d741ffd"],
			["thinking", "d2fbe15e569d5176a6a254f48a228a656c1348ee2be06b2ca9273262a194641f"],
			["safety settings", "f715f72ed147eacc6fc2d404a5d51c8f2bbc0d0a64a0f719c28e75f861629616"],
		])("after the %s upgrade only a previously claimed Review replays", async (upgrade, digest) => {
			const latest = toapisQueueRows([gemini31FlashOfficialPage])[0];
			const hasThinking = upgrade === "safety settings";
			const current = hasThinking ? latest : beforeThinking(latest);
			const numbers = upgrade !== "sampling";
			const output = hasThinking || upgrade === "thinking";
			const row = output
				? current
				: {
						...current,
						combinations: [],
						fields: current.fields.filter(
							({ kind, wire }) =>
								wire !== geminiOutput.mime &&
								wire !== geminiOutput.quality &&
								(numbers || kind !== "number"),
						),
					};
			// Rebuild the historical digest separately. Validate unchanged omissions
			// against today's safety rule even when issuing a fixture for an older claim.
			const prior = {
				...row,
				fields: row.fields.filter(({ wire }) => !wire.startsWith("metadata.safetySettings.")),
			};
			const historical = { row: prior, schemas: toapisSchemas(prior, gemini31FlashOfficialPage) };
			const schemas = toapisSchemas(row, gemini31FlashOfficialPage);
			const contract = createHash("sha256").update(canonicalJson(historical)).digest("hex");
			expect(contract).toBe(digest);
			const rows = { row: () => imageQueueRowFor([row], row.key), schemas: () => schemas };
			runtime = await open({
				rows,
				contracts: () => contract,
				wording: (row, options) => ({
					...derivedWording(row, options),
					safety: undefined,
					samePath: hasThinking
						? "gemini-3.1-flash-image-official is verified offline for nested object and number options, including thinking settings, on text-to-image using recording-provider fixtures. Options from ToAPIs' gemini-3.1-flash-image-official page read 2026-12-09 (6de977f). ToAPIs acceptance is unverified. Siluet offers only MINIMAL and HIGH for Gemini 3.1 Flash."
						: output
							? "gemini-3.1-flash-image-official is verified offline for nested object and number options on text-to-image using recording-provider fixtures. Options from ToAPIs' model page read 2026-12-09 (6de977f). ToAPIs acceptance is unverified."
							: numbers
								? "gemini-3.1-flash-image-official is verified on ToAPIs for number options using recording-provider fixtures. Options from ToAPIs' model page read 2026-12-09 (6de977f)."
								: "Options from ToAPIs' model page read 2026-12-09 (6de977f). Same request path as verified minimax-h3-image on ToAPIs. This model was not tested individually.",
				}),
			});
			const omitted = {
				size: "1:1",
				"metadata.resolution": "4K",
				"metadata.grounding": "none",
				...(numbers && { "metadata.temperature": 0.12345, "metadata.topP": 0.67891 }),
				...(output && { [geminiOutput.mime]: "image/png" }),
			};
			const input = parseDerivedRequest(request(undefined, omitted), "review", rows);
			if (!input) throw new Error("Missing Gemini draft");
			const review = await runtime.queue.review("owner", input);
			if (!("token" in review)) throw new Error("Missing Gemini Review");
			const unused = parseDerivedRequest(request(review.token, omitted), "submit");
			if (!unused) throw new Error("Missing Gemini click");
			const { click, id } = await queueOnce(omitted, rows);
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			// Pre-thinking drafts with an explicit format still review under the current contract.
			expect(Boolean(parseDerivedRequest(request(undefined, omitted), "review"))).toBe(output);
			expect(await runtime.queue.submit("owner", unused)).toMatchObject({ error: "stale" });
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			expect(posts).toEqual([
				{
					...body,
					metadata: {
						resolution: "4K",
						grounding: "none",
						...(numbers && { temperature: 0.12345, topP: 0.67891 }),
						...(output && { imageOutputOptions: { mimeType: "image/png" } }),
					},
				},
			]);
		});
	}
	// Siblings share the representative's recovery path.
	if (model === "qwen-image-3.0-pro" || (seedream && !representative)) return;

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
		status = fullTask ? () => finished(start) : finished;
		await runtime.jobs.refresh(id);
		await settle();
		expect(reads).toBe(1);
		expect(await summary(id)).toMatchObject({
			state: "completed",
			library: fullTask ? "expired" : "saved",
		});
		if (fullTask) expect(transfers).toBe(0);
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
		runtime = await open({ rows: { row: () => undefined, schemas: () => undefined } });
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await runtime.queue.submit("other", click)).toEqual({ error: "invalid" });
		expect(posts).toEqual([body]);
	});

	if (representative) {
		test("web search binds unknown-cost consent to the reviewed choice without prompt optimization", async () => {
			let withdraw = false;
			let withdrawn = false;
			runtime = await open(
				{
					rows: {
						...derivedRows,
						schemas: (key) => (withdrawn ? undefined : derivedRows.schemas(key)),
					},
				},
				async () => {
					withdrawn = withdraw;
					return {};
				},
			);
			const chosen = { ...defaults, "metadata.tools": "web_search" };
			const input = parseDerivedRequest(request(undefined, chosen), "review");
			if (!input) throw new Error("Missing search draft");
			const review = await runtime.queue.review("owner", input);
			if (!("token" in review)) throw new Error("Missing search Review");
			expect(review).toMatchObject({
				quote: { status: "unknown", reason: "unsupported-input" },
				requiresConsent: true,
			});
			const click = parseDerivedRequest(request(review.token, chosen), "submit");
			const changed = parseDerivedRequest(request(review.token, defaults), "submit");
			if (!click || !changed) throw new Error("Missing search submission");
			for (const submission of [changed, { ...click, acceptUnknown: false }])
				expect(await runtime.queue.submit("owner", submission)).toEqual({ error: "invalid" });
			withdraw = true;
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			withdraw = withdrawn = false;
			expect(posts).toBeEmpty();
			expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
			expect(posts).toEqual([
				{ ...body, metadata: { ...metadata, tools: [{ type: "web_search" }] } },
			]);
		});

		test("a price expiring between Review and Queue requires fresh consent before any transfer", async () => {
			const bundled = await loadBundledPricing("toapis");
			if (bundled?.provider !== "toapis") throw new Error("Missing ToAPIs feed");
			// Move the entire observation window so the reviewed rate expires in one second.
			const shift = start + 1000 - toapisRateExpiryMs(bundled, model);
			const observedAt = new Date(Date.parse(bundled.observedAt) + shift)
				.toISOString()
				.replace(".000Z", "Z");
			const toapis = { ...bundled, observedAt };
			runtime = await open({}, async () => ({ toapis }));
			const input = parseDerivedRequest(request(undefined, defaults), "review");
			if (!input) throw new Error("Invalid Seedream draft");
			const review = await runtime.queue.review("owner", input);
			if (!("token" in review)) throw new Error("Missing Seedream Review");
			expect(review.wording.samePath).toMatch(
				/doubao-seedream-5-0 is verified.*nested object.*recording-provider fixtures.*b723fa0/,
			);
			expect(review.quote).toMatchObject({ status: "known", usd: { perRequest: "0.0315" } });
			const click = parseDerivedRequest(
				{ ...request(review.token, defaults), acceptUnknown: false },
				"submit",
			);
			if (!click) throw new Error("Invalid Seedream click");
			now = toapisRateExpiryMs(toapis, model);
			expect(now - start).toBe(1000);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: {
					quote: { status: "unknown", reason: "expired-feed" },
					requiresConsent: true,
					acceptUnknown: false,
				},
			});
			expect(await runtime.jobs.list()).toEqual([]);
			expect(posts).toEqual([]);
		});

		test("a prior claim replays and saves after restart while an unused prior Review expires", async () => {
			const previous = {
				...seedream50Page,
				accessed: "2026-12-09",
				markdownSha256: "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07",
			};
			const row = toapisQueueRows([previous]).find(
				(candidate) => candidate.key.model === model && candidate.key.operation === operation,
			);
			if (!row) throw new Error("Missing prior Seedream contract");
			const schemas = toapisSchemas(row, previous);
			const contract = createHash("sha256").update(canonicalJson({ row, schemas })).digest("hex");
			expect(contract).toBe("8821b5dcf8ae6ee5fd894435a33032b670f2f91ec85692b9e6278c897bdd83ee");
			runtime = await open({
				// Issue the old row and signed terms, validating the unchanged omission against current evidence.
				rows: { ...derivedRows, row: () => imageQueueRowFor([row], row.key) },
				contracts: () => contract,
				wording: (row, options) => ({
					...derivedWording(row, options),
					samePath:
						"Options from ToAPIs' model page read 2026-12-09 (d18e46b). Same request path as verified minimax-h3-image on ToAPIs. Prompt optimization was verified with recording-provider fixtures on doubao-seedream-4-5 text-to-image. This operation was not tested individually.",
				}),
			});
			const input = parseDerivedRequest(request(undefined, defaults), "review");
			if (!input) throw new Error("Invalid previous draft");
			const unused = await runtime.queue.review("owner", input);
			if (!("token" in unused)) throw new Error("Missing prior Review");
			const stale = parseDerivedRequest(request(unused.token, defaults), "submit");
			if (!stale) throw new Error("Invalid previous click");
			const { click, id } = await queueOnce(defaults);
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			expect(await runtime.queue.submit("owner", stale)).toMatchObject({ error: "stale" });
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
			expect(await runtime.jobs.list()).toHaveLength(1);
			expect(posts).toEqual([{ ...body, metadata }]);
		});

		test("Run again restores the scalar choice and Save prompts opt-out leaves no private data", async () => {
			sentinel = sentinelPrompts(installation);
			submit = () =>
				Response.json({ error: { code: "invalid_request", message: prompt } }, { status: 400 });
			runtime = await open();
			const { id } = await queueOnce();
			await sentinel.expectOnlyInPrompts([prompt]);
			const saved = await sentinel.store.read(id);
			if (!saved?.prompt) throw new Error("Missing saved draft");
			const draft = JSON.parse(saved.draft);
			expect(draft.options).toEqual(options);
			expect(imagePrefill(draft, saved.prompt, "toapis")).toMatchObject({
				composer: { request: { options } },
			});
			expect(JSON.stringify(await summary(id))).not.toContain(prompt);
			await sentinel.turnOffAndExpectNone([prompt]);
			expect((await queueOnce()).id).not.toBe(id);
			await sentinel.expectNone([prompt]);
			sentinel.expectQuiet([prompt]);
			expect(posts).toEqual([body, body]);
		});
	}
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
