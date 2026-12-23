import { describe, expect, test } from "bun:test";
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
import {
	fileDisclosure,
	filePlaceholder,
	type StageDescriptor,
} from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { d4Acknowledgement } from "../../../shared/media-catalog/filtering";
import { geminiOutput } from "../../../shared/media-catalog/gemini-output";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { imageQueueRowFor } from "../../../shared/media-catalog/image-queue-row";
import type { ImageQueueRow, QueueKey } from "../../../shared/media-catalog/queue-row";
import type { Schema } from "../../../shared/media-catalog/schema";
import { gemini31FlashOfficialPage } from "../../../shared/media-catalog/toapis/gemini-3.1-flash-official";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { readFileSlots } from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { addSession, claimOwner, revokeSession } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { imageContract } from "../../providers/poyo/image-contracts";
import { wanSizes } from "../../providers/poyo/wan-image-sets.fixture";
import { readLog } from "../diagnostics/log";
import { createDiagnostics, type Diagnostics } from "../diagnostics/recorder";
import { createAutoSave } from "../gallery/auto-save";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { imagePrefill } from "../prompts/image-prefill";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { derivedRows } from "../queue/derived";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { bodyOf, clickFor, orderedBody, parsedRequest } from "./request.fixture";
import { openTestStages } from "./stages.fixture";
import { uploadFile } from "./transfer";

test("one claim returns while upload is pending, keeps the reviewed key and replays after restart", async () => {
	const root = await createOwnerDirectory();
	let db = await openRuntimeInstallation(root);
	let stages = await openTestStages(db);
	const clock = Date.now();
	const scope = { owner: "creator", session: "session-digest", draft: crypto.randomUUID() };
	const received: string[] = [];
	try {
		const credentials = providerStore(db);
		await claimOwner(db, scope.owner, scope.session, clock);
		await credentials.save("poyo", "reviewed-credential", clock, true, 0);
		const bytes = new Uint8Array([4, 2]);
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
		const draft = { ...createSeedreamDraft("poyo", "edit"), prompt: "Draw a peaceful meadow" };
		const request = parsedRequest(orderedBody(draft, [stage]));
		const release = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const beforeUpload = Promise.withResolvers<void>();
		const continueUpload = Promise.withResolvers<void>();
		const edited = Promise.withResolvers<void>();
		const posts: string[] = [];
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			pin: async () => async () => {
				throw new Error("unexpected transport");
			},
			balance: async (key) => {
				beforeUpload.resolve();
				await continueUpload.promise;
				received.push(key);
				return "12";
			},
			async upload(_provider, key, _stage, body) {
				received.push(key);
				posts.push("upload");
				expect(body).toEqual(bytes);
				started.resolve();
				await release.promise;
				return { kind: "ready", url: "https://storage.example.org/ref" };
			},
			async edit(_provider, key, wire) {
				received.push(key);
				posts.push("edit");
				expect(JSON.stringify(wire.body)).toContain("https://storage.example.org/ref");
				edited.resolve();
				return { kind: "accepted", taskId: "fixture-id" };
			},
		});
		const api = await createFileQueue(db, "runtime", stages, credentials.credential, dispatch, {
			loadFeeds: async () => ({}),
		});
		const review = await api.review(scope, request);
		const other = await api.review(scope, request);
		if (!("token" in review) || !("token" in other)) throw new Error("Missing file Review");
		const click = clickFor(request, review);
		expect(await api.submit(scope, { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const [file] = review.files;
		const resized = clickFor(request, {
			...review,
			files: [{ ...file, stage: { ...file.stage, size: 3 } }],
		});
		expect(await api.submit(scope, resized)).toEqual({ error: "invalid" });
		expect(await api.submit({ ...scope, session: "other" }, click)).toEqual({ error: "invalid" });
		// An exhausted generation window does not block the upload. It clears before the edit.
		await db.use((tx) =>
			tx.run(
				sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20) INSERT INTO provider_start SELECT 'poyo','submit',${clock} FROM n`,
			),
		);
		const [one, two] = await Promise.all([api.submit(scope, click), api.submit(scope, click)]);
		expect(one).toEqual(two);
		if (!("jobId" in one)) throw new Error("No durable job");
		try {
			await beforeUpload.promise;
			await credentials.save("poyo", "replacement", clock + 1, true, 1);
			continueUpload.resolve();
			await started.promise;
			expect(posts).toEqual(["upload"]);
			expect(
				await db.use((tx) => tx.get(sql`SELECT count(*) AS n FROM poyo_upload_start`)),
			).toEqual({ n: 1 });
			await db.use((tx) => tx.run(sql`DELETE FROM provider_start WHERE kind='submit'`));
			// The first claim detached the stage: the other Review must prepare slot 1 again.
			expect(await api.submit(scope, clickFor(request, other))).toEqual({
				error: "stale",
				positions: [1],
			});
			await credentials.remove("poyo");
			// A removed key is not a stale copy: preparing the file again would not help.
			expect(await api.review(scope, request)).toEqual({ error: "unavailable" });
			expect(await api.submit(scope, clickFor(request, other))).toEqual({
				error: "unavailable",
			});
		} finally {
			continueUpload.resolve();
			release.resolve();
		}
		// Shutdown stops at the next send boundary, so let this edit go first.
		await edited.promise;
		await api.close();
		// Shutting down is never a definite refusal: the browser keeps a claimed
		// request for its exact Retry after the restart.
		expect(await api.submit(scope, click)).toEqual({ error: "closing" });
		expect(posts).toEqual(["upload", "edit"]);
		expect(received).toEqual(["reviewed-credential", "reviewed-credential", "reviewed-credential"]);
		expect(await imageJobStore(db).get(one.jobId)).toMatchObject({
			state: "waiting",
			file_phase: "edit-recorded",
			wallet_open: 1,
			task_id: "fixture-id",
		});
		await stages.close();
		await db.close();
		db = await openRuntimeInstallation(root);
		stages = await openTestStages(db);
		const reopened = await createFileQueue(
			db,
			"next",
			stages,
			async () => {
				throw new Error("Replay touched the removed credential");
			},
			async () => {
				throw new Error("Unexpected replay dispatch");
			},
		);
		expect(await reopened.submit(scope, click)).toEqual(one);
		const next = { ...scope, session: "subsequent-owner-session" };
		await addSession(db, next.session, Date.now());
		expect(await reopened.submit(next, click)).toEqual(one);
		expect(
			await reopened.submit(
				next,
				parsedRequest({ ...bodyOf(click), draft: { ...bodyOf(click).draft, prompt: "changed" } }),
			),
		).toEqual({ error: "invalid" });
		expect(await reopened.submit({ ...next, owner: "another" }, click)).not.toEqual(one);
		await revokeSession(db, scope.session);
		expect(await reopened.submit(scope, click)).toEqual({ error: "invalid" });
		await db.use((tx) => tx.run(sql`UPDATE owner_security SET recovery_required=1`));
		expect(await reopened.submit(next, click)).not.toEqual(one);
		await reopened.close();
	} finally {
		await stages.close();
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("revocation, changed terms and replacement prevent first use without dispatch", async () => {
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	let now = Date.now();
	const stages = await openTestStages(db, { now: () => now });
	const credentials = providerStore(db);
	const scope = { owner: "creator", session: "fixture-session", draft: crypto.randomUUID() };
	const bytes = new Uint8Array([77, 88]);
	const media = {
		bytes,
		digest: createHash("sha256").update(bytes).digest("hex"),
		size: 2,
		mime: "image/jpeg" as const,
		transform: "none" as const,
		revision: 0,
		rotated: false,
		width: 1,
		height: 1,
	};
	let posts = 0;
	const loaded = Promise.withResolvers<void>(),
		release = Promise.withResolvers<void>();
	let pause = false;
	let feeds: PricingFeeds = {};
	try {
		await claimOwner(db, scope.owner, scope.session, now);
		await credentials.save("toapis", "first-credential", now, true, 0, false, [
			"doubao-seedream-5-5",
		]);
		const stage = await stages.put(scope, media);
		const draft = { ...createSeedreamDraft("toapis", "edit"), prompt: "Color the tree" };
		const body = orderedBody(draft, [stage], { acceptUnknown: true });
		for (const changed of [
			{
				operationKey: {
					provider: "poyo",
					model: "z-image",
					route: "POST /api/generate/submit",
					operation: "reference-image-edit",
				},
				draft: { ...body.draft, provider: "poyo", options: {} },
			},
			{ retryLimit: 1 },
			{ count: 2 },
			{ draft: { ...body.draft, references: [{ kind: "url", url: filePlaceholder }] } },
		]) {
			expect(parseFileRequest({ ...body, ...changed })).toBeNull();
		}
		expect(
			parseFileRequest({
				...body,
				draft: { ...body.draft, references: [...body.draft.references, ...body.draft.references] },
			}),
		).toEqual({ error: "duplicate", positions: [1, 2] });
		const live = parsedRequest(body);
		const queue = await createFileQueue(
			db,
			"runtime",
			stages,
			credentials.credential,
			async (_id, _key, _live, held) => {
				posts++;
				await held.release();
			},
			{
				loadFeeds: async () => {
					if (pause) {
						loaded.resolve();
						await release.promise;
					}
					return feeds;
				},
				now: () => now,
			},
		);
		const review = async () => {
			const reviewed = await queue.review(scope, live);
			if (!("token" in reviewed)) throw new Error("Missing reviewed terms");
			return { ...clickFor(live, reviewed), deadline: reviewed.files[0].stage.deadline };
		};
		const priceReview = await review();
		const rates = await loadBundledPricing("toapis");
		if (rates?.provider !== "toapis") throw new Error("Missing bundled rates");
		feeds = { toapis: rates };
		expect(await queue.submit(scope, priceReview)).toEqual({ error: "stale" });
		const paced = await review();
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=${now + 5000} WHERE provider='toapis'`),
		);
		expect(await queue.submit(scope, paced)).toMatchObject({
			error: "cooldown",
			until: now + 5000,
		});
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(await stages.preview(scope, stage.handle)).toBeTruthy();
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=0 WHERE provider='toapis'`),
		);
		const changed = await review();
		await credentials.save("toapis", "second-credential", now + 1, true, 1, false, [
			"doubao-seedream-5-5",
		]);
		expect(await queue.submit(scope, changed)).toEqual({ error: "stale" });
		const first = await review();
		now += 100;
		const second = await review();
		now = first.deadline;
		expect(await queue.submit(scope, first)).toEqual({ error: "stale", positions: [1] });
		pause = true;
		const waiting = queue.submit(scope, second);
		await loaded.promise;
		await stages.revoke(scope.session);
		await revokeSession(db, scope.session);
		release.resolve();
		expect(await waiting).toEqual({ error: "stale", positions: [1] });
		await stages.revoke(scope.session);
		expect(await stages.preview(scope, stage.handle)).toBeNull();
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(posts).toBe(0);
		await queue.close();
	} finally {
		release.resolve();
		await stages.close();
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});

describe("derived file edits", () => {
	const keyOf = (model: string): QueueKey => ({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	});
	const wan = queueRowFor(keyOf("wan-2.7-image")) as ImageQueueRow;
	const prompt = "Fold the crane and the boat into one scene";
	const remote = "https://media.example.com/boat.png";
	type Slot = StageDescriptor | string;
	const body = (row: ImageQueueRow, slots: Slot[], extra: Record<string, unknown> = {}) => ({
		draft: {
			...createDerivedDraft(row),
			prompt,
			references: slots.map((slot) =>
				typeof slot === "string" ? { kind: "url", url: slot } : { kind: "file", stage: slot },
			),
		},
		operationKey: row.key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});
	const parse = (value: unknown) => {
		const live = parseFileRequest(value);
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived request.");
		return live;
	};
	type Reviewed = { files: { position: number; stage: StageDescriptor }[]; token: string };
	const click = (row: ImageQueueRow, slots: Slot[], review: Reviewed) => {
		const staged = new Map(review.files.map(({ position, stage }) => [position, stage]));
		return parse(
			body(
				row,
				slots.map((slot, index) =>
					typeof slot === "string" ? slot : (staged.get(index + 1) ?? slot),
				),
				{ token: review.token, acceptUnknown: true },
			),
		);
	};

	type Dispatch = ReturnType<typeof fileDispatcher>;
	type Upload = NonNullable<NonNullable<Parameters<typeof fileDispatcher>[3]>["upload"]>;
	async function harness(
		options: Parameters<typeof createFileQueue>[5] = {},
		seedream = false,
		transfer: {
			upload?: Upload;
			wrap?: (dispatch: Dispatch) => Dispatch;
			record?: Diagnostics["record"];
		} = {},
	) {
		const root = await createOwnerDirectory();
		const db = await openRuntimeInstallation(root);
		const stages = await openTestStages(db);
		const clock = options.now?.() ?? Date.now();
		const scope = { owner: "creator", session: "session-digest", draft: crypto.randomUUID() };
		await claimOwner(db, scope.owner, scope.session, clock);
		const credentials = providerStore(db);
		await credentials.save("poyo", "balance-key", clock, seedream, 0);
		await credentials.save("toapis", "model-key", clock, false, 0, false, []);
		// Each slot's copy has its own draft; one draft holds one stage.
		const staged = async (
			seed: number,
			draft = scope.draft,
			{ width = 1, height = 1, size = 3 } = {},
		) => {
			const bytes = new Uint8Array(size);
			bytes.set([seed, 2, 7]);
			return stages.put(
				{ ...scope, draft },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: bytes.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					width,
					height,
				},
			);
		};
		const uploads: number[] = [];
		const posts: { body: { model: string; input: Record<string, unknown> } }[] = [];
		const edited = Promise.withResolvers<void>();
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			record: transfer.record,
			pin: async () => async () => {
				throw new Error("unexpected transport");
			},
			balance: async () => "12",
			async upload(...args) {
				uploads.push(uploads.length + 1);
				if (transfer.upload) return transfer.upload(...args);
				return { kind: "ready", url: `https://files.poyo.ai/upload-${uploads.length}.png` };
			},
			async edit(_provider, _key, wire) {
				posts.push(wire as (typeof posts)[number]);
				edited.resolve();
				return { kind: "accepted", taskId: "derived-task" };
			},
		});
		const queue = (more: Parameters<typeof createFileQueue>[5] = {}) =>
			createFileQueue(
				db,
				"runtime",
				stages,
				credentials.credential,
				transfer.wrap?.(dispatch) ?? dispatch,
				{
					loadFeeds: async () => ({}),
					...options,
					...more,
				},
			);
		const api = await queue();
		/** The job once its dispatch has stopped or sent, with its file slots. */
		const settled = async (id: string) => {
			const store = imageJobStore(db);
			for (let wait = 0; wait < 400; wait++) {
				const job = await store.get(id);
				if (
					job &&
					job.file_phase !== "claimed" &&
					job.file_phase !== "uploading" &&
					job.file_phase !== "uploaded" &&
					job.file_phase !== "editing"
				)
					return { job, slots: await db.use((tx) => readFileSlots(tx, [job])) };
				await Bun.sleep(5);
			}
			throw new Error("The dispatch did not settle.");
		};
		return {
			db,
			api,
			queue,
			scope,
			stages,
			staged,
			uploads,
			posts,
			edited: edited.promise,
			settled,
			listModels: (generation: number, models: string[]) =>
				db.use((tx) =>
					recordSnapshot(tx, {
						origin: "https://api.toapis.com",
						scope: "image",
						revision: 1,
						generation,
						checkedAt: Date.now(),
						result: { outcome: "succeeded", models },
					}),
				),
			credentials,
			async close() {
				await api.close();
				await db.close();
				await rm(root, { recursive: true, force: true });
			},
		};
	}
	const withRow = (model: string, change: (row: ImageQueueRow) => ImageQueueRow | undefined) => ({
		row: (key: QueueKey) =>
			key.model === model && key.operation === "reference-image-edit"
				? change(queueRowFor(key) as ImageQueueRow)
				: queueRowFor(key),
		schemas: derivedRows.schemas,
	});

	const toapis = (model: string) => {
		const row = queueRowFor({
			provider: "toapis",
			model,
			operation: "reference-image-edit",
			route: "POST /v1/images/generations",
		});
		if (!row) throw new Error(`Missing ToAPIs edit row for ${model}.`);
		return row;
	};

	test.each(["doubao-seedream-5-0", "doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-global"])(
		"%s stores the selected nested format and Gallery verifies the delivered image",
		async (model) => {
			const feed = await loadBundledPricing("toapis");
			if (feed?.provider !== "toapis") throw new Error("Missing bundled ToAPIs prices");
			const now = Date.parse(feed.observedAt) + 60_000;
			const h = await harness({ now: () => now, loadFeeds: async () => ({ toapis: feed }) });
			const delivery = { url: "https://media.example.com/result.png", fallback: null };
			const saves = createAutoSave(h.db, {
				readForSave: async () => ({ kind: "delivered", delivery }),
				readability: async () => () => true,
				transferImage: async () => referencePng,
			});
			try {
				await h.db.use((tx) =>
					recordSnapshot(tx, {
						origin: "https://api.toapis.com",
						scope: "image",
						revision: 1,
						generation: 2,
						checkedAt: now,
						result: { outcome: "succeeded", models: [model] },
					}),
				);
				const row = toapis(model);
				const stage = await h.staged(1, h.scope.draft, { width: 512, height: 512 });
				const request = body(row, [stage]);
				const draft = {
					...request.draft,
					options: { ...request.draft.options, "metadata.output_format": "jpeg" },
				};
				const review = await h.api.review(h.scope, parse({ ...request, draft }));
				if (!("token" in review)) throw new Error("Expected a file Review");
				if (model === "doubao-seedream-5-0-pro") expect(review.quote.status).toBe("known");
				if (model.endsWith("-global")) expect(review.quote.status).toBe("unknown");
				expect(review.requiresConsent).toBe(true);
				expect(review.editDisclosure.join(" ")).toMatch(
					/Upload (price and )?settlement time (?:is|are) unknown/,
				);
				expect(review.editDisclosure.join(" ")).not.toMatch(/retention|anyone with/i);
				const submit = {
					...request,
					draft: { ...draft, references: [{ kind: "file", stage: review.files[0].stage }] },
					token: review.token,
				};
				expect(await h.api.submit(h.scope, parse(submit))).toEqual({ error: "invalid" });
				expect(h.uploads).toEqual([]);
				const claim = await h.api.submit(h.scope, parse({ ...submit, acceptUnknown: true }));
				if (!("jobId" in claim)) throw new Error(`Expected a claim, got ${JSON.stringify(claim)}`);
				const { job } = await h.settled(claim.jobId);
				expect(h.posts).toMatchObject([{ body: { metadata: { output_format: "jpeg" } } }]);
				expect(JSON.parse(job.contract ?? "").formats).toEqual({
					sent: "jpeg",
					expected: "image/jpeg",
				});

				// Gallery verifies and saves the delivered bytes even when their type differs.
				await h.db.use((tx) =>
					tx.run(sql`UPDATE image_job SET state='completed', save_due=0 WHERE id=${claim.jobId}`),
				);
				saves.deliver(claim.jobId, delivery);
				saves.start();
				await saves.idle();
				expect(
					await h.db.use((tx) =>
						tx.get(sql`SELECT mime FROM gallery_image WHERE job_id=${claim.jobId}`),
					),
				).toEqual({ mime: "image/png" });
			} finally {
				await saves.close();
				await h.close();
			}
		},
	);

	async function expectPrivateUpload(
		diagnostics: Diagnostics,
		jobId: string,
		model: string,
		job: unknown,
		...markers: string[]
	) {
		await diagnostics.flush();
		const log = (report?: string) =>
			readLog(diagnostics, new URLSearchParams({ job: jobId, ...(report && { report }) }));
		const page = await log();
		const upload = page.events.find((e) => e.type === "upload.succeeded");
		if (!upload) throw new Error("Missing upload event");
		const { report } = await log(page.reportIds[upload.id]);
		if (!report || typeof report === "string") throw new Error("Missing upload support report");
		expect(report.text).toContain(model);
		for (const secret of [prompt, remote, ...markers])
			expect(JSON.stringify({ job, page, report })).not.toContain(secret);
	}

	test.each([false, true])(
		"Muse Image 2 checks position 20 and the order of its links (colliding receipt: %s)",
		async (collision) => {
			const model = "muse-image-2";
			const row = toapis(model);
			const hosted = collision
				? "https://media.example.com/boat-1.png"
				: "https://storage.example.org/receipt.png";
			let diagnostics: Diagnostics | undefined;
			const h = await harness({}, false, {
				upload: async () => ({ kind: "ready", url: hosted }),
				record: (event) => diagnostics?.record(event),
			});
			diagnostics = await createDiagnostics(h.db.directory, { interval: null });
			try {
				await h.listModels(2, [model]);
				const links = Array.from(
					{ length: 19 },
					(_, i) => `https://media.example.com/boat-${i + 1}.png`,
				);
				const stage = await h.staged(20);
				const refs = [...links, stage];
				expect(parseFileRequest(body(row, [...refs, remote]))).toBeNull();
				const review = await h.api.review(h.scope, parse(body(row, refs)));
				if (!("token" in review)) throw Error(JSON.stringify(review));
				expect(review.files.map((file) => file.position)).toEqual([20]);
				const submit = click(row, refs, review);
				expect(
					await h.api.submit(h.scope, click(row, [...links.toReversed(), stage], review)),
				).toEqual({ error: "invalid" });
				expect(h.uploads).toEqual([]);
				const claim = await h.api.submit(h.scope, submit);
				if (!("jobId" in claim)) throw Error(JSON.stringify(claim));
				const { job, slots } = await h.settled(claim.jobId);
				expect(job.file_references).toBe(20);
				expect(slots.map((slot) => slot.position)).toEqual([20]);
				if (collision) {
					expect(job).toMatchObject({ file_stop: "unusable", file_stop_slot: 20, task_id: null });
					expect(h.uploads).toEqual([1]);
					expect(h.posts).toEqual([]);
					return;
				}
				expect<unknown[]>(h.posts.map((post) => post.body)).toEqual([
					{
						model,
						prompt,
						resolution: "2K",
						size: "1:1",
						n: 1,
						disable_nsfw: false,
						image_urls: [...links, hosted],
					},
				]);
				await expectPrivateUpload(diagnostics, claim.jobId, model, job, links[18], hosted);
			} finally {
				await diagnostics.close();
				await h.close();
			}
		},
	);

	for (const model of geminiOutputModels)
		test.each(geminiRecordings(model))(
			`${model} binds output, sampling, thinking and safety settings %j before uploading mixed references`,
			async ({ selection, output, thinking, priorDefault }) => {
				// Check refusal, replay and redaction once per edit key.
				const checkBinding = output.compressionQuality === 83;
				let diagnostics: Diagnostics | undefined;
				const h = await harness({}, false, { record: (event) => diagnostics?.record(event) });
				if (checkBinding) diagnostics = await createDiagnostics(h.db.directory, { interval: null });
				try {
					const row = toapis(model);
					await h.listModels(2, [model]);
					const stage = await h.staged(1, h.scope.draft, { width: 512, height: 512 });
					const expected = samplingRequest(model, selection, output, thinking);
					const threshold = "metadata.safetySettings.HARM_CATEGORY_HARASSMENT.threshold";
					const method = "metadata.safetySettings.HARM_CATEGORY_HARASSMENT.method";
					const safety: Record<string, string> = checkBinding
						? { [threshold]: "BLOCK_ONLY_HIGH", [method]: "PROBABILITY" }
						: {};
					const selected = { ...expected.options, ...safety };
					const request = (
						review?: Reviewed,
						options: Record<string, number | string> = selected,
					) => {
						const raw = body(
							row,
							[remote, review?.files[0].stage ?? stage],
							review && { token: review.token, acceptUnknown: true },
						);
						Object.assign(raw.draft.options, options);
						return parse(raw);
					};
					const review = await h.api.review(h.scope, request());
					if (!("token" in review)) throw new Error("Expected Gemini Review");
					expect(review.requiresConsent).toBe(true);
					let submit = request(review);
					if (thinking === "HIGH" || thinking === 0 || priorDefault) {
						expect(review).toMatchObject({ wording: { thinking: expect.any(String) } });
						const changedChoice = samplingRequest(
							model,
							selection,
							output,
							thinking === "HIGH" ? 0 : "HIGH",
						);
						expect(
							await h.api.submit(h.scope, request(review, { ...changedChoice.options, ...safety })),
						).toEqual({
							error: "invalid",
						});
						const fields =
							model === samplingRepresentative && priorDefault
								? (["thinkingConfig", "safetySettings"] as const)
								: (["thinkingConfig"] as const);
						for (const field of fields) {
							let withdrawn = false;
							const changed = await h.queue({
								loadFeeds: async () => {
									withdrawn = true;
									return {};
								},
								rows: withdrawGeminiRule(
									derivedRows,
									() => withdrawn && thinking === undefined,
									field,
								),
								wording: (...args) => {
									const wording = derivedWording(...args);
									return withdrawn && thinking !== undefined
										? { ...wording, thinking: undefined }
										: wording;
								},
							});
							try {
								expect(await changed.submit(h.scope, submit)).toEqual({ error: "stale" });
								expect(withdrawn).toBeTrue();
								expect(await imageJobStore(h.db).list()).toEqual([]);
								expect(h.uploads).toEqual([]);
								expect(h.posts).toEqual([]);
							} finally {
								await changed.close();
							}
						}
					}
					if (checkBinding) {
						for (const change of [
							expected.options,
							{ ...selected, [threshold]: "BLOCK_NONE" },
							{ ...selected, [method]: "SEVERITY" },
						])
							expect(await h.api.submit(h.scope, request(review, change))).toEqual({
								error: "invalid",
							});
						expect(await h.api.submit(h.scope, { ...submit, acceptUnknown: false })).toEqual({
							error: "invalid",
						});
						const omitted = samplingRequest(model, selection, output).options;
						for (const malformed of [
							{ ...expected.options, [geminiOutput.mime]: "image/webp" },
							{ ...expected.options, [geminiOutput.mime]: "image/jpg" },
							{ ...expected.options, [geminiOutput.quality]: "83" },
							{ ...expected.options, [geminiOutput.quality]: 12.5 },
							{ ...expected.options, [geminiOutput.quality]: 101 },
							{ ...expected.options, "metadata.imageOutputOptions.extra": 1 },
							...invalidThinking(model).map((change) => ({ ...omitted, ...change })),
						]) {
							expect(await h.api.review(h.scope, request(undefined, malformed))).toEqual({
								error: "invalid",
							});
							expect(await h.api.submit(h.scope, request(review, malformed))).toEqual({
								error: "invalid",
							});
						}
						expect(
							await h.api.submit(
								h.scope,
								request(review, { ...selected, [geminiOutput.quality]: 0 }),
							),
						).toEqual({ error: "invalid" });
						if ("temperature" in selection)
							for (const value of [0.4532, "0.5", 3])
								expect(
									await h.api.submit(
										h.scope,
										request(review, { ...selected, "metadata.temperature": value }),
									),
								).toEqual({ error: "invalid" });
						// The draft and schema still fit, but the guide no longer matches the pin.
						const schemas = derivedRows.schemas(row.key);
						if (!schemas || !("metadata" in schemas)) throw new Error("Missing Gemini schemas");
						const repin = ({ catalog }: typeof schemas.metadata) => ({
							catalog: { ...catalog, sha256: "0".repeat(64) },
							rest: null,
						});
						let repinned = false;
						const withdrawn = await h.queue({
							loadFeeds: async () => {
								repinned = true;
								return {};
							},
							rows: {
								row: queueRowFor,
								schemas: () =>
									repinned
										? { top: repin(schemas.top), metadata: repin(schemas.metadata) }
										: schemas,
							},
						});
						try {
							expect(await withdrawn.submit(h.scope, submit)).toEqual({ error: "stale" });
							expect(repinned).toBeTrue();
						} finally {
							await withdrawn.close();
						}
						await h.listModels(
							3,
							geminiOutputModels.filter((id) => id !== model),
						);
						expect(await h.api.submit(h.scope, submit)).toMatchObject({ error: "stale" });
						expect(h.uploads).toEqual([]);
						expect(h.posts).toEqual([]);
						await h.listModels(4, [model]);
						const fresh = await h.api.review(h.scope, request());
						if (!("token" in fresh)) throw new Error("Missing renewed Review");
						submit = request(fresh);
					}
					const claim = await h.api.submit(h.scope, submit);
					if (!("jobId" in claim)) throw new Error("Missing Gemini claim");
					const { job } = await h.settled(claim.jobId);
					if (checkBinding) expect(await h.api.submit(h.scope, submit)).toEqual(claim);
					expect(JSON.parse(job.contract ?? "{}").formats).toEqual({
						sent: output.mimeType,
						expected: output.mimeType,
					});
					expect(h.uploads).toEqual([1]);
					const sent = {
						model,
						prompt,
						size: "1:1",
						n: 1,
						disable_nsfw: false,
						image_urls: [remote, "https://files.poyo.ai/upload-1.png"],
						metadata: {
							...expected.wire.metadata,
							...(checkBinding && {
								safetySettings: [
									{
										category: "HARM_CATEGORY_HARASSMENT",
										threshold: "BLOCK_ONLY_HIGH",
										method: "PROBABILITY",
									},
								],
							}),
						},
					};
					expect<unknown[]>(h.posts.map((post) => post.body)).toEqual([sent]);
					if (priorDefault) expect(JSON.stringify(h.posts[0].body)).toBe(JSON.stringify(sent));
					if (diagnostics)
						await expectPrivateUpload(diagnostics, claim.jobId, model, job, "0.12345", "0.67891");
				} finally {
					await diagnostics?.close();
					await h.close();
				}
			},
		);
	test.each([
		["thinking", "f30db99457a79dde6bb21c4f3b1200a8f2941e7cc0abcdeedfd3de2c3d405bce"],
		["safety", "5ba550c0545c97b6fdbcf102120cae478168f2e1d0fe7860906ea670989fbf5d"],
	])(
		"Flash replays an edit claimed before %s controls and rejects unused approval",
		async (upgrade, digest) => {
			const current = toapisQueueRows([gemini31FlashOfficialPage])[1];
			const previousRow = upgrade === "thinking" ? beforeThinking(current) : current;
			const row = {
				...previousRow,
				fields: previousRow.fields.filter(
					({ wire }) => !wire.startsWith("metadata.safetySettings."),
				),
			};
			const schemas = toapisSchemas(row, gemini31FlashOfficialPage);
			const contract = createHash("sha256").update(canonicalJson({ row, schemas })).digest("hex");
			expect(contract).toBe(digest);
			const h = await harness();
			const previous = await h.queue({
				// Bind the old contract while validating the unchanged omission with current safety evidence.
				rows: {
					row: () => imageQueueRowFor([previousRow], row.key),
					schemas: () => toapisSchemas(previousRow, gemini31FlashOfficialPage),
				},
				contracts: () => contract,
			});
			try {
				const model = samplingRepresentative;
				await h.listModels(2, [model]);
				const slots = [remote, await h.staged(1, h.scope.draft, { width: 512, height: 512 })];
				const current = toapis(model);
				const review = await previous.review(h.scope, parse(body(current, slots)));
				if (!("token" in review)) throw new Error("Missing prior Flash Review");
				const submit = click(current, slots, review);
				expect(await h.api.submit(h.scope, submit)).toEqual({ error: "stale" });
				expect(await imageJobStore(h.db).list()).toEqual([]);
				expect(h.uploads).toEqual([]);
				expect(h.posts).toEqual([]);
				const claim = await previous.submit(h.scope, submit);
				if (!("jobId" in claim)) throw new Error("Missing prior Flash claim");
				await h.settled(claim.jobId);
				expect(await h.api.submit(h.scope, submit)).toEqual(claim);
				expect(h.uploads).toEqual([1]);
				expect(h.posts).toHaveLength(1);
				expect(h.posts[0].body).not.toHaveProperty("metadata.thinkingConfig");
				expect(h.posts[0].body).not.toHaveProperty("metadata.safetySettings");
			} finally {
				await previous.close();
				await h.close();
			}
		},
	);

	const seedreamCases = [
		["doubao-seedream-5-0", "reference-image-edit", "3K"],
		["doubao-seedream-5-0", "sequential-image-set", "3K"],

		["doubao-seedream-5-0-pro", "reference-image-edit", "2K"],
		["doubao-seedream-5-0-pro-global", "reference-image-edit", "2K"],
	] as const;
	for (const standard of [false, true])
		test.each(seedreamCases)(
			`%s %s binds prompt optimization (${standard ? "Standard" : "Model default"}) and search where offered before upload`,
			async (model, operation, resolution) => {
				let diagnostics: Diagnostics;
				const h = await harness({}, false, { record: (event) => diagnostics.record(event) });
				diagnostics = await createDiagnostics(h.db.directory, { interval: null });
				try {
					const row = queueRowFor({
						provider: "toapis",
						model,
						operation,
						route: "POST /v1/images/generations",
					});
					if (!row) throw new Error("Missing Seedream row");
					const set = operation === "sequential-image-set";
					const offersSearch = model === "doubao-seedream-5-0";
					const search = offersSearch && standard;
					await h.listModels(2, [model]);
					const stage = await h.staged(1, h.scope.draft, { width: 512, height: 512 });
					const raw = (value: unknown, review?: Reviewed, webSearch = search) => {
						const request = body(
							row,
							[remote, review?.files[0].stage ?? stage],
							review && { token: review.token, acceptUnknown: true },
						);
						Object.assign(request.draft.options, {
							...(value !== undefined && { "metadata.optimize_prompt_options": value }),
							...(webSearch && { "metadata.tools": "web_search" }),
						});
						return request;
					};
					const mode = standard ? "standard" : undefined;
					const review = await h.api.review(h.scope, parse(raw(mode)));
					if (!("token" in review))
						throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
					if (offersSearch) {
						const reason = search ? "unsupported-input" : set ? "count-unpriced" : "missing-feed";
						expect(review.quote).toEqual({ status: "unknown", reason, maxAttempts: 1 });
						expect(review.acceptUnknown).toBe(false);
						if (search) expect("wording" in review && review.wording.samePath).toMatch(/uploaded/i);
					}
					expect(review.requiresConsent).toBe(true);
					const submit = parse(raw(mode, review));
					expect(await h.api.submit(h.scope, { ...submit, acceptUnknown: false })).toEqual({
						error: "invalid",
					});
					expect(
						await h.api.submit(h.scope, parse(raw(standard ? undefined : "standard", review))),
					).toEqual({ error: "invalid" });
					if (offersSearch)
						expect(await h.api.submit(h.scope, parse(raw(mode, review, !search)))).toEqual({
							error: "invalid",
						});
					expect(parseFileRequest(raw({ mode: "standard" }, review), "submit")).toBeNull();
					if (search && !set) {
						let changed = false;
						const stale = await h.queue({
							loadFeeds: async () => {
								changed = true;
								return {};
							},
							wording: (...args) => {
								const bound = derivedWording(...args);
								return changed ? { ...bound, samePath: "Search guidance removed" } : bound;
							},
						});
						try {
							expect(await stale.submit(h.scope, submit)).toEqual({ error: "stale" });
							expect(changed).toBeTrue();
							expect(h.uploads).toEqual([]);
							expect(h.posts).toEqual([]);
						} finally {
							await stale.close();
						}
					}
					// Listing every sibling still grants no access to the selected ID.
					await h.listModels(3, [
						...new Set(seedreamCases.map(([id]) => id).filter((id) => id !== model)),
					]);
					expect(await h.api.submit(h.scope, submit)).toMatchObject({ error: "stale" });
					expect(h.uploads).toEqual([]);
					expect(h.posts).toEqual([]);
					await h.listModels(4, [model]);
					const fresh = await h.api.review(h.scope, parse(raw(mode)));
					if (!("token" in fresh)) throw new Error("Missing refreshed Review");
					const click = parse(raw(mode, fresh));
					const claim = await h.api.submit(h.scope, click);
					if (!("jobId" in claim))
						throw new Error(`Expected a claim, got ${JSON.stringify(claim)}`);
					const { job } = await h.settled(claim.jobId);
					expect(await h.api.submit(h.scope, click)).toEqual(claim);
					expect(h.uploads).toEqual([1]);
					expect<unknown[]>(h.posts.map((post) => post.body)).toEqual([
						{
							model,
							prompt,
							size: "1:1",
							n: set ? 2 : 1,
							disable_nsfw: false,
							image_urls: [remote, "https://files.poyo.ai/upload-1.png"],
							metadata: {
								resolution,
								watermark: false,
								output_format: "png",
								...(standard && { optimize_prompt_options: { mode: "standard" } }),
								...(search && { tools: [{ type: "web_search" }] }),
								...(set && {
									sequential_image_generation: "auto",
									sequential_image_generation_options: { max_images: 2 },
								}),
							},
						},
					]);
					await expectPrivateUpload(diagnostics, claim.jobId, model, job);
					if (set)
						expect(JSON.parse(job.contract ?? "").save).toEqual({
							version: 2,
							kind: "ordered-image-set",
							count: 2,
							mimes: ["image/png"],
							profile: "standard",
						});
				} finally {
					await diagnostics.close();
					await h.close();
				}
			},
		);

	test.each(["qwen-image-3.0", "qwen-image-3.0-pro", "gemini-nano-banana-2.1-official"])(
		"%s binds optional text before upload and sends it nested with mixed references",
		async (model) => {
			let diagnostics: Diagnostics;
			const h = await harness({}, false, { record: (event) => diagnostics.record(event) });
			diagnostics = await createDiagnostics(h.db.directory, { interval: null });
			const sentinel = sentinelPrompts(h.db);
			const api = await h.queue({ prompts: sentinel.claims });
			try {
				await h.db.use((tx) =>
					recordSnapshot(tx, {
						origin: "https://api.toapis.com",
						scope: "image",
						revision: 1,
						generation: 2,
						checkedAt: Date.now(),
						result: { outcome: "succeeded", models: [model] },
					}),
				);
				const row = toapis(model);
				const stage = await h.staged(1, h.scope.draft, { width: 512, height: 512 });
				const official = model === "gemini-nano-banana-2.1-official";
				const marker = "private-edit-ink";
				const text = `  ${marker} https://example.net/pencil\n𠮷  `;
				const wire = official ? "metadata.systemInstruction" : "metadata.negative_prompt";
				const raw = (value: unknown, review?: Reviewed) => {
					const request = body(
						row,
						[remote, review?.files[0].stage ?? stage],
						review && { token: review.token, acceptUnknown: true },
					);
					const draft = request.draft;
					return {
						...request,
						draft: { ...draft, options: { ...draft.options, [wire]: value } },
					};
				};
				const review = await api.review(h.scope, parse(raw(text)));
				if (!("token" in review)) throw new Error("Expected a file Review");
				if (official) {
					expect(parseFileRequest(raw({ parts: [{ text }] }), "review")).toBeNull();
					const media = { parts: [{ inlineData: { data: "ab" } }] };
					expect(parseFileRequest(raw(media, review), "submit")).toBeNull();
				}
				const click = parse(raw(text, review));
				expect(await api.submit(h.scope, { ...click, acceptUnknown: false })).toEqual({
					error: "invalid",
				});
				expect(await api.submit(h.scope, parse(raw(`${text}!`, review)))).toEqual({
					error: "invalid",
				});
				expect(h.uploads).toEqual([]);
				expect(h.posts).toEqual([]);
				const claim = await api.submit(h.scope, click);
				if (!("jobId" in claim)) throw new Error("Expected a claim");
				const { job } = await h.settled(claim.jobId);
				expect(await api.submit(h.scope, click)).toEqual(claim);
				expect(h.uploads).toEqual([1]);
				expect<unknown[]>(h.posts.map((post) => post.body)).toEqual([
					{
						model,
						prompt,
						size: "1:1",
						n: 1,
						disable_nsfw: false,
						...(official
							? {
									metadata: {
										resolution: "4K",
										grounding: "none",
										systemInstruction: text,
										imageOutputOptions: { mimeType: "image/png" },
									},
								}
							: {
									resolution: "2K",
									watermark: false,
									metadata: { prompt_extend: true, negative_prompt: text },
								}),
						image_urls: [remote, "https://files.poyo.ai/upload-1.png"],
					},
				]);
				await expectPrivateUpload(diagnostics, claim.jobId, model, job, marker);
				await sentinel.expectOnlyInPrompts([marker, prompt], [h.stages.directory]);
				const saved = await sentinel.store.read(claim.jobId);
				if (!saved?.prompt) throw new Error("Missing stored image draft.");
				const draft = JSON.parse(saved.draft);
				expect(draft.text).toEqual({ [wire]: text });
				expect(draft.options).not.toHaveProperty([wire]);
				expect(imagePrefill(draft, saved.prompt, "toapis")).toMatchObject({
					composer: {
						request: {
							options: { [wire]: text, ...(official && { [geminiOutput.mime]: "image/png" }) },
						},
						sources: [],
					},
				});
				await sentinel.turnOffAndExpectNone([marker, prompt], [h.stages.directory]);
				sentinel.expectQuiet([marker, prompt]);
			} finally {
				await api.close();
				await diagnostics.close();
				await sentinel.close();
				await h.close();
			}
		},
	);

	test("Review refuses a prepared file above the Qwen row's byte limit before checking provider access", async () => {
		const h = await harness({
			inventory: {
				review: async () => {
					throw new Error("unexpected inventory call");
				},
			},
		});
		try {
			const row = toapis("qwen-image-3.0");
			const stage = await h.staged(1, h.scope.draft, {
				width: 384,
				height: 384,
				size: 10_000_001,
			});
			expect(await h.api.review(h.scope, parse(body(row, [remote, stage])))).toEqual({
				error: "limit",
				provider: "toapis",
				limit: 10_000_000,
				size: 10_000_001,
				position: 2,
			});
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("Poyo Kling 4.0 edits check every prepared reference and keep the 10 MB upload cap", async () => {
		const row = queueRowFor(keyOf("kling-4.0-image"));
		if (!row) throw new Error("Missing Kling edit.");
		const h = await harness();
		try {
			const first = await h.staged(1, crypto.randomUUID(), { width: 750, height: 300 });
			for (const [width, height] of [
				[299, 300],
				[300, 299],
				[751, 300],
				[300, 751],
			]) {
				const last = await h.staged(2, h.scope.draft, { width, height });
				expect(await h.api.review(h.scope, parse(body(row, [first, remote, last])))).toMatchObject({
					error: "invalid",
					position: 3,
				});
			}
			const last = await h.staged(3, h.scope.draft, { width: 300, height: 750 });
			const slots = [first, remote, last];
			const review = await h.api.review(h.scope, parse(body(row, slots)));
			if (!("token" in review)) throw new Error("Expected inclusive Kling bounds.");
			expect(
				await h.api.review(h.scope, parse(body(row, [{ ...last, size: 10_000_001 }]))),
			).toMatchObject({
				error: "limit",
				limit: 10_000_000,
			});
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
			const claim = await h.api.submit(h.scope, {
				...click(row, slots, review),
				acknowledgeD4: true,
			});
			if (!("jobId" in claim)) throw new Error("Expected a Kling edit claim.");
			await h.settled(claim.jobId);
			expect(h.uploads).toEqual([1, 2]);
			expect(h.posts.map(({ body }) => body)).toEqual([
				{
					model: "kling-4.0-image",
					input: {
						prompt,
						size: "1:1",
						resolution: "8K",
						n: 1,
						enable_sequential: false,
						image_urls: [
							"https://files.poyo.ai/upload-1.png",
							remote,
							"https://files.poyo.ai/upload-2.png",
						],
					},
				},
			]);
		} finally {
			await h.close();
		}
	});

	test.each([299, 300])(
		"Poyo Kling 4.0 pre-limit Reviews at %i px go stale and earlier undersized claims replay",
		async (width) => {
			const row = queueRowFor(keyOf("kling-4.0-image"));
			if (!row?.references) throw new Error("Missing Kling edit.");
			const { file: _limits, ...references } = row.references;
			const h = await harness();
			const previous = await h.queue({
				rows: withRow(row.key.model, (current) => ({ ...current, references })),
				contracts: () => "d18f1e2871ec9c2711117fde4611f4d7aeed6a27a8a2c3bc7b76f1d48ff0c5d0",
			});
			try {
				const slots = [remote, await h.staged(1, h.scope.draft, { width, height: 300 })];
				const review = await previous.review(h.scope, parse(body(row, slots)));
				if (!("token" in review)) throw new Error("Expected a pre-limit Review.");
				const submit = { ...click(row, slots, review), acknowledgeD4: true };
				expect(await h.api.submit(h.scope, submit)).toEqual({ error: "stale" });
				expect(await imageJobStore(h.db).list()).toEqual([]);
				expect(h.uploads).toEqual([]);
				expect(h.posts).toEqual([]);
				if (width === 300) return;
				const claimed = await previous.submit(h.scope, submit);
				if (!("jobId" in claimed)) throw new Error("Expected a pre-limit claim.");
				await h.settled(claimed.jobId);
				expect(await h.api.submit(h.scope, submit)).toEqual(claimed);
				expect(h.uploads).toEqual([1]);
				expect(h.posts).toHaveLength(1);
			} finally {
				await previous.close();
				await h.close();
			}
		},
	);

	test("Review checks prepared dimensions before provider access and accepts Kling's inclusive bounds", async () => {
		let accessChecks = 0;
		const h = await harness({
			inventory: {
				review: async () => {
					accessChecks++;
					return {
						access: { state: "unchecked", revision: 1, checkedAt: null, basis: "none" },
						skipped: false,
					};
				},
			},
		});
		try {
			const row = toapis("kling-image-4.0");
			for (const shape of [
				{ width: 299, height: 300 },
				{ width: 300, height: 900 },
			]) {
				const stage = await h.staged(1, h.scope.draft, shape);
				expect(await h.api.review(h.scope, parse(body(row, [remote, stage])))).toMatchObject({
					error: "invalid",
					position: 2,
				});
			}
			expect(accessChecks).toBe(0);
			const boundary = await h.staged(2, h.scope.draft, { width: 750, height: 300 });
			expect(await h.api.review(h.scope, parse(body(row, [remote, boundary])))).toHaveProperty(
				"token",
			);
			expect(accessChecks).toBe(1);
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("Queue rechecks the shape of the live stage under the current row before claiming", async () => {
		let minSide = 300;
		const row = toapis("kling-image-4.0");
		const h = await harness({
			rows: withRow(row.key.model, (current) => {
				if (!current.references) throw new Error("Expected references");
				return {
					...current,
					references: { ...current.references, file: { ...current.references.file, minSide } },
				};
			}),
		});
		try {
			const stage = await h.staged(1, h.scope.draft, { width: 300, height: 300 });
			const slots = [remote, stage];
			const review = await h.api.review(h.scope, parse(body(row, slots)));
			if (!("token" in review)) throw new Error("Expected a file Review");
			minSide = 301;
			expect(await h.api.submit(h.scope, click(row, slots, review))).toMatchObject({
				error: "invalid",
				position: 2,
			});
			expect(await imageJobStore(h.db).list()).toEqual([]);
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	describe.each(["wan-2.7-image", "wan-2.7-image-pro"])("%s mixed edits", (model) => {
		test.each(wanSizes)("binds %s with four ordered references and four outputs", async (size) => {
			const row = queueRowFor(keyOf(model));
			if (!row) throw new Error(model);
			const h = await harness();
			try {
				const stage = await h.staged(1);
				const links = [remote, `${remote}?2`, `${remote}?3`];
				const raw = (file: StageDescriptor, token?: string) => {
					const value = body(row, [links[0], file, links[1], links[2]]);
					return {
						...value,
						draft: { ...value.draft, options: { size, n: 4 } },
						...(token && { token, acceptUnknown: true }),
					};
				};
				const review = await h.api.review(h.scope, parse(raw(stage)));
				if (!("token" in review)) throw new Error("Missing mixed Review");
				expect(review.quote).toMatchObject({ status: "unknown", reason: "count-unpriced" });
				expect("wording" in review && review.wording.images?.[1]).toBe(
					`Expected size of each image: ${size.replace("x", " × ")}.`,
				);
				const request = raw(review.files[0].stage, review.token);
				const { draft } = request;
				for (const change of [
					{ options: { n: 4, size: size === "512x512" ? "1024x1024" : "512x512" } },
					{ references: [...draft.references].reverse() },
				]) {
					expect(
						await h.api.submit(h.scope, parse({ ...request, draft: { ...draft, ...change } })),
					).toEqual({ error: "invalid" });
				}
				expect(await h.api.submit(h.scope, parse({ ...request, acceptUnknown: false }))).toEqual({
					error: "invalid",
				});
				expect([h.uploads, h.posts]).toEqual([[], []]);
				const claim = await h.api.submit(h.scope, parse(request));
				if (!("jobId" in claim)) throw new Error("Missing mixed claim");
				await h.edited;
				expect(await h.api.submit(h.scope, parse(request))).toEqual(claim);
				expect(h.uploads).toEqual([1]);
				expect(h.posts.map((post) => post.body)).toEqual([
					{
						model,
						input: {
							prompt,
							size,
							n: 4,
							image_urls: [links[0], "https://files.poyo.ai/upload-1.png", links[1], links[2]],
							enable_safety_checker: false,
						},
					},
				]);
			} finally {
				await h.close();
			}
		});
	});

	test("Review binds the order, limit and unknown edit price, and refuses a slot past the maximum", async () => {
		const h = await harness();
		try {
			const stage = await h.staged(1);
			const review = await h.api.review(h.scope, parse(body(wan, [stage, remote])));
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			expect(review.token).toStartWith("derived-file1.");
			expect(review.requiresConsent).toBe(true);
			expect(review.quote).toMatchObject({ status: "unknown" });
			expect("wording" in review && review.wording).toEqual(
				derivedWording(wan, createDerivedDraft(wan).options),
			);
			expect(review.editDisclosure.join(" ")).not.toMatch(/upload price|retention/i);
			const five = [stage, remote, `${remote}?2`, `${remote}?3`, `${remote}?4`];
			expect(await h.api.review(h.scope, parse(body(wan, five)))).toEqual({ error: "invalid" });
			expect(h.uploads).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("more than 10 local files answer uploads before any stage read, upload or POST", async () => {
		const minimax = queueRowFor(keyOf("minimax-h3-image")) as ImageQueueRow;
		const references = minimax.references as NonNullable<ImageQueueRow["references"]>;
		// A row injected as T4 derives it: minimax's documented 16.
		const sixteen = withRow("minimax-h3-image", (row) => ({
			...row,
			references: { ...references, max: 16 },
		}));
		const h = await harness({ rows: sixteen });
		try {
			const files: Slot[] = [];
			for (let seed = 1; seed <= 11; seed++) files.push(await h.staged(seed, crypto.randomUUID()));
			const slots = [...files, ...Array.from({ length: 5 }, (_, i) => `${remote}?${i}`)];
			const reads: string[] = [];
			const stages = h.stages as unknown as Record<string, unknown>;
			for (const [name, method] of Object.entries(stages))
				if (typeof method === "function")
					stages[name] = (...args: unknown[]) => {
						reads.push(name);
						return (method as (...args: unknown[]) => unknown).apply(h.stages, args);
					};
			const live = parse(body(minimax, slots));
			const refusal = { error: "uploads", provider: "poyo", files: 11, limit: 10 } as const;
			expect(await h.api.review(h.scope, live)).toEqual(refusal);
			const submitted = (token: unknown) => {
				const click = parseFileRequest(
					body(minimax, slots, { token, acceptUnknown: true, acknowledgeD4: true }),
					"submit",
				);
				if (!click || "error" in click || !("derived" in click))
					throw new Error("Expected a click.");
				return click;
			};
			// The count is checked first: a forged or malformed token answers uploads too.
			for (const token of [
				`derived-file1.${crypto.randomUUID()}.${"a".repeat(64)}.${"b".repeat(64)}`,
				"malformed",
				42,
			])
				expect(await h.api.submit(h.scope, submitted(token))).toEqual(refusal);
			expect(reads).toEqual([]);
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
			expect(await imageJobStore(h.db).list()).toEqual([]);
			// Ten files and six URLs review on the same row.
			const ten = [...files.slice(0, 10), ...Array.from({ length: 6 }, (_, i) => `${remote}?${i}`)];
			const review = await h.api.review(h.scope, parse(body(minimax, ten)));
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
		} finally {
			await h.close();
		}
	});

	test("Ideogram's guides upload in one position space, and the claim stores the role counts", async () => {
		const ideogram = queueRowFor(keyOf("ideogram-v4.6-edit")) as ImageQueueRow;
		const h = await harness();
		try {
			const source = await h.staged(1, crypto.randomUUID());
			const guide = await h.staged(2, crypto.randomUUID());
			const guided = (slots: Slot[], guides: Slot[] | undefined, extra = {}) => {
				const value = body(ideogram, slots, extra);
				return {
					...value,
					draft: {
						...value.draft,
						...(guides && {
							guides: guides.map((slot) =>
								typeof slot === "string"
									? { kind: "url", url: slot }
									: { kind: "file", stage: slot },
							),
						}),
					},
				};
			};
			const parsed = (value: unknown, action: "review" | "submit" = "review") => {
				const live = parseFileRequest(value, action);
				if (!live || "error" in live || !("derived" in live))
					throw new Error("Expected a request.");
				return live;
			};
			const claim = async (slots: Slot[], guides: Slot[] | undefined) => {
				const review = await h.api.review(h.scope, parsed(guided(slots, guides)));
				if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
				const staged = new Map(review.files.map(({ position, stage }) => [position, stage]));
				const swap = (list: Slot[], offset: number) =>
					list.map((slot, index) =>
						typeof slot === "string" ? slot : (staged.get(offset + index + 1) ?? slot),
					);
				const click = parsed(
					guided(swap(slots, 0), guides && swap(guides, slots.length), {
						token: review.token,
						acceptUnknown: true,
						acknowledgeD4: true,
					}),
					"submit",
				);
				const claimed = await h.api.submit(h.scope, click);
				if (!("jobId" in claimed))
					throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
				const { job } = await h.settled(claimed.jobId);
				return job;
			};
			// A URL source, a local guide at position 2 and a URL guide at 3.
			const job = await claim([remote], [guide, `${remote}?guide`]);
			expect(h.posts.at(-1)?.body.input).toMatchObject({
				image_urls: [remote],
				reference_image_urls: ["https://files.poyo.ai/upload-1.png", `${remote}?guide`],
			});
			expect(JSON.parse(job.contract ?? "").sources).toEqual({ references: 1, guides: 2 });
			// No guides at all: the body sends no reference_image_urls, and the claim still stores
			// the role counts, so Jobs names the source image.
			const bare = await claim([source], undefined);
			expect(h.posts.at(-1)?.body.input).not.toHaveProperty("reference_image_urls");
			expect(JSON.parse(bare.contract ?? "").sources).toEqual({ references: 1, guides: 0 });
		} finally {
			await h.close();
		}
	});

	test("a row without guides stores the contract it stored before", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1), remote];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const claimed = await h.api.submit(h.scope, click(wan, slots, review));
			if (!("jobId" in claimed)) throw new Error("Expected a claim.");
			const { job } = await h.settled(claimed.jobId);
			expect(JSON.parse(job.contract ?? "")).not.toHaveProperty("sources");
		} finally {
			await h.close();
		}
	});

	test("a balance-verified key claims, uploads in order, fills the template and stores the edit contract", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1), remote];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const claimed = await h.api.submit(h.scope, click(wan, slots, review));
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			await h.edited;
			await h.api.close();
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toHaveLength(1);
			expect(h.posts[0].body).toMatchObject({
				model: "wan-2.7-image",
				input: {
					prompt,
					image_urls: ["https://files.poyo.ai/upload-1.png", remote],
					n: 1,
					enable_safety_checker: false,
				},
			});
			const job = await h.db.use((tx) =>
				tx.get<{ model: string; operation: string; contract: string }>(
					sql`SELECT model, operation, contract FROM image_job WHERE id=${claimed.jobId}`,
				),
			);
			expect(job).toMatchObject({ model: "wan-2.7-image", operation: "reference-image-edit" });
			expect(JSON.parse(job?.contract ?? "")).toMatchObject({
				operationKey: wan.key,
				rowDigest: imageContract(wan.key),
			});
		} finally {
			await h.close();
		}
	});

	test("a closed-absent row needs the acknowledgement: without it nothing is uploaded; with it the body omits the D4 field", async () => {
		const closed = withRow("wan-2.7-image", (row) => ({
			...row,
			d4: { d4: "closed-absent", closedBy: "both" },
		}));
		const h = await harness({ rows: closed });
		try {
			const slots: Slot[] = [await h.staged(1), remote];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			expect("requiresAcknowledgement" in review && review.requiresAcknowledgement).toBe(true);
			expect("wording" in review && review.wording.d4).toEqual([d4Acknowledgement("both")]);
			const reviewedClick = (acknowledgeD4?: true) => {
				const staged = new Map(review.files.map(({ position, stage }) => [position, stage]));
				const live = parseFileRequest(
					body(
						wan,
						slots.map((slot, index) =>
							typeof slot === "string" ? slot : (staged.get(index + 1) ?? slot),
						),
						{ token: review.token, acceptUnknown: true, ...(acknowledgeD4 && { acknowledgeD4 }) },
					),
					"submit",
				);
				if (!live || "error" in live || !("derived" in live)) throw new Error("Expected a click.");
				return live;
			};
			expect(await h.api.submit(h.scope, reviewedClick())).toEqual({ error: "invalid" });
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
			const claimed = await h.api.submit(h.scope, reviewedClick(true));
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			await h.edited;
			await h.api.close();
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toHaveLength(1);
			expect(h.posts[0].body.input).not.toHaveProperty("enable_safety_checker");
			expect(h.posts[0].body.input).toMatchObject({ prompt, n: 1 });
		} finally {
			await h.close();
		}
	});

	test("bria-rmbg-3.0 removes the background of one local file: one upload and one acknowledged POST", async () => {
		const bria = queueRowFor({
			...keyOf("bria-rmbg-3.0"),
			operation: "image-background-removal",
		}) as ImageQueueRow;
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1)];
			const review = await h.api.review(
				h.scope,
				parse({ ...body(bria, slots), draft: { ...body(bria, slots).draft, prompt: "" } }),
			);
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			expect("requiresAcknowledgement" in review && review.requiresAcknowledgement).toBe(true);
			const staged = new Map(review.files.map(({ position, stage }) => [position, stage]));
			const clicked = body(
				bria,
				slots.map((slot, index) =>
					typeof slot === "string" ? slot : (staged.get(index + 1) ?? slot),
				),
				{ token: review.token, acceptUnknown: true, acknowledgeD4: true },
			);
			const live = parseFileRequest(
				{ ...clicked, draft: { ...clicked.draft, prompt: "" } },
				"submit",
			);
			if (!live || "error" in live || !("derived" in live)) throw new Error("Expected a click.");
			const claimed = await h.api.submit(h.scope, live);
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			await h.edited;
			await h.api.close();
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toHaveLength(1);
			expect(h.posts[0].body).toEqual({
				model: "bria-rmbg-3.0",
				input: { image_urls: ["https://files.poyo.ai/upload-1.png"] },
			});
		} finally {
			await h.close();
		}
	});

	test("the acknowledgement is refused on a Review and on a new claim of a declared row", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1)];
			expect(parseFileRequest(body(wan, slots, { acknowledgeD4: true }), "review")).toBeNull();
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const staged = new Map(review.files.map(({ position, stage }) => [position, stage]));
			const live = parseFileRequest(
				body(
					wan,
					slots.map((slot, index) =>
						typeof slot === "string" ? slot : (staged.get(index + 1) ?? slot),
					),
					{ token: review.token, acceptUnknown: true, acknowledgeD4: true },
				),
				"submit",
			);
			if (!live || "error" in live || !("derived" in live)) throw new Error("Expected a click.");
			expect(await h.api.submit(h.scope, live)).toEqual({ error: "invalid" });
			expect(h.uploads).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("Seedream 5.5 file edits still need the key's Seedream check", async () => {
		const h = await harness();
		try {
			const stage = await h.staged(1);
			const draft = { ...createSeedreamDraft("poyo", "edit"), prompt: "Draw a peaceful meadow" };
			expect(await h.api.review(h.scope, parsedRequest(orderedBody(draft, [stage])))).toEqual({
				error: "unavailable",
			});
		} finally {
			await h.close();
		}
	});

	test("an open-absent row needs its bound disclosure: without it, nothing is uploaded", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1)];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const bare = await h.queue({ wording: (row) => ({ ...derivedWording(row), d4: [] }) });
			expect(await bare.review(h.scope, parse(body(wan, slots)))).toEqual({ error: "invalid" });
			expect(await bare.submit(h.scope, click(wan, slots, review))).toEqual({ error: "invalid" });
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("a row outside the queueing D4 states never queues, even with its own disclosure bound", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1)];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const fixed = await h.queue({
				rows: withRow("wan-2.7-image", (row) => ({ ...row, d4: { d4: "open-absent-fixed" } })),
			});
			expect(await fixed.review(h.scope, parse(body(wan, slots)))).toEqual({ error: "invalid" });
			expect(await fixed.submit(h.scope, click(wan, slots, review))).toEqual({ error: "invalid" });
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("a derived file claim saves the count validation supplied, not only the submitted options", async () => {
		const h = await harness();
		const sentinel = sentinelPrompts(h.db);
		try {
			const api = await h.queue({ prompts: sentinel.claims });
			const slots: Slot[] = [await h.staged(1), remote];
			const { n: _count, ...options } = createDerivedDraft(wan).options;
			const withoutCount = (value: ReturnType<typeof body>) => ({
				...value,
				draft: { ...value.draft, options },
			});
			const review = await api.review(h.scope, parse(withoutCount(body(wan, slots))));
			if (!("token" in review)) throw new Error(`Expected Review: ${JSON.stringify(review)}`);
			const clicked = click(wan, slots, review);
			const claimed = await api.submit(h.scope, {
				...clicked,
				draft: { ...clicked.draft, options },
			});
			if (!("jobId" in claimed)) throw new Error(`Expected a claim: ${JSON.stringify(claimed)}`);
			const saved = JSON.parse((await sentinel.store.read(claimed.jobId))?.draft ?? "");
			expect(saved.options).toMatchObject({ n: 1 });
			await h.edited;
			await api.close();
		} finally {
			await sentinel.close();
			await h.close();
		}
	});

	test("a claimed Review replays after a re-pin removes its row; a new claim on a missing or narrowed row is stale", async () => {
		const h = await harness();
		try {
			const first: Slot[] = [await h.staged(1)];
			const one = await h.api.review(h.scope, parse(body(wan, first)));
			if (!("token" in one)) throw new Error("Expected a Review.");
			const claimed = await h.api.submit(h.scope, click(wan, first, one));
			if (!("jobId" in claimed)) throw new Error("Expected a claim.");
			await h.edited;
			// Another Review of this draft waits unclaimed.
			const second: Slot[] = [await h.staged(2), remote];
			const two = await h.api.review(h.scope, parse(body(wan, second)));
			if (!("token" in two)) throw new Error(`Expected a Review, got ${JSON.stringify(two)}`);
			await h.api.close();
			expect(h.uploads).toEqual([1]);
			const removed = await h.queue({ rows: withRow("wan-2.7-image", () => undefined) });
			expect(await removed.submit(h.scope, click(wan, first, one))).toEqual(claimed);
			expect(await removed.submit(h.scope, click(wan, second, two))).toEqual({ error: "stale" });
			// The re-resolved schema refuses the template: one reference at most.
			const narrowed = await h.queue({
				rows: {
					row: queueRowFor,
					schemas: (key) => {
						const pinned = derivedRows.schemas(key);
						if (!pinned || !("catalog" in pinned)) return undefined;
						const one = (schema: Schema) => ({
							...schema,
							properties: {
								...(schema.properties as Record<string, Schema>),
								image_urls: {
									...(schema.properties as Record<string, Schema>).image_urls,
									maxItems: 1,
								},
							},
						});
						return {
							catalog: { ...pinned.catalog, schema: one(pinned.catalog.schema) },
							rest: pinned.rest && { ...pinned.rest, schema: one(pinned.rest.schema) },
						};
					},
				},
			});
			expect(await narrowed.submit(h.scope, click(wan, second, two))).toEqual({ error: "stale" });
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toHaveLength(1);
		} finally {
			await h.close();
		}
	});

	test.each(["flux-3-klein-edit", "wan-2.7-image", "wan-2.7-image-pro"])(
		"a staged %s Review follows its own manual re-pin and a claimed Review still replays",
		async (model) => {
			const h = await harness({ manualPins: {} });
			const current = await h.queue({ manualPins: undefined });
			try {
				const row = queueRowFor(keyOf(model));
				if (!row) throw new Error(model);
				const slots = [await h.staged(1, h.scope.draft, { width: 512, height: 512 })];
				const review = await h.api.review(h.scope, parse(body(row, slots)));
				if (!("token" in review))
					throw new Error(`Expected a Review, got ${JSON.stringify(review)}`);
				const unused = click(row, slots, review);
				expect(await current.submit(h.scope, unused)).toEqual({ error: "stale" });
				expect([h.uploads.length, h.posts.length]).toEqual([0, 0]);

				const claimed = await h.api.submit(h.scope, unused);
				expect(claimed).toMatchObject({ jobId: expect.any(String) });
				await h.edited;
				expect(await current.submit(h.scope, unused)).toEqual(claimed);
				expect([h.uploads.length, h.posts.length]).toEqual([1, 1]);
			} finally {
				await current.close();
				await h.close();
			}
		},
	);

	test("a changed wording, contract, cleaning revision, credential revision or quote is stale with zero uploads", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1), remote];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const bound = derivedWording(wan, createDerivedDraft(wan).options);
			const edit = bound.edit as NonNullable<typeof bound.edit>;
			for (const options of [
				{
					wording: () => ({
						...bound,
						edit: { ...edit, limit: "This model takes 1–3 references." },
					}),
				},
				{ wording: () => ({ ...bound, edit: { ...edit, order: "Poyo.ai ignores the order." } }) },
				{ wording: () => ({ ...bound, gallery: "Gallery saves anything." }) },
				{ contracts: () => "0".repeat(64) },
				{ loadFeeds: async () => ({ poyo: await loadBundledPricing("poyo") }) as PricingFeeds },
			] as Parameters<typeof createFileQueue>[5][])
				expect(
					await (await h.queue(options)).submit(h.scope, click(wan, slots, review)),
				).toMatchObject({ error: "stale" });
			await h.db.use((tx) => tx.run(sql`UPDATE media_cleaning SET revision=revision+1`));
			expect(await h.api.submit(h.scope, click(wan, slots, review))).toMatchObject({
				error: "stale",
			});
			await h.db.use((tx) => tx.run(sql`UPDATE media_cleaning SET revision=revision-1`));
			expect(await h.credentials.save("poyo", "replacement", Date.now(), false, 1)).toBe(true);
			expect(await h.api.submit(h.scope, click(wan, slots, review))).toMatchObject({
				error: "stale",
			});
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("a Review issued before the retry statement, or before the new throttle sentence, is stale", async () => {
		const throttle = "If Poyo.ai throttles an upload, Siluet waits and tries again";
		const oldThrottle =
			"If Poyo.ai throttles an upload, Siluet stops the remaining uploads and skips the model request.";
		// The disclosure as it read before upload retries: no retry statement, and with more than
		// one Poyo.ai file, the old throttle sentence.
		const earlier: [string, (line: string) => string | null, number][] = [
			["retry statement", (line) => (line.startsWith("If an upload fails") ? null : line), 1],
			[
				"throttle sentence",
				(line) =>
					line.includes(throttle)
						? line.replace(/If Poyo\.ai throttles an upload.*$/, oldThrottle)
						: line,
				2,
			],
		];
		for (const [what, rewrite, files] of earlier) {
			const h = await harness();
			try {
				const slots: Slot[] = [remote];
				// One draft holds one stage.
				for (let n = 1; n <= files; n++) slots.unshift(await h.staged(n, crypto.randomUUID()));
				const before = await h.queue({
					disclosure: (...args) => fileDisclosure(...args).flatMap((line) => rewrite(line) ?? []),
				});
				const review = await before.review(h.scope, parse(body(wan, slots)));
				if (!("token" in review)) throw new Error(`Expected Review: ${what}`);
				expect(JSON.stringify(review)).not.toContain(
					what === "retry statement" ? "repeats the upload" : throttle,
				);
				expect(await h.api.submit(h.scope, click(wan, slots, review))).toMatchObject({
					error: "stale",
				});
				const current = await h.api.review(h.scope, parse(body(wan, slots)));
				expect(JSON.stringify(current)).toContain(
					what === "retry statement"
						? "If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times."
						: throttle,
				);
				expect(h.uploads).toEqual([]);
				expect(h.posts).toEqual([]);
			} finally {
				await h.close();
			}
		}
	});

	// The derived file path's failures end to end: Review, the claim, the dispatcher and the
	// request's own send (derivedSend), with offline uploads and no POST.
	const longReceipt =
		"https://files.poyo.ai/a-hosted-upload-whose-link-runs-past-sixty-characters.png";
	/** wan-2.7-image's pinned schemas with a stricter `image_urls.items` constraint on both. */
	const stricter = {
		row: queueRowFor,
		schemas: (key: QueueKey) => {
			const pinned = derivedRows.schemas(key);
			if (!pinned || !("catalog" in pinned) || key.model !== "wan-2.7-image") return pinned;
			const tighten = (schema: Schema): Schema => {
				const properties = schema.properties as Record<string, Schema>;
				const urls = properties.image_urls;
				return {
					...schema,
					properties: {
						...properties,
						image_urls: { ...urls, items: { ...(urls.items as Schema), maxLength: 60 } },
					},
				};
			};
			return {
				catalog: { ...pinned.catalog, schema: tighten(pinned.catalog.schema) },
				rest: pinned.rest && { ...pinned.rest, schema: tighten(pinned.rest.schema) },
			};
		},
	};
	async function claimOne(h: Awaited<ReturnType<typeof harness>>) {
		const slots: Slot[] = [await h.staged(1), remote];
		const review = await h.api.review(h.scope, parse(body(wan, slots)));
		if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
		const claimed = await h.api.submit(h.scope, click(wan, slots, review));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
		return h.settled(claimed.jobId);
	}

	test("a receipt the slot's stricter item constraint refuses halts unusable at its slot, unstored, with no POST", async () => {
		const h = await harness({ rows: stricter }, false, {
			upload: async () => ({ kind: "ready", url: longReceipt }),
		});
		try {
			const { job, slots } = await claimOne(h);
			expect(job).toMatchObject({ file_stop: "unusable", file_stop_slot: 1, task_id: null });
			expect(slots.map(({ position, outcome }) => [position, outcome])).toEqual([[1, "unusable"]]);
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test.each([
		["no file_url", {}, "unusable"],
		["a non-URI file_url", { file_url: "not a link" }, "unusable"],
		["an http:// file_url", { file_url: "http://files.poyo.ai/upload-1.png" }, "unusable"],
		[
			"an expired suffixless timestamp",
			{ file_url: "https://files.poyo.ai/upload-1.png", expires_at: "2000-01-01T04:05:06.731057" },
			"expired-link",
		],
	] as const)(
		"a Poyo.ai upload receipt with %s halts at its slot with no POST",
		async (_, fields, stop) => {
			// The real upload and its receipt reading, over an offline answer.
			const answer = (stage: { mime: string; size: number }) =>
				Response.json({
					code: 200,
					success: true,
					data: {
						file_id: "file-1",
						...fields,
						mime_type: stage.mime,
						file_size: stage.size,
					},
				});
			const h = await harness({}, false, {
				upload: (provider, key, stage, bytes) =>
					uploadFile(provider, key, stage, bytes, async (_url, init) => {
						await new Response(init.body).arrayBuffer();
						return answer(stage);
					}),
			});
			try {
				const { job, slots } = await claimOne(h);
				expect(job).toMatchObject({ file_stop: stop, file_stop_slot: 1, task_id: null });
				expect(slots.map(({ outcome }) => outcome)).toEqual(["unusable"]);
				expect(h.uploads).toEqual([1]);
				expect(h.posts).toEqual([]);
			} finally {
				await h.close();
			}
		},
	);

	test("a filled body that fails the schemas after its uploads sends no POST and names no slot", async () => {
		// The slot check is turned off, so only the send's own check of the filled body remains.
		const h = await harness({ rows: stricter }, false, {
			upload: async () => ({ kind: "ready", url: longReceipt }),
			wrap: (dispatch) => (id, key, live, held, closing) =>
				dispatch(id, key, { ...live, accepts: () => true }, held, closing),
		});
		try {
			const { job, slots } = await claimOne(h);
			expect(job).toMatchObject({ file_stop: "unusable", file_stop_slot: null, task_id: null });
			expect(slots.map(({ outcome }) => outcome)).toEqual(["stored"]);
			expect(h.uploads).toEqual([1]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});

	test("a click without the unknown-price consent, or after the key is removed, uploads nothing", async () => {
		const h = await harness();
		try {
			const slots: Slot[] = [await h.staged(1), remote];
			const review = await h.api.review(h.scope, parse(body(wan, slots)));
			if (!("token" in review)) throw new Error("Expected Review.");
			const unconsented = parse(
				body(wan, [review.files[0].stage, remote], { token: review.token, acceptUnknown: false }),
			);
			expect(await h.api.submit(h.scope, unconsented)).toEqual({ error: "invalid" });
			await h.credentials.remove("poyo");
			expect(await h.api.submit(h.scope, click(wan, slots, review))).toEqual({
				error: "unavailable",
			});
			expect(await imageJobStore(h.db).list()).toEqual([]);
			expect(h.uploads).toEqual([]);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	});
});

test("a file image claim saves its prompt only in prompts/; turned off mid-upload, it still sends the reviewed prompt", async () => {
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	const stages = await openTestStages(db);
	const sentinel = sentinelPrompts(db);
	const clock = Date.now();
	const scope = { owner: "creator", session: "session-digest", draft: crypto.randomUUID() };
	try {
		const credentials = providerStore(db);
		await claimOwner(db, scope.owner, scope.session, clock);
		await credentials.save("poyo", "reviewed-credential", clock, true, 0);
		const bytes = new Uint8Array([4, 2]);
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
		const marker = "sentinel-file-image";
		const draft = { ...createSeedreamDraft("poyo", "edit"), prompt: marker };
		const request = parsedRequest(orderedBody(draft, [stage]));
		const uploading = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const edited = Promise.withResolvers<string>();
		const dispatch = fileDispatcher(db, "runtime", () => {}, {
			pin: async () => async () => {
				throw new Error("unexpected transport");
			},
			balance: async () => "12",
			async upload() {
				uploading.resolve();
				await release.promise;
				return { kind: "ready", url: "https://storage.example.org/ref" };
			},
			async edit(_provider, _key, wire) {
				edited.resolve(JSON.stringify(wire.body));
				return { kind: "accepted", taskId: "fixture-id" };
			},
		});
		const api = await createFileQueue(db, "runtime", stages, credentials.credential, dispatch, {
			loadFeeds: async () => ({}),
			prompts: sentinel.claims,
		});
		const review = await api.review(scope, request);
		if (!("token" in review)) throw new Error("Missing file Review");
		const claimed = await api.submit(scope, clickFor(request, review));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim: ${JSON.stringify(claimed)}`);
		await uploading.promise;
		const saved = await sentinel.store.read(claimed.jobId);
		expect(saved).toMatchObject({ studio: "image", prompt: marker });
		expect(saved?.draft).not.toContain("storage.example.org");
		await sentinel.expectOnlyInPrompts([marker], [stages.directory]);
		// Storing goes off while the job is still uploading: its stored copy goes, its send does not.
		await sentinel.turnOffAndExpectNone([marker], [stages.directory]);
		release.resolve();
		const sent = JSON.parse(await edited.promise);
		expect(sent.input.prompt).toBe(marker);
		await sentinel.expectNone([marker], [stages.directory]);
		sentinel.expectQuiet([marker]);
		await api.close();
	} finally {
		await sentinel.close();
		await stages.close();
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});
