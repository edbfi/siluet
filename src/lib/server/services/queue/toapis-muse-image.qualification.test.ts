import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { galleryProfile } from "../../../shared/gallery/limits";
import {
	createDerivedDraft,
	type DerivedDraft,
	referenceFileByteLimit,
	validateDerivedDraft,
} from "../../../shared/image-studio/derived";
import { buildDerivedFor, fillTemplate } from "../../../shared/image-studio/derived-request";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import {
	decodeToapisPricingFeed,
	type ToapisPricingFeed,
} from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { submitCooldown } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { toapisImageContract, toapisSchemas } from "../../providers/toapis/image-contracts";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { contractReader, imageJobContract } from "./contract";
import {
	parseDerivedRequest,
	resolveDerived,
	derivedRows as rows,
	validDerivedBody,
} from "./derived";
import { parseQueueRequest } from "./request";
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

function resolve(value: unknown) {
	const live = parseDerivedRequest(value, "submit");
	return live && resolveDerived(live);
}

const model = "muse-image";
const prompt = "Fold a map into a paper crane from https://example.org/private-map?sig=prompt";
const sizes = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const links = Array.from(
	{ length: 10 },
	(_, i) => `https://images.example.org/${i}.png?sig=map-${i}%2B#crop`,
);
const extra = "https://images.example.org/extra.png";
const references = links.map((url) => ({ kind: "url" as const, url }));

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
const post = `POST ${endpoint}`;
const poll = `GET ${endpoint}/${task.id}`;
const download = `download ${result.url}`;
const sensitive =
	/offline-muse-image|private-map|Fold a map|images\.example|sig=|#crop|private-echo|crane\.png/i;
const png = () => new Response(referencePng, { headers: { "content-type": "image/png" } });

describe.each(["text-to-image", "reference-image-edit"] as const)("Muse Image %s", (operation) => {
	const edit = operation === "reference-image-edit";
	const key = {
		provider: "toapis",
		route: "POST /v1/images/generations",
		model,
		operation,
	} as const;
	const body = {
		model,
		prompt,
		size: "1:1",
		n: 1,
		disable_nsfw: false,
		...(edit && { image_urls: links }),
	};
	function input() {
		const row = rows.row(key);
		if (!row) throw new Error(`Missing Muse Image ${operation}`);
		const draft = createDerivedDraft(row, prompt);
		if (edit) draft.references = references;
		return { operationKey: key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
	}

	test("requests one image at each documented size and refuses other wire fields", () => {
		const request = input();
		const { draft } = request;
		const schemas = rows.schemas(key);
		if (!schemas) throw new Error("Missing Muse schemas");
		expect(draft.options).toEqual({ size: "1:1" });
		expect(rows.row(key)?.fields).toEqual([
			{ wire: "size", kind: "enum", values: sizes, preselect: "1:1" },
		]);
		for (const size of sizes) {
			const outgoing = resolve({
				...request,
				draft: { ...draft, options: { size } },
			})?.request;
			expect(outgoing).toEqual({
				method: "POST",
				url: endpoint,
				body: { ...body, size },
			});
		}
		const outgoing = resolve(request)?.request;
		if (outgoing?.url !== endpoint) throw new Error("No Muse request");
		const changes: DerivedDraft["options"][] = [
			{ n: 2 },
			{ disable_nsfw: true },
			{ size: "auto" },
			{ size: "9:21" },
			{ resolution: "2K" },
			{ quality: "high" },
			{ image_size: "1K" },
			{ aspect_ratio: "1:1" },
			{ reference_images: links },
			{ client_business_id: "order" },
			{ callback_url: links[0] },
			{ image_urls: [] },
			{ image_urls: edit ? [...links, extra] : links },
		];
		for (const change of changes)
			expect(
				validDerivedBody(key, schemas, { ...outgoing, body: { ...outgoing.body, ...change } }),
			).toBe(false);
	});

	test("enforces the prompt envelope and reference boundaries before Queue", () => {
		const request = input();
		const parse = (changes: Record<string, unknown>) =>
			resolve({ ...request, draft: { ...request.draft, ...changes } });
		const limit = "🗺".repeat(5000);
		expect(parse({ prompt: limit })?.request?.body).toHaveProperty("prompt", limit);
		for (const prompt of ["  ", `${limit}a`]) expect(parse({ prompt })).toBeNull();
		for (const options of [
			{ size: "1:1", n: 2 },
			{ size: "1024x1024" },
			{ size: "auto" },
			{ size: "1:1", resolution: "4K" },
		])
			expect(parse({ options })).toBeNull();
		expect(parse({ references: [] })).toBeNull();
		expect(parse({ references: [...references, { kind: "url", url: extra }] })).toBeNull();
		if (edit) {
			expect(parse({ references: references.slice(0, 1) })?.request?.body).toHaveProperty(
				"image_urls",
				[links[0]],
			);
			for (const url of ["data:image/png;base64,AAAA", "http://127.0.0.1/a.png"])
				expect(parse({ references: [{ kind: "url", url }] })).toBeNull();
			const limits = rows.row(key)?.references;
			expect(limits).toMatchObject({ min: 1, max: 10, localMax: 10, order: { caveat: true } });
			expect(referenceFileByteLimit("toapis", limits)).toBe(30_000_000);
		}
	});

	if (edit)
		test("keeps local file slots in order and validates the filled request", () => {
			const row = rows.row(key);
			const schemas = rows.schemas(key);
			if (!row || !schemas) throw new Error("Missing Muse edit");
			const draft = {
				...input().draft,
				references: [references[0], { kind: "file" }, ...references.slice(2)],
			};
			const checked = validateDerivedDraft(row, draft);
			if (!checked.ok) throw new Error("Invalid mixed edit");
			const template = buildDerivedFor(row, checked.draft);
			expect(validDerivedBody(key, schemas, template)).toBe(true);
			expect(template.body).toHaveProperty("image_urls", [
				links[0],
				slotPlaceholder(2),
				...links.slice(2),
			]);
			expect(fillTemplate(template, {})).toBeNull();
			const invalid = fillTemplate(template, { 2: "not a URL" });
			if (!invalid) throw new Error("Missing invalid receipt fixture");
			expect(validDerivedBody(key, schemas, invalid)).toBe(false);
			const filled = fillTemplate(template, { 2: links[1] });
			if (!filled) throw new Error("Missing filled request");
			expect(validDerivedBody(key, schemas, filled)).toBe(true);
			expect(filled.body).toEqual(body);
		});

	let directory: string | undefined;
	let close: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await close?.();
		close = undefined;
		if (directory) await rm(directory, { recursive: true, force: true });
		directory = undefined;
	});

	async function setup(
		submit = () => Response.json(task),
		media = png,
		cached?: ToapisPricingFeed,
	) {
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
					if (init.method !== "POST") return Response.json(status);
					if (headers.get("content-type") !== "application/json")
						return new Response(null, { status: 415 });
					posts.push(JSON.parse(String(init.body)));
					return submit();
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
			const queueFor = (options?: DerivedQueueOptions) =>
				createSubmissionQueue(
					db,
					store.credential,
					jobs,
					async () => feeds,
					() => now,
					undefined,
					undefined,
					options,
				);

			return {
				db,
				store,
				queueFor,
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
		const { db, store, queueFor, summary } = runtime;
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
		await snapshot(1, [model]);

		const service = await queueFor();
		const request = input();
		const live = parseDerivedRequest(request);
		if (!live) throw new Error("Missing Muse request");
		const review = await service.review("owner", live);
		if (!("token" in review)) throw new Error("Missing Muse Review");
		const click = parseDerivedRequest(
			{ ...request, token: review.token, acceptUnknown: true },
			"submit",
		);
		if (!click) throw new Error("Invalid Muse submit");

		return {
			...runtime,
			started: now,
			review,
			click,
			service,
			calls,
			snapshot,
			advance: (ms: number) => {
				now += ms;
			},
			async claim() {
				const claim = await service.submit("owner", click);
				if (!("jobId" in claim)) throw new Error("Missing Muse claim");
				expect(posts).toEqual([body]);
				const stored = await imageJobStore(db).get(claim.jobId);
				expect(stored).toMatchObject({ model, operation, business_id: null, accepted_unknown: 1 });
				expect(JSON.parse(stored?.contract ?? "null")).toMatchObject({
					operationKey: key,
					rowDigest: edit
						? "024aab84b2e682dd033a502ce6d46f4f057bd27e0faa5ec40041b09ba556cd2b"
						: "cf88d2bf367075eb20328b4767dc02c336e61332f30a5cacd34312dc3f7a9162",
					adapter: "toapis-image-v1",
					result: { envelope: "toapis-image-v1", responseModel: model },
					statusRoute: "GET /v1/images/generations/{task_id}",
				});
				expect(JSON.stringify([review, stored, await summary()])).not.toMatch(sensitive);
				return claim.jobId;
			},
			async restart(jobId: string) {
				await close?.();
				const next = await open();
				const reopened = await next.queueFor({ contracts: () => "0".repeat(64) });
				expect(await reopened.submit("owner", click)).toEqual({ jobId });
				return next;
			},
		};
	}

	test("only the original operation and exact response identity can read a Muse claim", () => {
		const job = { model, operation };
		const contract = imageJobContract(key, "a".repeat(64), undefined);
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

	test("only the derived production path accepts this exact key", () => {
		expect(queueRowFor(key)?.key).toEqual(key);
		expect(toapisSchemas(key)).toBeDefined();
		expect(toapisImageContract(key)).toBeDefined();
		expect(parseQueueRequest(input())).toBeNull();
		expect(parseDerivedRequest(input())).not.toBeNull();
	});

	test("saves one result and reopens its bytes after restart and re-pin", async () => {
		const app = await setup(() => Response.json({ ...task, task_id: task.id, success: true }));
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
		expect(app.calls).toEqual([post, poll, poll, poll, poll, download, poll]);
	});

	test("Review discloses the unpriced request, unconfirmed filtering and Gallery limits", async () => {
		const { review } = await setup();
		expect(review).toMatchObject({
			access: { state: "listed" },
			blockers: [],
			quote: { status: "unknown", reason: "rate-unavailable", maxAttempts: 1 },
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			wording: {
				d4: [d4Disclosure("toapis")],
				gallery: expect.stringContaining("Gallery saves images up to 20 megapixels."),
				priceNotes: expect.arrayContaining([expect.stringContaining("lost reply")]),
				samePath: expect.stringContaining(
					"2026-12-13 (4c4c8fd). Same request path as verified minimax-h3-image on ToAPIs. This model was not tested individually.",
				),
			},
		});
		expect(galleryProfile("toapis", model, operation)).toMatchObject({
			pixels: 20_000_000,
			pngPixels: 20_000_000,
			edge: 16_384,
			bytes: 80 * 1024 * 1024,
		});
		if (edit) {
			expect(review.wording.edit?.order).toContain("ToAPIs does not say whether order matters");
			expect(review.wording.edit?.limit).toContain("no file limits specific to Muse");
		}
	});

	test("a cached flat rate still requires consent and a matching draft before dispatch", async () => {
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
		const { review, service, click, calls, db, queueFor } = await setup(
			undefined,
			undefined,
			cached,
		);
		expect(review).toMatchObject({
			quote: { status: "unknown", reason: "rate-unavailable" },
			requiresConsent: true,
			acceptUnknown: false,
		});
		expect(await service.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const repinned = await queueFor({ rows, contracts: () => "0".repeat(64) });
		expect(await repinned.submit("owner", click)).toMatchObject({ error: "stale" });
		const changed = edit ? { references: [...references].reverse() } : { options: { size: "4:5" } };
		expect(
			await service.submit("owner", { ...click, draft: { ...click.draft, ...changed } }),
		).toEqual({ error: "invalid" });

		expect(calls).toEqual([]);
		expect(await imageJobStore(db).list()).toHaveLength(0);
	});

	// The provider checks identity and result shape before either operation reaches Save.
	if (!edit) {
		test("an incomplete acknowledgement with an error stays uncertain across restart with zero reads", async () => {
			const app = await setup(() =>
				Response.json({ model, object: "image", error: { code: "invalid_params" } }),
			);
			const id = await app.claim();
			const next = await app.restart(id);
			await next.jobs.refresh(id);
			expect(await next.summary()).toMatchObject({
				state: "unknown",
				taskId: null,
				canLookup: false,
				canRefresh: false,
			});
			expect(app.calls).toEqual([post]);
		});

		test("a conflicting status identity pauses after restart and re-pin", async () => {
			const app = await setup();
			const id = await app.claim();
			const next = await app.restart(id);
			expect(await next.refresh(id, { ...complete, task_id: "other" })).toMatchObject({
				state: "waiting",
				tracking: "paused",
			});
			expect((await imageJobStore(next.db).get(id))?.pause_reason).toBe("unknown-status");
			expect(app.calls).toEqual([post, poll]);
		});

		test("a completion with success false pauses without downloading the result", async () => {
			const app = await setup();
			const id = await app.claim();
			expect(await app.refresh(id, { ...complete, success: false })).toMatchObject({
				state: "waiting",
				tracking: "paused",
			});
			expect((await imageJobStore(app.db).get(id))?.pause_reason).toBe("unknown-status");
			expect(app.calls).toEqual([post, poll]);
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
			expect(app.calls).toEqual([post, poll]);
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
			expect(app.calls).toEqual([post, poll, poll]);
		});

		test("a billed image outside the standard Gallery profile is held", async () => {
			const bytes = await sharp({
				create: { width: 5001, height: 4000, channels: 3, background: "#000" },
			})
				.png()
				.toBuffer();
			const app = await setup(
				undefined,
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
			expect(app.calls).toEqual([post, poll, download, poll]);
		});
	}

	test("claim rechecks freshness and the exact image ID even with the Seedream flag", async () => {
		const { service, click, calls, db, snapshot, advance } = await setup();
		advance(inventoryFreshMs);
		expect(await service.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "stale" }, acceptUnknown: false },
		});
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).list()).toHaveLength(0);

		await snapshot(2, ["muse-video", "muse-image-preview"]);
		expect(await service.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "absent" } },
		});
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).list()).toHaveLength(0);
	});

	test("a confirmed refusal cannot leak provider echoes or replay the POST", async () => {
		using logs = spyOn(console, "log");
		using warnings = spyOn(console, "warn");
		using errors = spyOn(console, "error");
		const error = {
			code: "invalid_params",
			message: `private-echo ${credential} ${prompt} ${links[0]}`,
		};
		const app = await setup(() => Response.json({ error }, { status: 400 }));
		const jobId = await app.claim();
		expect(await app.summary()).toMatchObject({
			state: "rejected",
			canLookup: false,
			retryable: false,
		});
		expect(await app.service.submit("owner", app.click)).toEqual({ jobId });
		expect(JSON.stringify([logs, warnings, errors].flatMap((log) => log.mock.calls))).not.toMatch(
			sensitive,
		);
		expect(app.calls).toEqual([post]);
	});

	test("an acknowledged task can finish and save after the descriptor is re-pinned", async () => {
		const app = await setup();
		const id = await app.claim();
		const next = await app.restart(id);
		expect(await next.refresh(id, complete)).toMatchObject({
			state: "completed",
			taskId: task.id,
			library: "saved",
		});
		expect(app.calls).toEqual([post, poll, download]);
	});

	test("a lost reply stays unknown across restart without lookup or another POST", async () => {
		const app = await setup(() => {
			throw new Error(`lost reply ${links[0]}`);
		});
		const jobId = await app.claim();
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
		expect(app.calls).toEqual([post]);
	});

	test("honors submit throttling without retrying", async () => {
		const app = await setup(() =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" } },
			),
		);
		await app.claim();
		expect(await app.summary()).toMatchObject({ state: "unknown", throttled: true });
		expect(await app.db.use((tx) => submitCooldown(tx, "toapis"))).toBe(app.started + 30_000);
		expect(app.calls).toEqual([post]);
	});

	test("a failed task keeps provider text out of Jobs and never downloads", async () => {
		const app = await setup();
		const id = await app.claim();
		const failed = await app.refresh(id, {
			...task,
			status: "failed",
			error: { message: `private-echo ${prompt} ${links[0]}` },
		});
		expect(failed).toMatchObject({ state: "failed", taskId: task.id });
		expect(JSON.stringify([failed, await imageJobStore(app.db).get(id)])).not.toMatch(sensitive);
		expect(app.calls).toEqual([post, poll]);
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
		expect(app.calls).toEqual([post, poll]);
	});

	test("retries failed downloads without resubmitting the request", async () => {
		let available = false;
		const app = await setup(undefined, () =>
			available ? png() : new Response(null, { status: 404 }),
		);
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
		expect(app.calls).toEqual([
			post,
			poll,
			download,
			download,
			download,
			poll,
			poll,
			poll,
			download,
		]);
	});
});
