import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import {
	dispatched,
	openReferenceRuntime,
	stageReferences,
} from "../file-edit/poyo-references.fixture";
import { parseFileRequest } from "../file-edit/request";
import { orderedBody } from "../file-edit/request.fixture";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { derivedRows, parseDerivedRequest, validDerivedBody } from "./derived";

const models = [
	["flux-3.1-image", "44.8", "4.8"],
	["flux-3.1-image-fast", "17.6", "2.4"],
	["muse-image-2", "1.8", "1.8"],
] as const;
const route = "POST /api/generate/submit";
const submitUrl = "https://api.poyo.ai/api/generate/submit";
const links = [
	"https://images.example.org/z.webp?sig=A%2bZ&v=1&v=2",
	"http://images.example.org/a.jpg",
	...Array.from({ length: 8 }, (_, i) => `https://images.example.org/${i}.png`),
];
const scope = { owner: "creator", session: "test-session", draft: crypto.randomUUID() };
const result = "https://cdn.example.net/lantern.png";

async function setup(outcome: "saved" | "unsupported" | "unknown") {
	let now = bundledPoyoTime;
	const dir = await createOwnerDirectory();
	const db = await openRuntimeInstallation(dir);
	await claimOwner(db, scope.owner, scope.session, now);
	await providerStore(db).save("poyo", "fixture-key", now, false, 0);
	const posts: unknown[] = [];
	const reads: string[] = [];
	const downloads: string[] = [];
	const uploads: number[] = [];
	const feeds = await loadStudioPricingFeeds(now, dir);
	const runtime = await openReferenceRuntime(db, {
		rows: derivedRows,
		feeds,
		now: () => now,
		async fetch(url, init) {
			if (url.endsWith("/api/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 100 } });
			const task_id = "lantern-task";
			if (init.method === "POST") {
				posts.push({ url, body: JSON.parse(String(init.body)) });
				return outcome === "unknown"
					? new Response(null, { status: 502 })
					: Response.json({ code: 200, data: { task_id } });
			}
			reads.push(url);
			const files = [result, ...(outcome === "unsupported" ? [`${result}?second`] : [])].map(
				(file_url) => ({ file_type: "image", file_url }),
			);
			return Response.json({ code: 200, data: { task_id, status: "finished", files } });
		},
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (url) => {
				downloads.push(url.pathname);
				return new Response(referencePng, { headers: { "content-type": "image/png" } });
			},
		},
		async upload(_provider, _key, _stage, bytes) {
			// stageReferences tags each staged copy with its original slot.
			if (!(bytes instanceof Uint8Array)) throw new Error("Expected staged image bytes");
			const position = bytes[bytes.length - 1];
			uploads.push(position);
			return { kind: "ready", url: `https://files.poyo.ai/slot-${position}.png` };
		},
	});
	return {
		...runtime,
		feeds,
		db,
		posts,
		uploads,
		downloads,
		reads,
		async refresh(id: string) {
			now += 10_000;
			await runtime.jobs.refresh(id);
			await runtime.autoSave.idle();
			return (await runtime.jobs.list()).find((job) => job.id === id);
		},
		async [Symbol.asyncDispose]() {
			await runtime.close();
			await db.close();
			await rm(dir, { recursive: true, force: true });
		},
	};
}

describe.each(models)("Poyo.ai %s", (model, high, low) => {
	const muse = model === "muse-image-2";
	const defaults = muse
		? { size: "auto", resolution: "2K", output_format: "png" }
		: { size: "auto", resolution: "4K", output_format: "jpeg" };
	const selected = muse
		? { size: "21:9", resolution: "1K", output_format: "webp" }
		: { size: "5:7", resolution: "1K", output_format: "png" };
	const safety: Record<string, boolean> = muse ? {} : { enable_safety_checker: false };
	const key = { provider: "poyo", model, route } as const;

	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const edit = operation === "reference-image-edit";
		const operationKey = { ...key, operation };
		const prompt = edit
			? muse
				? 'Move @Image10  to @Image1\n"@image1"'
				: "Move image 10 to image 1"
			: "Blue lanterns";
		const options = edit ? selected : defaults;
		const references = links.map((url) => ({ kind: "url", url }));
		const draft = {
			model,
			operation,
			prompt: `  ${prompt}\t`,
			options,
			...(edit && { references }),
		};
		const body = { operationKey, draft, count: 1, retryLimit: 0, acceptUnknown: false };
		const input: Record<string, string | boolean | number | string[]> = {
			prompt,
			...options,
			...safety,
		};
		if (edit) input.image_urls = links;

		test(`${operation} checks trimmed prompt, option and reference boundaries`, () => {
			const review = (change: object) =>
				parseDerivedRequest({ ...body, draft: { ...draft, ...change } });
			const min = muse ? 1 : 3;
			for (const length of [min, 20_000])
				expect(review({ prompt: `  ${"a".repeat(length)} ` })).not.toBeNull();
			for (const length of [min - 1, 20_001])
				expect(review({ prompt: `  ${"a".repeat(length)} ` })).toBeNull();
			for (const change of [
				{ n: 1 },
				{ enable_safety_checker: false },
				{ size: muse ? "5:7" : "9:21" },
				{ resolution: muse ? "4K" : "8K" },
				{ output_format: muse ? "jpg" : "webp" },
			])
				expect(review({ options: { ...options, ...change } })).toBeNull();
			if (edit) {
				expect(review({ references: references.slice(0, 1) })).not.toBeNull();
				expect(review({ references: [] })).toBeNull();
				expect(
					review({
						references: [
							...references,
							{ kind: "url", url: "https://images.example.org/extra.png" },
						],
					}),
				).toBeNull();
			} else expect(review({ references })).toBeNull();
		});

		test(`${operation} rejects changed fields and mode on the serialized request`, () => {
			const schemas = derivedRows.schemas(operationKey);
			if (!schemas || "top" in schemas || !schemas.rest) throw new Error(model);
			const wire = { method: "POST", url: submitUrl, body: { model, input } } as const;
			expect(validDerivedBody(operationKey, schemas, wire)).toBe(true);
			expect(validDerivedBody(operationKey, { ...schemas, rest: null }, wire)).toBe(false);
			const callback = { ...wire.body, callback_url: links[0] };
			expect(validDerivedBody(operationKey, schemas, { ...wire, body: callback })).toBe(false);
			const opposite = edit ? "text-to-image" : "reference-image-edit";
			expect(validDerivedBody({ ...operationKey, operation: opposite }, schemas, wire)).toBe(false);
			const wrongRoute = { ...operationKey, route: "POST /v1/images/generations" };
			expect(validDerivedBody(wrongRoute as typeof operationKey, schemas, wire)).toBe(false);
			const valid = (fields: typeof input) =>
				validDerivedBody(operationKey, schemas, { ...wire, body: { model, input: fields } });
			for (const field of Object.keys(input)) {
				const incomplete = { ...input };
				delete incomplete[field];
				expect(valid(incomplete), field).toBe(false);
			}
			expect(valid({ ...input, n: 1 })).toBe(false);
			expect(valid({ ...input, enable_safety_checker: !muse })).toBe(false);
		});

		test(`${operation} signs the price and D4 decision and sends exactly one request`, async () => {
			const live = parseDerivedRequest(body);
			if (!live?.row) throw new Error("Missing Poyo.ai Review");
			expect(createDerivedDraft(live.row).options).toEqual(defaults);
			// The PNG cases deliver one image. A second result must stop Save before download.
			const outcome = options.output_format === "png" ? "saved" : "unsupported";
			await using app = await setup(outcome);
			const review = await app.queue.review(scope.owner, live);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review.quote).toMatchObject({ status: "known", perRequest: edit ? low : high });
			expect(review.requiresAcknowledgement).toBe(muse);
			expect(review.wording.gallery).toContain("20 megapixels. A completed billable image");
			const send = (change: object = {}, acknowledge = muse) => {
				const click = parseDerivedRequest(
					{
						...body,
						draft: { ...draft, ...change },
						token: review.token,
						...(acknowledge && { acknowledgeD4: true }),
					},
					"submit",
				);
				if (!click) throw new Error("Invalid click");
				return app.queue.submit(scope.owner, click);
			};
			if (muse) {
				const toapis = {
					...body,
					operationKey: {
						...operationKey,
						provider: "toapis",
						route: "POST /v1/images/generations",
					},
				};
				expect(parseDerivedRequest(toapis)).toBeNull();
				const transferred = parseDerivedRequest(
					{ ...toapis, token: review.token, acknowledgeD4: true },
					"submit",
				);
				if (!transferred) throw new Error("Missing cross-provider click");
				expect(await app.queue.submit(scope.owner, transferred)).toEqual({ error: "invalid" });
			}
			expect(await send({}, !muse)).toEqual({ error: "invalid" });
			expect(await send({ options: { ...options, n: 1 } })).toEqual({ error: "invalid" });
			if (edit)
				expect(await send({ references: [...references].reverse() })).toEqual({ error: "invalid" });
			const basis = app.feeds.poyoBasis;
			delete app.feeds.poyoBasis;
			expect(await send()).toMatchObject({ error: "stale" });
			app.feeds.poyoBasis = basis;
			expect(app.posts).toEqual([]);
			const claim = await send();
			if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
			const job = await app.refresh(claim.jobId);
			expect(job).toMatchObject({ state: "completed", library: outcome });
			expect(app.reads).toEqual(["https://api.poyo.ai/api/generate/status/lantern-task"]);
			expect(app.downloads).toEqual(outcome === "saved" ? ["/lantern.png"] : []);
			expect(await send()).toEqual(claim);
			expect(app.posts).toEqual([
				{
					url: submitUrl,
					body: { model, input },
				},
			]);
			expect(app.uploads).toEqual([]);
		});
	}

	test("mixed slots check every local copy before any transfer and preserve the signed order", async () => {
		await using app = await setup("unknown");
		const operationKey = { ...key, operation: "reference-image-edit" } as const;
		const prompt = muse ? "Place @Image2 next to @Image1" : "Place image 2 next to image 1";
		const draft = { model, operation: operationKey.operation, prompt, options: defaults };
		const request = (slots: (StageDescriptor | string)[], token?: string, ack = muse) => {
			const value = orderedBody(draft, slots, {
				operationKey,
				...(token && { token, ...(ack && { acknowledgeD4: true }) }),
			});
			const live = parseFileRequest(value, token ? "submit" : "review");
			if (!live || !("derived" in live)) throw new Error("Missing file request");
			return live;
		};
		const local = await stageReferences(app.stages, scope, [1, 3], {
			width: 256,
			height: muse ? 255 : 256,
		});
		const first = local.get(1);
		const last = local.get(3);
		if (!first || !last) throw new Error("Missing stages");
		for (const mime of ["image/webp", "image/gif"] as const)
			expect(
				parseFileRequest(
					orderedBody(draft, [{ ...first, mime, transform: "none" }], { operationKey }),
				),
			).toBeNull();
		if (!muse) {
			for (const shape of [
				{ width: 255, height: 256 },
				{ width: 256, height: 255 },
			]) {
				const small = (await stageReferences(app.stages, scope, [3], shape)).get(3);
				if (!small) throw new Error("Missing small stage");
				expect(await app.files.review(scope, request([small]))).toMatchObject({
					error: "invalid",
					position: 1,
				});
				expect(await app.files.review(scope, request([first, links[0], small]))).toMatchObject({
					error: "invalid",
					position: 3,
				});
			}
		}
		expect(
			await app.files.review(scope, request([first, links[0], { ...last, size: 10_000_001 }])),
		).toMatchObject({ error: "limit", position: 3, limit: 10_000_000 });
		const review = await app.files.review(scope, request([first, links[0], last]));
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		expect(review.quote).toMatchObject({ status: "known", perRequest: high });
		const slots = [review.files[0].stage, links[0], review.files[1].stage];
		expect(await app.files.submit(scope, request([...slots].reverse(), review.token))).toEqual({
			error: "invalid",
		});
		expect(await app.files.submit(scope, request(slots, review.token, !muse))).toEqual({
			error: "invalid",
		});
		const click = request(slots, review.token);
		const basis = app.feeds.poyoBasis;
		delete app.feeds.poyoBasis;
		expect(await app.files.submit(scope, click)).toMatchObject({ error: "stale" });
		app.feeds.poyoBasis = basis;
		expect(app.uploads).toEqual([]);
		expect(app.posts).toEqual([]);
		const claim = await app.files.submit(scope, click);
		if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
		expect(await dispatched(app.db, claim.jobId)).toMatchObject({ state: "unknown" });
		expect(await app.refresh(claim.jobId)).toMatchObject({ state: "unknown" });
		expect(app.reads).toEqual([]);
		expect(await app.files.submit(scope, click)).toEqual(claim);
		expect(app.uploads).toEqual([1, 3]);
		expect(app.posts).toEqual([
			{
				url: submitUrl,
				body: {
					model,
					input: {
						prompt,
						...defaults,
						...safety,
						image_urls: [
							"https://files.poyo.ai/slot-1.png",
							links[0],
							"https://files.poyo.ai/slot-3.png",
						],
					},
				},
			},
		]);
	});
});
