import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import {
	toapisContractRow,
	toapisQueueRows,
	toapisSchemas,
} from "../../../../../scripts/media-catalog/toapis-derive";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { imageQueueRowFor } from "../../../shared/media-catalog/image-queue-row";
import { geminiNanoBanana3OfficialPage as page } from "../../../shared/media-catalog/toapis/gemini-nano-banana-3-official";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { fileDispatcher } from "../file-edit/dispatch";
import { createFileQueue } from "../file-edit/queue";
import { parseFileRequest } from "../file-edit/request";
import { orderedBody } from "../file-edit/request.fixture";
import { openTestStages } from "../file-edit/stages.fixture";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { derivedImageContract, parseDerivedRequest } from "./derived";
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

const model = "gemini-nano-banana-3-official";
const prompt = "A green paper kite with a translucent tail";
const reference = "https://images.example.net/paper-kite.webp";
const priorContracts = {
	"text-to-image": "c6aefdab98cf6f2b24c4fddf56bf03bb98ee708242673d3482256319d7b48cd7",
	"reference-image-edit": "e364b813e911251d12886626f8c87bbe306c26d2871bf298806c06845c9e2686",
};

// Rebuild the previous two offers and check them against the December 11 contract digests.
function prior(operation: keyof typeof priorContracts) {
	if (!page.edit) throw new Error("Missing Official edit evidence.");
	const previous = {
		...page,
		fields: page.fields.filter((field) => field.wire !== "metadata.systemInstruction"),
		accessed: "2026-12-11",
		markdownSha256: "b30814bcc58150175494b225eea4e62c0567d149a23019e3da9381790a4f612b",
		edit: { ...page.edit, hold: undefined },
	};
	return historical(previous, operation, priorContracts[operation]);
}

function historical(guide: typeof page, operation: keyof typeof priorContracts, digest: string) {
	const row = toapisContractRow(guide, model, operation);
	const schemas = toapisSchemas(row, guide);
	const contract = createHash("sha256").update(canonicalJson({ row, schemas })).digest("hex");
	expect(contract).toBe(digest);
	return {
		row,
		options: {
			rows: { row: () => imageQueueRowFor([row], row.key), schemas: () => schemas },
			contracts: () => contract,
		},
	};
}

// The final text offer before the origin hold. Its per-row digest predates the new projection.
const december12 = () =>
	historical(
		page,
		"text-to-image",
		"487ef6c5bc96ff1efb4524f471f5efd9ccf310da9a5bae8261d6c9a0352086d6",
	);

async function harness(model = page.models[0], rejection?: string) {
	const directory = await createOwnerDirectory();
	let db = await openRuntimeInstallation(directory);
	let now = Date.parse("2026-12-12T12:00:00Z");
	const posts: unknown[] = [];
	const downloads: string[] = [];
	const clock = () => now;
	const loadFeeds = async () => ({});
	const scope = { owner: "creator", session: "owner-session", draft: crypto.randomUUID() };
	await claimOwner(db, scope.owner, scope.session, now);
	await providerStore(db).save("toapis", "offline-official-nano-key", now, false, 0);
	await db.use((conn) =>
		recordSnapshot(conn, {
			origin: "https://api.toapis.com",
			scope: "image",
			revision: 1,
			generation: 1,
			checkedAt: now,
			result: { outcome: "succeeded", models: [model] },
		}),
	);
	let count = 1;
	async function open() {
		const store = providerStore(db);
		const jobs = createJobTracking(db, store, {
			now: clock,
			random: () => 0,
			scheduleRead: () => () => {},
			onDelivery: (id, delivery) => saves.deliver(id, delivery),
			fetch: async (url, init) => {
				if (init.method === "POST") {
					posts.push(JSON.parse(String(init.body)));
					if (rejection)
						return Response.json(
							{ error: { code: "invalid_request", message: rejection } },
							{ status: 400 },
						);
					return Response.json({
						id: `tsk_img_kite_${posts.length}`,
						model,
						object: "generation.task",
						status: "queued",
					});
				}
				const id = String(url).split("/").at(-1);
				expect(url).toBe(`https://api.toapis.com/v1/images/generations/${id}`);
				return Response.json({
					id,
					model,
					object: "generation.task",
					status: "completed",
					progress: 100,
					expires_at: Math.floor(now / 1000) + 86400,
					billing: { status: "settled", credits: "6", cost_usd: "0.03" },
					result: {
						type: "image",
						data: Array.from({ length: count }, (_, i) => ({
							url: `https://cdn.example.net/kite-${i}.png`,
						})),
					},
				});
			},
		});
		const saves = createAutoSave(db, {
			readForSave: jobs.readForSave,
			readability: store.jobReadability,
			now: clock,
			transferImage: async (url) => {
				downloads.push(String(url));
				return Buffer.from(referencePng);
			},
		});
		await createGallery(db).recover();
		await jobs.resume();
		saves.start();
		return {
			jobs,
			saves,
			async close() {
				jobs.close();
				await saves.close();
				await db.close();
			},
		};
	}
	let runtime = await open();
	return {
		get db() {
			return db;
		},
		clock,
		loadFeeds,
		scope,
		posts,
		downloads,
		summaries: () => runtime.jobs.list(),
		queue: (options?: DerivedQueueOptions) =>
			createSubmissionQueue(
				db,
				providerStore(db).credential,
				runtime.jobs,
				loadFeeds,
				clock,
				undefined,
				undefined,
				options,
			),
		async restart() {
			await runtime.close();
			db = await openRuntimeInstallation(directory);
			runtime = await open();
		},
		async finish(id: string, images = 1) {
			count = images;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await runtime.saves.idle();
			return (await runtime.jobs.list()).find((job) => job.id === id);
		},
		async close() {
			await runtime.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}

test.each(["gemini-nano-banana-2.1-official", model])(
	"%s binds the system instruction before Queue and keeps provider echoes private",
	async (id) => {
		const marker = "nano-private-lighting";
		const echo = "nano-private-rejection";
		const instruction = `  Use ${marker}\nfrom https://example.net/lighting.  `;
		const wire = "metadata.systemInstruction";
		const h = await harness(id, `${echo}: ${instruction}`);
		const sentinel = sentinelPrompts(h.db);
		try {
			const previous = id === model ? december12() : undefined;
			const row =
				previous?.row ??
				toapisQueueRows().find(({ key }) => key.model === id && key.operation === "text-to-image");
			if (!row) throw new Error("Missing Official row.");
			const draft = createDerivedDraft(row, prompt);
			const queue = await h.queue({ ...previous?.options, prompts: sentinel.claims });
			const request = (value: string, token?: string, acceptUnknown = !!token) => {
				const parsed = parseDerivedRequest(
					{
						operationKey: row.key,
						draft: { ...draft, options: { ...draft.options, [wire]: value } },
						token,
						count: 1,
						retryLimit: 0,
						acceptUnknown,
					},
					token || previous ? "submit" : "review",
				);
				if (!parsed) throw new Error("Invalid Official request.");
				return parsed;
			};
			const owner = h.scope.owner;
			const review = await queue.review(owner, request(instruction));
			if (!("token" in review)) throw new Error("Missing Official Review.");
			expect(review.requiresConsent).toBe(true);
			expect(await queue.submit(owner, request(instruction, review.token, false))).toEqual({
				error: "invalid",
			});
			expect(await queue.submit(owner, request(`${instruction}!`, review.token))).toEqual({
				error: "invalid",
			});
			expect(h.posts).toEqual([]);
			const click = request(instruction, review.token);
			const claim = await queue.submit(owner, click);
			if (!("jobId" in claim)) throw new Error("Missing Official claim.");
			expect(await queue.submit(owner, click)).toEqual(claim);
			expect(h.posts).toEqual([
				{
					model: id,
					prompt,
					...(id === model ? { quality: "4K", background: "auto", size: "auto" } : { size: "1:1" }),
					metadata: {
						grounding: "none",
						systemInstruction: instruction,
						...(id !== model && { resolution: "4K" }),
					},
					n: 1,
					disable_nsfw: false,
				},
			]);
			const jobs = await h.summaries();
			expect(jobs).toMatchObject([{ state: "rejected" }]);
			for (const secret of [marker, echo]) expect(JSON.stringify(jobs)).not.toContain(secret);
			await sentinel.expectOnlyInPrompts([marker]);
			await sentinel.turnOffAndExpectNone([marker, echo]);
			const next = await queue.review(owner, request(instruction));
			if (!("token" in next)) throw new Error("Missing opt-out Review.");
			const optedOut = await queue.submit(owner, request(instruction, next.token));
			if (!("jobId" in optedOut)) throw new Error("Missing opt-out claim.");
			expect(optedOut.jobId).not.toBe(claim.jobId);
			expect(h.posts).toHaveLength(2);
			await sentinel.expectNone([marker, echo]);
			sentinel.expectQuiet([marker, echo]);
		} finally {
			await sentinel.close();
			await h.close();
		}
	},
);

test.each(["text-to-image", "reference-image-edit"] as const)(
	"Official %s: unused Reviews expire and prior claims still track and save after restart",
	async (operation) => {
		const h = await harness();
		try {
			const { row, options } = prior(operation);
			const edit = operation === "reference-image-edit";
			const draft = {
				...createDerivedDraft(row, prompt),
				options: {
					background: "transparent",
					size: edit ? "auto" : "4:3",
					quality: "4K",
					"metadata.grounding": "none",
				},
				...(edit && { references: [{ kind: "url", url: reference }] }),
			};
			const raw = { operationKey: row.key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
			// The old Review resolves through the fixture, not the current admission list.
			const click = (token?: string, acceptUnknown = !!token) => {
				const parsed = parseDerivedRequest({ ...raw, token, acceptUnknown }, "submit");
				if (!parsed) throw new Error("Invalid Official fixture request.");
				return parsed;
			};
			const before = await h.queue(options);
			const first = await before.review(h.scope.owner, click());
			const unused = await before.review(h.scope.owner, click());
			if (!("token" in first) || !("token" in unused)) throw new Error("Missing prior Reviews.");
			expect(first.wording.samePath).toContain("2026-12-11 (b30814b)");
			const claimed = await before.submit(h.scope.owner, click(first.token));
			if (!("jobId" in claimed)) throw new Error("Missing prior claim.");
			const contract = (await imageJobStore(h.db).get(claimed.jobId))?.contract;
			expect(JSON.parse(contract ?? "null")).toMatchObject({
				operationKey: row.key,
				rowDigest: priorContracts[operation],
				statusRoute: "GET /v1/images/generations/{task_id}",
			});
			await h.restart();
			const after = await h.queue();
			expect(derivedImageContract(row.key)).toBeUndefined();
			expect(await after.submit(h.scope.owner, click(first.token))).toEqual(claimed);
			expect(await h.finish(claimed.jobId)).toMatchObject({ state: "completed", library: "saved" });
			expect((await imageJobStore(h.db).get(claimed.jobId))?.contract).toBe(contract);
			expect(h.downloads).toHaveLength(1);
			expect(await after.submit(h.scope.owner, click(unused.token))).toEqual({ error: "stale" });
			expect(parseDerivedRequest(raw, "review")).toBeNull();
			expect(await after.review(h.scope.owner, click())).toEqual({ error: "invalid" });
			expect(await imageJobStore(h.db).list()).toHaveLength(1);
			expect(h.posts).toHaveLength(1);
			if (edit) return;

			// Replay the intervening re-pin with its own schemas, then remove that offer too.
			const repin = december12();
			const pinned = await h.queue(repin.options);
			const stale = await pinned.submit(h.scope.owner, click(unused.token));
			if (!("review" in stale)) throw new Error("Text Review not renewed.");
			const { review } = stale;
			expect(review.wording.samePath).toContain("2026-12-12 (bbcfc6f)");
			expect(review.quote).toEqual(unused.quote);
			expect(review.requiresConsent).toBe(true);
			expect(review.acceptUnknown).toBe(false);
			expect(review.wording.priceNotes?.join(" ")).toContain("actual token usage");
			expect(review.wording.gallery).toContain(
				"ToAPIs can still charge you and Gallery saves none",
			);
			expect(await pinned.submit(h.scope.owner, click(review.token, false))).toEqual({
				error: "invalid",
			});
			const noTransfer = " Siluet won’t download them or resubmit automatically.";
			expect(review.wording.gallery).toContain(noTransfer);
			for (const change of [
				{ gallery: review.wording.gallery.replace(noTransfer, "") },
				{ priceNotes: [] },
			]) {
				const changed = await h.queue({
					...repin.options,
					wording: (row, options) => ({ ...derivedWording(row, options), ...change }),
				});
				expect(await changed.submit(h.scope.owner, click(review.token))).toMatchObject({
					error: "stale",
				});
			}
			expect(await imageJobStore(h.db).list()).toHaveLength(1);
			expect(h.posts).toHaveLength(1);
			const unusedPinned = await pinned.review(h.scope.owner, click());
			if (!("token" in unusedPinned)) throw new Error("Missing December 12 Review.");
			const fresh = await pinned.submit(h.scope.owner, click(review.token));
			if (!("jobId" in fresh)) throw new Error("No fresh claim.");
			expect(h.posts[1]).toEqual({
				model,
				prompt,
				background: "transparent",
				size: "4:3",
				quality: "4K",
				metadata: { grounding: "none" },
				disable_nsfw: false,
				n: 1,
			});
			await h.restart();
			const current = await h.queue();
			expect(await current.submit(h.scope.owner, click(review.token))).toEqual(fresh);
			expect(await current.submit(h.scope.owner, click(unusedPinned.token))).toEqual({
				error: "stale",
			});
			expect(await imageJobStore(h.db).list()).toHaveLength(2);
			expect(await h.finish(fresh.jobId, 2)).toMatchObject({
				state: "completed",
				library: "unsupported",
				retryable: false,
				billing: { status: "settled", credits: "6", usd: "0.03" },
			});
			expect(h.downloads).toHaveLength(1);
			expect(h.posts).toHaveLength(2);
			expect(await createGallery(h.db).get(fresh.jobId)).toBeNull();
		} finally {
			await h.close();
		}
	},
);

test("Official local edits: the hold prevents a new upload and replays a claimed file job after restart", async () => {
	const h = await harness();
	const { row, options } = prior("reference-image-edit");
	const { scope, clock: now, loadFeeds } = h;
	let stages = await openTestStages(h.db, { now });
	const edited = Promise.withResolvers<void>();
	const calls: string[] = [];
	const dispatch = fileDispatcher(h.db, "before", () => {}, {
		now,
		pin: async () => async () => {
			throw new Error("Unexpected transport.");
		},
		upload: async () => {
			calls.push("upload");
			return { kind: "ready", url: "https://cdn.example.net/kite.png" };
		},
		edit: async () => {
			calls.push("edit");
			edited.resolve();
			return { kind: "accepted", taskId: "tsk_img_kite_local" };
		},
	});
	const before = await createFileQueue(
		h.db,
		"before",
		stages,
		providerStore(h.db).credential,
		dispatch,
		{ now, loadFeeds, ...options },
	);
	const current = async () =>
		createFileQueue(
			h.db,
			"after",
			stages,
			providerStore(h.db).credential,
			async () => {
				calls.push("unexpected");
				throw new Error("Unexpected dispatch.");
			},
			{ now, loadFeeds },
		);
	let after = await current();
	try {
		const bytes = new Uint8Array(referencePng);
		const stage = await stages.put(scope, {
			bytes,
			digest: createHash("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime: "image/png",
			transform: "none",
			revision: 0,
			rotated: false,
			width: 1,
			height: 1,
		});
		const request = (file: StageDescriptor = stage, token?: string) => {
			const raw = orderedBody(createDerivedDraft(row, prompt), [file], {
				operationKey: row.key,
				acceptUnknown: !!token,
				token,
			});
			const parsed = parseFileRequest(raw, token ? "submit" : "review");
			if (!parsed || "error" in parsed || !("derived" in parsed))
				throw new Error("Invalid file fixture.");
			return parsed;
		};
		const first = await before.review(scope, request());
		if (!("token" in first)) throw new Error(`Missing file Review: ${JSON.stringify(first)}`);
		const click = request(first.files[0].stage, first.token);
		expect(await after.review(scope, request())).toEqual({ error: "invalid" });
		expect(await after.submit(scope, click)).toEqual({ error: "stale" });
		expect(await imageJobStore(h.db).list()).toHaveLength(0);
		expect(calls).toEqual([]);
		const claimed = await before.submit(scope, click);
		if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
		await edited.promise;
		await before.close();
		await after.close();
		await stages.close();
		await h.restart();
		stages = await openTestStages(h.db, { now });
		after = await current();
		expect(await after.submit(scope, click)).toEqual(claimed);
		expect(await h.finish(claimed.jobId)).toMatchObject({ state: "completed", library: "saved" });
		expect(calls).toEqual(["upload", "edit"]);
		expect(h.downloads).toHaveLength(1);
	} finally {
		await before.close();
		await after.close();
		await stages.close();
		await h.close();
	}
});
