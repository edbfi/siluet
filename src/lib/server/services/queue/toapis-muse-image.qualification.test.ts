import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { priorMuseReview } from "../../../../../tests/fixtures/toapis-muse";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { imageQueueRowFor } from "../../../shared/media-catalog/image-queue-row";
import {
	decodeToapisPricingFeed,
	type ToapisPricingFeed,
} from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { toapisImageContract, toapisSchemas } from "../../providers/toapis/image-contracts";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { imagePrefill } from "../prompts/image-prefill";
import { contractReader } from "./contract";
import { derivedRows, parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";
import { checkHeldFileEdit } from "./toapis-held-edit.fixture";

const model = "muse-image";
const credential = "offline-muse-image";
const endpoint = "https://api.toapis.com/v1/images/generations";
const task = { id: "tsk_img_map", object: "generation.task", model, status: "queued" };
const result = { url: "https://93.184.216.34/crane.png?sig=delivery" };
const complete = {
	...task,
	status: "completed",
	result: { type: "image", data: [result] },
	billing: { status: "settled", credits: "5", cost_usd: "0.025" },
};
const poll = `GET ${endpoint}/${task.id}`;
const download = `download ${result.url}`;
const sensitive =
	/offline-muse-image|private-map|Glacier in sunlight|images\.example|sig=|#crop|private-echo|crane\.png/i;
const png = () => new Response(referencePng, { headers: { "content-type": "image/png" } });

describe.each(["text-to-image", "reference-image-edit"] as const)("Muse Image %s", (operation) => {
	const edit = operation === "reference-image-edit";
	const key = {
		provider: "toapis",
		route: "POST /v1/images/generations",
		model,
		operation,
	} as const;
	let directory: string | undefined;
	let close: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await close?.();
		close = undefined;
		if (directory) await rm(directory, { recursive: true, force: true });
		directory = undefined;
	});

	async function setup(media = png, cached?: ToapisPricingFeed) {
		const toapis = cached ?? (await loadBundledPricing("toapis"));
		if (toapis?.provider !== "toapis") throw new Error("Missing ToAPIs feed");
		const feeds = { toapis };
		let now = Date.parse(toapis.observedAt) + 1;
		const root = await createOwnerDirectory();
		directory = root;

		const calls: string[] = [];
		const posts: unknown[] = [];
		let status: unknown = task;
		async function open() {
			const db = await openRuntimeInstallation(root);
			const store = providerStore(db);

			const jobs = createJobTracking(db, store, {
				now: () => now,
				random: () => 0,
				scheduleRead: () => () => {},
				fetch: async (url, init) => {
					calls.push(`${init.method} ${url}`);
					const headers = new Headers(init.headers);
					if (headers.get("authorization") !== `Bearer ${credential}`)
						return new Response(null, { status: 401 });

					if (init.method === "POST") {
						posts.push(JSON.parse(String(init.body)));
						return Response.json({ ...task, model: "muse-image-2" });
					}
					if (init.method !== "GET") throw Error("Unexpected method");
					return Response.json(status);
				},
				onDelivery: (id, delivery) => saves.deliver(id, delivery),
			});
			const saves = createAutoSave(db, {
				now: () => now,
				readability: store.jobReadability,
				readForSave: jobs.readForSave,
				transport: {
					resolve: async (host) => {
						calls.push(`DNS ${host}`);
						throw new Error("Unexpected DNS");
					},
					request: async (url) => {
						calls.push(`download ${url.href}`);
						return media();
					},
				},
			});
			close = async () => {
				await jobs.close();
				await saves.close();
				await db.close();
			};
			await jobs.resume();
			saves.start();

			const summary = async () => (await jobs.list())[0];
			const service = await createSubmissionQueue(
				db,
				store.credential,
				jobs,
				async () => feeds,
				() => now,
			);
			return {
				db,
				store,
				service,
				jobs,
				saves,
				summary,
				async refresh(id: string, value: unknown) {
					now += 15_000;
					status = value;
					await jobs.refresh(id);
					await saves.idle();
					return summary();
				},
			};
		}

		const runtime = await open();
		const { db, store, service } = runtime;
		await store.save("toapis", credential, now, true, 0);
		const snapshot = (generation: number, models: string[]) =>
			db.use((conn) =>
				recordSnapshot(conn, {
					origin: "https://api.toapis.com",
					scope: "image",
					revision: 1,
					generation,
					checkedAt: now,
					result: { outcome: "succeeded", models },
				}),
			);

		await snapshot(1, [model, "muse-image-2"]);
		const prior = await priorMuseReview(db, operation);
		const click = parseDerivedRequest(prior.click, "submit");
		if (!click) throw Error("Missing prior Muse submit");
		return {
			...runtime,
			prior,
			click,
			calls,
			posts,
			snapshot,
			started: now,
			advance(ms: number) {
				now += ms;
			},
			async claim(lost = false) {
				await prior.record(now, lost ? null : task.id);
				expect(await service.submit("owner", click)).toEqual({ jobId: prior.id });
				const stored = await imageJobStore(db).get(prior.id);
				expect(stored).toMatchObject({
					model,
					operation,
					business_id: null,
					accepted_unknown: 1,
					contract: JSON.stringify(prior.contract),
				});
				return prior.id;
			},
			async restart(jobId: string, replayed = click) {
				await close?.();
				const next = await open();
				expect(await next.service.submit("owner", replayed)).toEqual({ jobId });
				return next;
			},
		};
	}
	test("only the original operation and exact response identity can read a Muse claim", async () => {
		const { prior } = await setup();
		const contract = JSON.stringify(prior.contract);
		const job = { model, operation };
		const stored = JSON.parse(contract);
		expect(contractReader(contract, "image", "toapis", job)).toBe("current");
		expect(contractReader(contract, "image", "toapis", { ...job, model: "minimax-h3-image" })).toBe(
			"held",
		);
		expect(contractReader(null, "image", "toapis", job)).toBe("held");
		for (const change of [
			{ operationKey: { ...key, operation: edit ? "text-to-image" : "reference-image-edit" } },
			{ result: { ...stored.result, responseModel: "none" } },
			{ statusRoute: "GET /v1/videos/generations/{task_id}" },
			{ rowDigest: null },
		])
			expect(contractReader(JSON.stringify({ ...stored, ...change }), "image", "toapis", job)).toBe(
				"held",
			);
	});

	test("Held operations refuse Review, prefill and prior approval despite listings and cached rates", async () => {
		const cached = decodeToapisPricingFeed(
			toapisFeed({
				...toapisSnapshot,
				models: {
					...toapisSnapshot.models,
					[model]: {
						...toapisSnapshot.models["doubao-seedream-5-5"],
						source: model,
						references: { covered: 10 },
					},
				},
				rates: [...toapisSnapshot.rates, { model, tier: {}, usd: "0.025" }],
			}),
		);
		if (!cached) throw new Error("Invalid Muse feed fixture");

		const { prior, click, service, calls, db } = await setup(undefined, cached);
		expect(parseDerivedRequest(prior.request)).toBeNull();
		expect(queueRowFor(key)).toBeUndefined();
		expect(toapisSchemas(key)).toBeUndefined();
		expect(toapisImageContract(key)).toBeUndefined();
		const saved = { v: 1, provider: "toapis", model, operation, options: {}, text: {} } as const;
		expect(imagePrefill(saved, "Pier", "toapis").composer.model).not.toBe("derived");
		expect(await service.submit("owner", click)).toEqual({ error: "stale" });
		expect(
			await service.submit("owner", { ...click, key: { ...click.key, model: "muse-image-2" } }),
		).toEqual({ error: "invalid" });
		expect(await imageJobStore(db).list()).toHaveLength(0);
		expect(calls).toEqual([]);
	});
	test("A prior claim binds the draft and consent after the ID is removed. Only the original task can settle.", async () => {
		const app = await setup();
		const { click, prior } = app;
		const id = await app.claim();
		await app.snapshot(2, ["muse-image-2"]);
		const next = await app.restart(id);
		expect(await next.service.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const change = edit
			? { references: [...(click.draft.references ?? [])].reverse() }
			: { prompt: "other" };
		expect(
			await next.service.submit("owner", { ...click, draft: { ...click.draft, ...change } }),
		).toEqual({ error: "invalid" });
		const link = () =>
			next.db.use((conn) =>
				conn.transaction((tx) =>
					resultLinkStore(next.db, () => app.started).disclose(tx, id, {
						position: 1,
						role: "primary",
					}),
				),
			);
		expect(await next.refresh(id, { ...complete, model: "muse-image-2" })).toMatchObject({
			state: "waiting",
			tracking: "paused",
			billing: { status: "unknown" },
		});
		expect(await link()).toBeNull();
		expect(await next.refresh(id, { ...complete, billing: { status: "pending" } })).toMatchObject({
			library: "saved",
			quote: prior.quote,
			billing: { status: "unknown" },
		});
		expect((await link())?.url).toBe(result.url);
		const final = await app.restart(id);
		expect(await final.refresh(id, complete)).toMatchObject({
			library: "saved",
			quote: prior.quote,
			billing: { status: "settled", credits: "5", usd: "0.025" },
		});
		expect(
			await final.store.save("toapis", "rotated-offline-key", app.started, false, 1),
		).toBeTrue();
		expect(await final.service.submit("owner", click)).toEqual({ jobId: id });
		await final.refresh(id, complete);
		expect(app.calls).toEqual([poll, poll, download, poll]);
	});
	test("saves one result and reopens its bytes after restart and re-pin", async () => {
		const app = await setup();
		const id = await app.claim();
		expect(await app.summary()).toMatchObject({ state: "waiting", taskId: task.id });
		for (const status of ["queued", "pending"])
			expect(await app.refresh(id, { ...task, status, task_id: task.id })).toMatchObject({
				state: "waiting",
			});
		expect(await app.refresh(id, { ...task, status: "in_progress" })).toMatchObject({
			state: "running",
		});
		const saved = await app.refresh(id, { ...complete, success: true });
		expect(saved).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "settled", credits: "5" },
		});
		expect(JSON.stringify(saved)).not.toMatch(sensitive);
		const { db, refresh } = await app.restart(id);
		expect(await refresh(id, { ...complete, result: null })).toMatchObject({
			library: "saved",
			message: null,
		});
		const image = await createGallery(db).openImage(id, new AbortController().signal);
		try {
			expect(image?.bytes).toEqual(referencePng);
		} finally {
			image?.release();
		}
		expect(app.calls).toEqual([poll, poll, poll, poll, download, poll]);
	});

	describe("Muse Image 2", () => {
		const operationKey = { ...key, model: "muse-image-2" };
		const links = ["https://images.example.org/paper.png", "https://images.example.org/crane.png"];
		const prompt = edit ? "Fold @Image1 into @Image2" : "A paper crane";
		const body = {
			model: "muse-image-2",
			prompt,
			size: "1:1",
			resolution: "2K",
			n: 1,
			disable_nsfw: false,
			...(edit && { image_urls: links }),
		};

		test.each([
			["listed", "1K"],
			["listed", "2K"],
			["absent", "2K"],
			["stale", "2K"],
		] as const)(
			"Auto requires consent and checks its own listing at claim (%s, %s)",
			async (access, resolution) => {
				const { service, snapshot, advance, calls, posts, summary, jobs, prior } = await setup();
				const row = queueRowFor(operationKey);
				if (!row) throw Error("Missing Muse Image 2 row");
				const references = Array.from(
					{ length: 20 },
					(_, i) => `https://images.example.org/paper-${i + 1}.png`,
				);
				const request = {
					operationKey,
					draft: {
						...createDerivedDraft(row, ` ${prompt} `),
						options: { size: "auto", resolution },
						...(edit && { references: references.map((url) => ({ kind: "url", url })) }),
					},
					count: 1,
					retryLimit: 0,
					acceptUnknown: false,
				};
				const input = parseDerivedRequest(request);
				if (!input) throw Error("Invalid Muse Image 2 draft");
				const review = await service.review("owner", input);
				if (!("token" in review)) throw Error("Missing Muse Image 2 Review");
				expect(review).toMatchObject({
					quote: { status: "unknown" },
					requiresConsent: true,
					acceptUnknown: false,
					access: { state: "listed" },
					wording: {
						priceNotes: expect.arrayContaining([
							expect.stringContaining("per generated image and resolution tier"),
							`Requested size Auto. Billing tier ${resolution}.`,
							expect.stringMatching(/Auto.*ToAPIs may choose the shape even with references/),
						]),
					},
				});
				const click = parseDerivedRequest(
					{ ...request, token: review.token, acceptUnknown: true },
					"submit",
				);
				if (!click) throw Error("Invalid Muse Image 2 submission");
				expect(await service.submit("owner", { ...click, acceptUnknown: false })).toEqual({
					error: "invalid",
				});
				expect(await service.submit("owner", { ...click, token: prior.click.token })).toEqual({
					error: "invalid",
				});
				const changed = { ...click.draft, options: { ...click.draft.options, size: "1:1" } };
				expect(await service.submit("owner", { ...click, draft: changed })).toEqual({
					error: "invalid",
				});
				if (edit) {
					const draft = { ...click.draft, references: click.draft.references?.toReversed() };
					expect(await service.submit("owner", { ...click, draft })).toEqual({ error: "invalid" });
				}
				expect(calls).toEqual([]);
				if (access === "absent") await snapshot(2, [model]);
				if (access === "stale") advance(inventoryFreshMs);
				const claim = await service.submit("owner", click);
				if (access !== "listed") {
					expect(claim).toMatchObject({ error: "stale", review: { access: { state: access } } });
					expect(await jobs.list()).toEqual([]);
					expect(calls).toEqual([]);
					return;
				}
				expect(claim).toHaveProperty("jobId");
				expect(await service.submit("owner", click)).toEqual(claim);
				expect(await summary()).toMatchObject({ state: "waiting", taskId: task.id });
				expect(calls).toEqual([`POST ${endpoint}`]);
				expect(posts).toEqual([
					{ ...body, size: "auto", resolution, ...(edit && { image_urls: references }) },
				]);
			},
		);

		test("the 2026-12-23 re-pin renews an open Review and keeps a sent job", async () => {
			const app = await setup();
			const { db, store, service, calls, jobs } = app;
			const row = queueRowFor(operationKey);
			if (row?.key.provider !== "toapis") throw Error("Missing Muse Image 2 row");
			const { references } = row;
			// The page, reference limit and row digest from before the re-pin. The rest is current.
			const earlier = {
				...row,
				page: { accessed: "2026-12-18", sha256: "0367a53" },
				...(references && {
					references: { ...references, max: 10, localMax: 10, documentedMax: 10 },
				}),
			};
			const rowDigest = edit
				? "a6dfc3f64f705ba237bc993221ad190b8d18ce3c2e24a14de03d29e3322af020"
				: "7cb9ca418da85da67e48a9e40ddfa883266f1814214b8da6f662638bee0b3ef6";
			const toapis = await loadBundledPricing("toapis");
			if (toapis?.provider !== "toapis") throw new Error("Missing ToAPIs feed");
			const before = await createSubmissionQueue(
				db,
				store.credential,
				jobs,
				async () => ({ toapis }),
				() => app.started,
				undefined,
				undefined,
				{ rows: { ...derivedRows, row: () => earlier }, contracts: () => rowDigest },
			);
			const request = {
				operationKey,
				draft: {
					...createDerivedDraft(row, prompt),
					...(edit && { references: links.map((url) => ({ kind: "url", url })) }),
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			};
			const reviewed = async () => {
				const input = parseDerivedRequest(request);
				const review = input && (await before.review("owner", input));
				if (!review || !("token" in review)) throw Error("Missing the earlier Review");
				expect(review.wording.samePath).toContain("read 2026-12-18 (0367a53)");
				const click = parseDerivedRequest(
					{ ...request, token: review.token, acceptUnknown: true },
					"submit",
				);
				if (!click) throw Error("Invalid earlier submission");
				return click;
			};
			const open = await reviewed();
			expect(await service.submit("owner", open)).toMatchObject({
				error: "stale",
				review: {
					wording: {
						samePath: expect.stringContaining("read 2026-12-23 (75629e9)"),
						...(edit && {
							edit: {
								limit: "This model takes 1–20 references.",
							},
						}),
					},
				},
			});
			expect(await jobs.list()).toEqual([]);
			expect(calls).toEqual([]);

			// The same kind of Review was accepted before the re-pin. Its job and click still work.
			const sent = await reviewed();
			const claim = await before.submit("owner", sent);
			if (!("jobId" in claim)) throw Error(JSON.stringify(claim));
			const next = await app.restart(claim.jobId, sent);
			const stored = (await imageJobStore(next.db).get(claim.jobId))?.contract ?? null;
			expect(JSON.parse(stored ?? "{}")).toMatchObject({ rowDigest });
			expect(contractReader(stored, "image", "toapis", { model: "muse-image-2", operation })).toBe(
				"current",
			);
			expect(await next.refresh(claim.jobId, { ...complete, model: "muse-image-2" })).toMatchObject(
				{
					state: "completed",
					library: "saved",
					billing: { status: "settled", credits: "5" },
				},
			);
			expect(calls).toEqual([`POST ${endpoint}`, poll, download]);
			expect(app.posts).toEqual([body]);
		});
	});

	if (!edit) {
		test("a conflicting status identity pauses after restart and re-pin", async () => {
			const app = await setup();
			const id = await app.claim();
			const next = await app.restart(id);
			expect(await next.refresh(id, { ...complete, task_id: "other" })).toMatchObject({
				state: "waiting",
				tracking: "paused",
			});
			expect((await imageJobStore(next.db).get(id))?.pause_reason).toBe("unknown-status");
			expect(app.calls).toEqual([poll]);
		});

		test("a completion with success false pauses without downloading the result", async () => {
			const app = await setup();
			const id = await app.claim();
			expect(await app.refresh(id, { ...complete, success: false })).toMatchObject({
				state: "waiting",
				tracking: "paused",
			});
			expect((await imageJobStore(app.db).get(id))?.pause_reason).toBe("unknown-status");
			expect(app.calls).toEqual([poll]);
		});

		test("an expired result with the wrong type retains its hold across restart", async () => {
			const delivery = { type: "video", data: [result] };
			const app = await setup();
			const id = await app.claim();
			const held = {
				state: "completed",
				library: "unsupported",
				unsupportedImageResult: true,
				message: expect.stringContaining("did not return a single image"),
				retryable: false,
				billing: { status: "settled", credits: "5" },
			};
			expect(await app.refresh(id, { ...complete, result: delivery, expires_at: 1 })).toMatchObject(
				held,
			);
			const next = await app.restart(id);
			expect(await next.summary()).toMatchObject(held);
			expect(await next.saves.retry(id)).toBe(false);
			expect(app.calls).toEqual([poll]);
		});

		test("the original malformed result explains the hold after refresh and key removal", async () => {
			const app = await setup();
			const id = await app.claim();
			const held = await app.refresh(id, { ...complete, result: { type: "image", data: [] } });
			expect(held?.message).toContain("did not return a single image");
			const next = await app.restart(id);
			await next.refresh(id, complete);
			await next.store.remove("toapis");
			expect(await next.summary()).toMatchObject({
				library: "unsupported",
				unsupportedImageResult: true,
				message: held?.message,
				canRefresh: false,
			});
			expect(app.calls).toEqual([poll, poll]);
		});

		test("a billed image outside the standard Gallery profile is held", async () => {
			const bytes = await sharp({
				create: { width: 5001, height: 4000, channels: 3, background: "#000" },
			})
				.png()
				.toBuffer();
			const app = await setup(
				() => new Response(bytes, { headers: { "content-type": "image/png" } }),
			);
			const id = await app.claim();
			expect(await app.refresh(id, complete)).toMatchObject({
				state: "completed",
				library: "unsupported",
				retryable: false,
				billing: { status: "settled", credits: "5" },
			});
			const later = await app.refresh(id, { ...complete, result: null });
			expect(later).not.toHaveProperty("unsupportedImageResult");
			expect(later?.message).toBeNull();
			expect(app.calls).toEqual([poll, download, poll]);
		});
	}
	test("a lost reply stays unknown across restart without lookup or another POST", async () => {
		const app = await setup();
		const jobId = await app.claim(true);
		const unknown = { state: "unknown", taskId: null, canLookup: false, canRefresh: false };
		expect(await app.summary()).toMatchObject(unknown);
		const { db, jobs, summary } = await app.restart(jobId);
		await jobs.refresh(jobId);
		await jobs.lookup(jobId);
		expect(await summary()).toMatchObject(unknown);
		expect(await imageJobStore(db).get(jobId)).toMatchObject({
			state: "unknown",
			task_id: null,
			business_id: null,
		});
		expect(app.calls).toEqual([]);
	});

	test("a failed task keeps provider text out of Jobs and never downloads", async () => {
		const app = await setup();
		const id = await app.claim();
		const failed = await app.refresh(id, {
			...task,
			status: "failed",
			error: { message: "private-echo https://images.example.org" },
		});
		expect(failed).toMatchObject({ state: "failed", taskId: task.id });
		expect(JSON.stringify([failed, await imageJobStore(app.db).get(id)])).not.toMatch(sensitive);
		expect(app.calls).toEqual([poll]);
	});

	test("expires a billed delivery without requesting bytes", async () => {
		const app = await setup();
		const id = await app.claim();
		expect(await app.refresh(id, { ...complete, expires_at: 1 })).toMatchObject({
			state: "completed",
			library: "expired",
			retryable: false,
			billing: { status: "settled" },
		});
		expect(app.calls).toEqual([poll]);
	});

	test("retries failed downloads without resubmitting the request", async () => {
		let available = false;
		const app = await setup(() => (available ? png() : new Response(null, { status: 404 })));
		const id = await app.claim();
		const expires_at = Math.ceil(app.started / 1000) + 300;
		await app.refresh(id, { ...complete, expires_at });
		for (const delay of saveBackoff) {
			app.advance(delay);
			app.saves.recheck();
			await app.saves.idle();
		}
		expect(await app.summary()).toMatchObject({ library: "failed", retryable: true });
		const paused = await app.refresh(id, { ...complete, result: null });
		expect(paused).toMatchObject({
			library: "failed",
			retryable: false,
			message: expect.stringContaining("Refresh"),
		});
		expect(await app.saves.retry(id)).toBe(false);
		// A malformed status without an expiry does not renew the original link.
		app.advance(300_000);
		expect(await app.summary()).toMatchObject({
			library: "failed",
			retryable: false,
			expiresAt: expires_at * 1000,
			message: "The provider's last reported image expiry has passed.",
		});
		expect(await app.saves.retry(id)).toBe(false);
		expect(await app.refresh(id, { ...complete, expires_at: expires_at + 600 })).toMatchObject({
			library: "failed",
			retryable: true,
		});
		app.advance(15_000);
		available = true;
		expect(await app.saves.retry(id)).toBe(true);
		await app.saves.idle();
		expect(await app.summary()).toMatchObject({ library: "saved" });
		expect(app.calls).toEqual([poll, download, download, download, poll, poll, poll, download]);
	});
});

// The former, test-only image composer projection and its server schemas.
// Neither resolver is registered with a production Queue.
test("Muse Image mixed edits replay after restart and never claim an unused upload", async () => {
	const sizes = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;
	const sha256 = "4c4c8fd35a348b19a7faf55e10c7217756723ab9518671f8837255e880dfacab";
	const row = {
		combinations: [],
		count: 1,
		d4: { d4: "open-absent" },
		fields: [
			{
				kind: "enum",
				preselect: "1:1",
				values: sizes,
				wire: "size",
			},
		],
		key: {
			model: "muse-image",
			operation: "reference-image-edit",
			provider: "toapis",
			route: "POST /v1/images/generations",
		},
		page: { accessed: "2026-12-13", sha256 },
		prompt: { documented: false, max: 5000, min: 1 },
		references: {
			documentedMax: 10,
			file: {},
			localMax: 10,
			max: 10,
			min: 1,
			order: { caveat: true },
			wire: "image_urls",
		},
		saveBound: { mode: "tier", statement: "gallery" },
	} as const;
	const schemas = {
		metadata: {
			catalog: {
				schema: { additionalProperties: false, properties: {}, required: [], type: "object" },
				sha256,
			},
			rest: null,
		},
		top: {
			catalog: {
				schema: {
					additionalProperties: false,
					properties: {
						disable_nsfw: { enum: [false], type: "boolean" },
						image_urls: {
							items: { format: "uri", type: "string" },
							maxItems: 10,
							minItems: 1,
							type: "array",
						},
						model: { enum: ["muse-image"], type: "string" },
						n: { enum: [1], type: "integer" },
						prompt: { maxLength: 5000, minLength: 1, type: "string" },
						size: {
							enum: sizes,
							type: "string",
						},
					},
					required: ["model", "prompt", "n", "disable_nsfw", "image_urls"],
					type: "object",
				},
				sha256,
			},
			rest: null,
		},
	} as const;
	const evidence = {
		catalog: "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486",
		imageStatus: "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f",
	};
	const contract = createHash("sha256")
		.update(canonicalJson({ row, schemas, evidence }))
		.digest("hex");
	expect(contract).toBe("024aab84b2e682dd033a502ce6d46f4f057bd27e0faa5ec40041b09ba556cd2b");
	const options = {
		rows: { row: () => imageQueueRowFor([row], row.key), schemas: () => schemas },
		contracts: () => contract,
	};
	await checkHeldFileEdit(
		{ row, options },
		"A paper crane",
		"https://images.example.org/crane.png",
	);
});
