import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { m2Clip, trimmedLowRateClip } from "../../../../../tests/fixtures/video/m2-mp4";
import { qwenWebpProfileHeader } from "../../../shared/image-studio/local-webp";
import {
	extensionMp4ProfileHeader as extensionHeader,
	flashMp4ProfileHeader,
	type Mp4StageDescriptor,
	miniMp4ProfileHeader,
	stageGenerationHeader,
} from "../../../shared/media-staging/descriptor";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import { claimDraftMember, draftAssignments } from "../../db/draft-batch";
import {
	endDraftUpload,
	grantDraftCopy,
	startDraftHandoff,
	startDraftUpload,
} from "../../db/draft-copy";
import { openExtensionFixture } from "../../db/extension-trial.fixture";
import { fileAttemptStore } from "../../db/file-attempt";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner, revokeSession } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { bindOriginalTask } from "../../db/review-signature";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import {
	extensionEnabled,
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { createJobTracking } from "../jobs/tracking";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { stageFile } from "../media-staging/http";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { createInventory } from "../providers/inventory";
import {
	authenticExtensionClaim,
	extensionDistinctOutput,
	sealExtensionReceipt,
} from "../queue/contracts/seedance-extension";
import { reviewSigner } from "../queue/review-signature";
import { createDraftBatches } from "./draft-batches";
import { insertExtension, previousExtension } from "./extension-claim.fixture";
import { fileAction } from "./http";
import { inClaim } from "./in-claim.fixture";
import { parseLocalMp4 } from "./local-mp4";
import { createFileQueue, type FileQueue } from "./queue";

const models = ["seedance-2-5", "seedance-2-5-flash"] as const;
const scope = {
	owner: "creator",
	session: "extension-fixture",
	batch: { composer: crypto.randomUUID(), attachments: [crypto.randomUUID()], revision: 1 },
};
const draft = crypto.randomUUID();
const upload = `${toapisOrigin}/v1/uploads/videos`;
const submit = `${toapisOrigin}/v1/videos/generations`;
const source = "https://files.example.org/private-upload.mp4?sig=literal%2F";
const options = {
	prompt: "Continue the sunrise",
	resolution: "720p",
	duration: 5,
	generate_audio: false,
	watermark: true,
	seed: 0,
};
function extensionRequest(model: ExtensionModel) {
	return {
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-extension",
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		acceptTerms: false,
	};
}

function request(stage: Mp4StageDescriptor, model: ExtensionModel) {
	return { ...extensionRequest(model), draft: { ...options, frames: [{ kind: "file", stage }] } };
}

let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let scratch: ReturnType<typeof createScratchPool>;
let batches: ReturnType<typeof createDraftBatches>;
let time: number;
const now = () => time;
const queues: FileQueue[] = [];
const calls: string[] = [];
const posts: unknown[] = [];
const uploads: string[] = [];
let scheduled = Promise.withResolvers<ImageJob>();
let withdrawn = false;
let loseAck = false;
const transport: CheckFetch = async (url, init) => {
	calls.push(url);
	if (init.method !== "POST") throw Error("Unexpected read");
	if (url === upload) {
		const form = await new Response(init.body, { headers: init.headers }).formData();
		const file = form.get("file");
		if (!(file instanceof File) || file.name !== "source.mp4" || file.type !== "video/mp4")
			throw Error("Unexpected upload");
		uploads.push(
			createHash("sha256")
				.update(new Uint8Array(await file.arrayBuffer()))
				.digest("hex"),
		);
		return Response.json({
			success: true,
			data: { id: "private-receipt", url: source, mime_type: file.type, size: file.size },
		});
	}
	if (url !== submit) throw Error("Unexpected destination");
	const body = JSON.parse(String(init.body));
	posts.push(body);
	if (loseAck) throw Error("Interrupted after handoff");
	return Response.json({
		object: "generation.task",
		model: body.model,
		id: `task-${posts.length}`,
		client_business_id: body.client_business_id,
		status: "queued",
	});
};
async function open(directory: string, start = openRuntimeInstallation) {
	db = await start(directory);
	scratch = createScratchPool(db);
	await scratch.reclaim();
	stages = createStages(await scratch.scope("image"), { now, streamed: await scratch.streamed() });
	batches = createDraftBatches(4, now);
}
async function stop() {
	for (const queue of queues.splice(0)) await queue.close();
	batches.shutdown();
	await stages.close();
	await db.close();
}
async function list(
	models: readonly string[],
	generation = 2,
	checkedAt = time,
	scope: "video" | "image" = "video",
) {
	expect(
		await db.use((tx) =>
			recordSnapshot(tx, {
				origin: toapisOrigin,
				scope,
				revision: 1,
				generation,
				checkedAt,
				result: { outcome: "succeeded", models },
			}),
		),
	).toBeTrue();
}
beforeEach(async () => {
	time = Date.parse("2026-12-15T00:00:00Z");
	withdrawn = loseAck = false;
	calls.length = posts.length = uploads.length = 0;
	scheduled = Promise.withResolvers<ImageJob>();
	await open(await createOwnerDirectory(), openExtensionFixture);
	await claimOwner(db, scope.owner, scope.session, time);
	await providerStore(db).save("toapis", "fixture", time, false, 0);
	await list(models, 1);
});
afterEach(async () => {
	await stop();
	await rm(db.directory, { recursive: true, force: true });
});

async function queue(
	enabled = true,
	afterWrite?: () => void,
	pin: false | ((url: string) => Promise<CheckFetch>) = async () => transport,
) {
	const files = await createFileQueue(
		afterWrite ? inClaim("run", afterWrite)(db) : db,
		crypto.randomUUID(),
		stages,
		providerStore(db).credential,
		{
			batches,
			schedule: (job) => scheduled.resolve(job),
			options: pin ? { pin } : {},
		},
		{
			now,
			loadFeeds: async () => ({}),
			localFlashMp4Qualified: false,
			localMp4Qualified: false,
			testOnlyExtension: enabled
				? (model) => {
						const pins = extensionEvidence(model);
						return withdrawn ? { ...pins, catalog: "withdrawn" } : pins;
					}
				: undefined,
		},
	);
	queues.push(files);
	return files.extension;
}
async function stage(model: ExtensionModel) {
	const prepare = await createStreamedMp4Preparation(db, scratch, { extension: model });
	const bytes = m2Clip();
	return prepare(
		new Request("https://studio.test/", {
			method: "POST",
			headers: { "content-length": String(bytes.length) },
			body: new Uint8Array(bytes),
		}),
		(media, stop) => stages.put({ ...scope, draft }, media, { ...stop, generation: 1 }),
		() => {},
	);
}
async function review(
	api: FileQueue["extension"],
	file: Mp4StageDescriptor,
	model: ExtensionModel,
) {
	const result = await api.review(scope, request(file, model));
	if (!("batch" in result) || !result.batch) throw Error(JSON.stringify(result));
	const { terms } = result.batch;
	const accepted = {
		...scope,
		batch: { ...scope.batch, terms, acceptUploadCost: terms.requiresUploadConsent },
	};
	const click = {
		...request(result.files[0].stage, model),
		token: result.token,
		acceptTerms: true,
		acceptUnknown: true,
	};
	return { result, accepted, click, send: () => api.submit(accepted, click) };
}
async function unsent() {
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
}
async function claimed(send: () => ReturnType<FileQueue["extension"]["submit"]>) {
	const [a, b] = await Promise.all([send(), send()]);
	if (!("jobId" in a)) throw Error(JSON.stringify(a));
	expect(b).toEqual(a);
	const job = await scheduled.promise;
	scheduled = Promise.withResolvers<ImageJob>();
	expect(job.id).toBe(a.jobId);
	return job;
}

for (const model of models) {
	test(`${model} claims once, reuses only the assigned upload and tracks distinct sealed siblings`, async () => {
		if (model === models[1]) await mediaCleaning(db).set(false, 0);
		const api = await queue();
		const file = await stage(model);
		time++;
		const first = await review(api, file, model);
		expect(first.result.files[0].stage.deadline).toBeGreaterThan(file.deadline);
		expect(first.result.quote).toEqual({
			status: "unknown",
			reason: "token-usage-unknown",
			maxAttempts: 1,
		});
		expect(first.result.uploadDisclosure.join(" ")).toContain("Counted source 4 s");
		expect(first.result.batch?.terms.requiresUploadConsent).toBeTrue();
		await unsent();
		const a = await claimed(first.send);
		expect(a).toMatchObject({
			operation: "video-extension",
			model,
			state: "waiting",
			file_phase: "edit-recorded",
			task_id: "task-1",
			save_seconds: 30,
		});
		const second = await review(api, file, model);
		expect(second.accepted.batch.terms).toMatchObject({
			batch: first.accepted.batch.terms.batch,
			requiresUploadConsent: false,
			slots: [{ copy: 1, transfer: "share" }],
		});
		const b = await claimed(second.send);
		expect(b.id).not.toBe(a.id);
		expect(b.contract).not.toBe(a.contract);
		const tags = [a, b].map((job) => JSON.parse(job.contract ?? "{}").receiptHostTag);
		for (const tag of tags) expect(tag).toMatch(/^[a-f0-9]{64}$/);
		expect(tags[0]).not.toBe(tags[1]);
		expect(b.task_id).toBe("task-2");
		const sign = await reviewSigner(db);
		for (const job of [a, b]) {
			expect(authenticExtensionClaim(sign, job)).toBeTrue();
			expect(job.business_id).toBe(`siluet-${job.id}`);
			expect(JSON.stringify(job)).not.toMatch(
				/files\.example\.org|private-upload|private-receipt|Counted source|Continue the sunrise/,
			);
			expect(await db.use((tx) => draftAssignments(tx, job.id))).toMatchObject([
				{ file: 1, copy: 1, granted_to: a.id, used: 1 },
			]);
		}
		expect(uploads).toEqual([file.digest]);
		expect(posts).toEqual(
			[a, b].map((job) => ({
				...options,
				model,
				video_operation: "extend",
				aspect_ratio: "adaptive",
				output_format: "mp4",
				return_last_frame: false,
				disable_nsfw: false,
				video_with_roles: [{ role: "reference_video", url: source }],
				client_business_id: job.business_id,
			})),
		);
		expect(calls).toEqual([upload, submit, submit]);
		const directory = db.directory;
		await stop();
		await open(directory, openExtensionFixture);
		time += inventoryFreshMs;
		withdrawn = true;
		const restarted = await queue();
		expect(await restarted.submit(first.accepted, first.click)).toEqual({ jobId: a.id });
		expect(await restarted.submit(second.accepted, second.click)).toEqual({ jobId: b.id });
		expect(await restarted.submit(second.accepted, first.click)).toHaveProperty("error");
		expect(calls).toEqual([upload, submit, submit]);
		const reads: string[] = [];
		const tracking = createJobTracking(db, providerStore(db), {
			now,
			scheduleRead: () => () => {},
			fetch: async (url) => {
				reads.push(url);
				return Response.json({
					object: "generation.task",
					id: a.task_id,
					model,
					client_business_id: a.business_id,
					status: "in_progress",
				});
			},
		});
		try {
			await tracking.refresh(a.id);
			expect(reads).toEqual([`${submit}/task-1`]);
			expect((await imageJobStore(db).get(a.id))?.state).toBe("running");
		} finally {
			await tracking.close();
		}
	});

	test(`${model} rejects absent video access at Review and withdrawal at first claim`, async () => {
		const api = await queue();
		const file = await stage(model);
		const first = await review(api, file, model);
		await list(models, 2, time, "image");
		await list([`${model}-other`]);
		expect(await first.send()).toHaveProperty("error");
		expect(await api.review(scope, request(file, model))).toHaveProperty("error");
		await list(models, 3);
		withdrawn = true;
		expect(await first.send()).toHaveProperty("error");
		expect(await api.review(scope, request(file, model))).toHaveProperty("error");
		await unsent();
	});
}

async function stageHttp(headers: Record<string, string>, enabled = false, bytes = m2Clip()) {
	const prepareLocalMp4 = await createStreamedMp4Preparation(
		db,
		scratch,
		enabled ? { extension: "header" } : {},
	);
	const request = new Request(`https://studio.test/video/files/${draft}/video`, {
		method: "POST",
		headers: {
			"content-length": String(bytes.length),
			"content-type": "application/octet-stream",
			[stageGenerationHeader]: "1",
			...headers,
		},
		body: new Uint8Array(bytes),
	});
	const response = await stageFile(
		{
			request,
			params: { draft },
			locals: {
				session: { username: scope.owner, digest: scope.session },
				studio: { stages, prepareLocalMp4, access: { live: async () => scope.owner } },
			},
		} as unknown as RequestEvent,
		"video",
	);
	return { response, request };
}

function actionHttp(action: "review" | "submit", body: unknown, enabled?: boolean) {
	const event = {
		request: new Request("https://studio.test/", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: typeof body === "string" ? body : JSON.stringify(body),
		}),
		locals: {
			session: { username: scope.owner, digest: scope.session },
			studio: { files: queues[0], videoQueue: { observe: async () => undefined } },
		},
	} as unknown as RequestEvent;
	return fileAction(event, action, "video", enabled);
}

function pendingReview(model: ExtensionModel, duration: number | null = null) {
	return {
		...extensionRequest(model),
		draft: { ...options, duration, frames: [{ kind: "pending", draft, generation: 1 }] },
		batch: scope.batch,
	};
}

test.each(models)(
	"offline %s signs Review when ready and requires a fresh measured Review",
	async (model) => {
		await queue();
		if (model === models[1]) await mediaCleaning(db).set(false, 0);
		const body = pendingReview(model);
		expect((await actionHttp("review", body)).status).toBe(400);
		const response = await actionHttp("review", body, true);
		expect(response.status).toBe(200);
		const provisional = await response.json();
		expect(provisional).toMatchObject({
			provisional: true,
			deadline: time + 15 * 60_000,
			unresolved: ["video properties", "total length"],
			batch: { terms: { revision: scope.batch.revision, requiresUploadConsent: true } },
			files: [],
			uploadEndpoint: upload,
		});
		expect(JSON.stringify(provisional)).not.toMatch(
			/Counted source|Selected total|Minimum total|Continue the sunrise|duration|handle|digest|acceptance|acceptTerms|acceptUnknown|preview/,
		);
		const { token } = provisional;
		const [prefix, payload, signature] = token.split(".");
		const sign = await reviewSigner(db);
		expect(prefix).toBe("pending1");
		expect(signature).toBe(sign("pending-review-v1", scope.owner, scope.session, payload));
		const proof = JSON.parse(Buffer.from(payload, "base64url").toString());
		expect(proof).toMatchObject({
			unresolved: provisional.unresolved,
			deadline: provisional.deadline,
			bindings: [`p${sign("pending", 0, draft, 1)}`],
		});
		for (const total of [4, 30]) {
			const replaced = await actionHttp("review", pendingReview(model, total), true);
			expect(replaced.status).toBe(200);
			const next = await replaced.json();
			expect(next.unresolved).toEqual(provisional.unresolved);
			const replacement = JSON.parse(Buffer.from(next.token.split(".")[1], "base64url").toString());
			expect(replacement.digests.request).not.toBe(proof.digests.request);
		}
		const file = await stage(model);
		const measured = request(file, model);
		for (const duration of [null, 4]) {
			const input = { ...measured, draft: { ...measured.draft, duration }, batch: scope.batch };
			expect((await actionHttp("review", input, true)).status).toBe(duration === null ? 400 : 409);
		}
		const final = await actionHttp("review", { ...measured, batch: scope.batch }, true);
		expect(final.status).toBe(200);
		const result = await final.json();
		expect(result.preview.duration).toBe(5);
		expect(result.requiresConsent).toBeTrue();
		const click = {
			...request(result.files[0].stage, model),
			batch: { ...scope.batch, terms: result.batch.terms, acceptUploadCost: true },
			acceptTerms: true,
			acceptUnknown: true,
			token: result.token,
		};
		for (const delta of [{ token }, { whenReady: token }, { draft: body.draft, token }])
			expect((await actionHttp("submit", { ...click, ...delta }, true)).status).toBe(400);
		await unsent();
		const approved = await actionHttp("submit", click, true);
		expect(approved.status).toBe(200);
		expect(await approved.json()).toEqual({ jobId: (await scheduled.promise).id });
		const renewed = await actionHttp("review", pendingReview(model, options.duration), true);
		expect((await renewed.json()).unresolved).toContain("existing batch");
		expect(calls).toEqual([upload, submit]);
	},
);

test("pending extension refuses invalid drafts, stale access, withdrawn evidence and ended sessions", async () => {
	await queue();
	const body = pendingReview(models[0]);
	const [slot] = body.draft.frames;
	const review = (input: unknown = body) => actionHttp("review", input, true);
	for (const delta of [
		...[undefined, -1, 3, 5.5, 31, "5"].map((duration) => ({ duration })),
		{ frames: [{ ...slot, generation: 0 }] },
		{ frames: [{ ...slot, url: source }] },
		{ frames: [slot, slot] },
		{ prompt: "" },
		{ resolution: "1080p" },
		{ extra: 1 },
	])
		expect((await review({ ...body, draft: { ...body.draft, ...delta } })).status).toBe(400);
	for (const delta of [
		{ batch: undefined },
		{ acceptTerms: true },
		{ acceptUnknown: true },
		{ ratioChosen: true },
		{ token: "pending" },
		{ whenReady: "pending" },
	])
		expect((await review({ ...body, ...delta })).status).toBe(400);
	await list([models[1]]);
	expect((await review()).status).toBe(409);
	await list(models, 3, time - inventoryFreshMs);
	expect((await review()).status).toBe(409);
	await list(models, 4);
	withdrawn = true;
	expect((await review()).status).toBe(409);
	withdrawn = false;
	expect((await review()).status).toBe(200);
	await revokeSession(db, scope.session);
	expect((await review()).status).toBe(409);
	await unsent();
});

test.each(models)(
	"ordinary HTTP refuses %s staging and even a valid offline Review",
	async (model) => {
		const refused = await stageHttp({ "x-siluet-extension-mp4": model });
		expect(refused.response.status).toBe(422);
		expect(refused.request.bodyUsed).toBeFalse();
		const file = await stage(model);
		const api = await queue();
		const { accepted, click } = await review(api, file, model);
		expect(
			(await actionHttp("review", { ...request(file, model), batch: scope.batch })).status,
		).toBe(400);
		expect((await actionHttp("submit", { ...click, batch: accepted.batch })).status).toBe(400);
		await unsent();
	},
);

test.each(models)(
	"guarded %s Review waits for explicit video access before signing",
	async (model) => {
		const store = providerStore(db);
		// The old key listed both editions. Connect records only an image snapshot for the new key.
		expect(await store.save("toapis", "replacement", time, false, 1, false, models)).toBeTrue();
		await queue();
		const file = await stage(model);
		const body = { ...request(file, model), batch: scope.batch };
		const review = () => actionHttp("review", body, true);
		const blocked = async (state: string, text: RegExp) => {
			time++;
			for (const request of [body, pendingReview(model)]) {
				const response = await actionHttp("review", request, true);
				expect(response.status).toBe(409);
				expect(await response.json()).toEqual({
					error: "access",
					access: { state, queues: false, text: expect.stringMatching(text) },
				});
			}
			await unsent();
		};
		await blocked("unchecked", /Check ToAPIs model access/);
		const reads: string[] = [];
		const inventory = createInventory(db, store, {
			now,
			read: async (url) => {
				reads.push(url);
				if (reads.length === 1) return new Response(null, { status: 403 });
				const id = reads.length === 2 ? models.find((other) => other !== model) : model;
				return Response.json({ success: true, object: "list", data: [{ id }] });
			},
		});
		await inventory.check("video");
		await blocked("failed", /key refused/);
		await inventory.check("video");
		await blocked("absent", new RegExp(`did not list ${model} for this key`));
		await inventory.check("video");
		const response = await review();
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			access: { state: "listed", queues: true },
			token: expect.any(String),
		});
		expect(reads).toEqual(Array(3).fill(`${toapisOrigin}/v1/models?type=video`));
		await unsent();
		await store.remove("toapis");
		await blocked("disconnected", /Connect a readable ToAPIs model key/);
	},
);

test("extension HTTP rejects unknown and mixed profiles before receiving bytes", async () => {
	const invalid: Record<string, string>[] = [
		{ [extensionHeader]: "" },
		{ [extensionHeader]: "1" },
		{ [extensionHeader]: models.join(", ") },
		{ [extensionHeader]: models[0], [flashMp4ProfileHeader]: "1" },
		{ [extensionHeader]: models[1], [miniMp4ProfileHeader]: "1" },
	];
	for (const headers of invalid) {
		const { response, request } = await stageHttp(headers, true);
		expect(response.status).toBe(422);
		expect(request.bodyUsed).toBeFalse();
	}
	const mixed = await stageHttp(
		{ [extensionHeader]: models[0], [qwenWebpProfileHeader]: "1" },
		true,
	);
	expect(mixed.response.status).toBe(400);
	expect(mixed.request.bodyUsed).toBeFalse();
	expect(scratch.used).toBe(0);
});

test.each(models)(
	"offline HTTP keeps playback separate from the counted %s source",
	async (model) => {
		const { response } = await stageHttp({ [extensionHeader]: model }, true, trimmedLowRateClip());
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			mp4: {
				duration: 2,
				audio: "aac-lc",
				extension: { model, counted: { numerator: "15", denominator: "1", longer: true } },
			},
		});
	},
);

test("extension HTTP rejects fractions that round to a permitted integer", async () => {
	await queue();
	const model = "seedance-2-5";
	const { response } = await stageHttp({ [extensionHeader]: model }, true);
	const { stage } = await response.json();
	const body = JSON.stringify({ ...request(stage, model), batch: scope.batch });
	for (const [key, original, fraction] of [
		["duration", "5", "5.0000000000000001"],
		["seed", "0", "1e-500"],
		["count", "1", "1.00000000000000001"],
	] as const) {
		const raw = body.replace(`"${key}":${original}`, `"${key}":${fraction}`);
		expect(raw).not.toBe(body);
		expect((await actionHttp("review", raw, true)).status).toBe(400);
	}
	expect(
		(await actionHttp("review", body.replace('"duration":5', '"duration":50e-1'), true)).status,
	).toBe(200);
	await unsent();
});

test.each(models)(
	"offline HTTP stages, reviews and queues only the numbered %s extension",
	async (model) => {
		await queue();
		const { response } = await stageHttp({ [extensionHeader]: model }, true);
		expect(response.status).toBe(200);
		const { stage, mp4 } = await response.json();
		expect(mp4).toEqual({
			duration: 4,
			width: 854,
			height: 480,
			codec: "avc1",
			audio: "aac-lc",
			extension: {
				profile: "extension-mp4-avc1-optional-aac-lc-v1",
				model,
				counted: { numerator: "4", denominator: "1" },
				displayRatio: { numerator: "427", denominator: "240" },
			},
		});
		const input = request(stage, model);
		expect((await actionHttp("review", input, true)).status).toBe(400);
		const reviewBody = { ...input, batch: scope.batch };
		const reviewed = await actionHttp("review", reviewBody, true);
		expect(reviewed.status).toBe(200);
		const { token, batch, files, preview } = await reviewed.json();
		expect(preview).toMatchObject({ model, video_operation: "extend", duration: 5 });
		await unsent();
		const click = {
			...request(files[0].stage, model),
			batch: { ...scope.batch, terms: batch.terms, acceptUploadCost: true },
			acceptTerms: true,
			acceptUnknown: true,
			token,
		};
		expect((await actionHttp("submit", { ...click, whenReady: "pending" }, true)).status).toBe(400);
		const queued = await actionHttp("submit", click, true);
		expect(queued.status).toBe(200);
		expect(await queued.json()).toEqual({ jobId: (await scheduled.promise).id });
		expect(calls).toEqual([upload, submit]);
		expect(posts).toMatchObject([{ model, video_operation: "extend" }]);
	},
);

test("no extension without test injection, numbered final Review and all three consents", async () => {
	const file = await stage(models[0]);
	const input = request(file, models[0]);
	const off = await queue(false);
	const noTransport = await queue(true, undefined, false);
	expect(await noTransport.review(scope, input)).toHaveProperty("error");
	expect(parseLocalMp4(input, "review")).toBeNull();
	expect(await off.review(scope, input)).toHaveProperty("error");
	const api = await queue();
	const { accepted, click } = await review(api, file, models[0]);
	expect(await off.submit(accepted, click)).toHaveProperty("error");
	const pending = { handles: new Set([file.handle]), ratioChosen: false, unresolved: [] };
	expect(await api.review({ ...scope, pending }, input)).toHaveProperty("error");
	expect(await api.submit({ ...accepted, pending }, click)).toHaveProperty("error");
	expect(await api.review({ ...scope, whenReady: "pending" }, input)).toHaveProperty("error");
	expect(await api.submit({ ...accepted, whenReady: "pending" }, click)).toHaveProperty("error");
	expect(
		await api.submit({ ...accepted, batch: { ...accepted.batch, acceptUploadCost: false } }, click),
	).toHaveProperty("error");
	expect(
		await api.submit(
			{ ...accepted, batch: { ...accepted.batch, attachments: [crypto.randomUUID()] } },
			click,
		),
	).toHaveProperty("error");
	for (const body of [
		{ ...click, acceptUnknown: false },
		{ ...click, acceptTerms: false },
		{ ...click, draft: { ...click.draft, duration: 6 } },
		{ ...click, token: click.token.slice(0, -1) + (click.token.endsWith("a") ? "b" : "a") },
	]) {
		expect(await api.submit(accepted, body)).toHaveProperty("error");
	}
	await unsent();
});

test.each(["digest", "expiry", "cleaning", "session", "key"])(
	"first use rechecks %s without renewing the reviewed deadline",
	async (change) => {
		const api = await queue();
		const file = await stage(models[0]);
		const { send, result } = await review(api, file, models[0]);
		if (change === "digest") {
			const path = join((await scratch.streamed()).directory, file.handle);
			const bytes = await readFile(path);
			bytes[0] ^= 1;
			await writeFile(path, bytes);
		} else if (change === "expiry") {
			time += 100;
			await review(api, file, models[0]);
			time = result.files[0].stage.deadline;
		} else if (change === "cleaning") await mediaCleaning(db).set(false, 0);
		else if (change === "key")
			await providerStore(db).save("toapis", "replacement", time, false, 1);
		else await revokeSession(db, scope.session);
		expect(await send()).toHaveProperty("error");
		await unsent();
	},
);

test("expiry during the last draft write rolls back the claim and grant", async () => {
	await list(models, 2, time - inventoryFreshMs + 1);
	const api = await queue(true, () => {
		time++;
	});
	const { send } = await review(api, await stage(models[1]), models[1]);
	expect(await send()).toHaveProperty("error");
	await unsent();
});

test.each(["evidence", "stage"])(
	"a change to the %s during the draft write rolls back every reservation",
	async (change) => {
		const file = await stage(models[0]);
		const path = join((await scratch.streamed()).directory, file.handle);
		const api = await queue(true, () => {
			if (change === "evidence") withdrawn = true;
			else writeFileSync(path, new Uint8Array(file.size));
		});
		const { send } = await review(api, file, models[0]);
		expect(await send()).toHaveProperty("error");
		await unsent();
	},
);

test("Review cannot outlive its listing during batch issuance", async () => {
	const file = await stage(models[0]);
	const api = await queue();
	await list(models, 2, time - inventoryFreshMs + 1);
	const issue = batches.review;
	batches.review = (...args) => {
		time++;
		return issue(...args);
	};
	const expired = { error: "access", access: { state: "stale", queues: false } };
	expect(await api.review(scope, request(file, models[0]))).toMatchObject(expired);
	// The next Review starts with the expired listing.
	expect(await api.review(scope, request(file, models[0]))).toMatchObject(expired);
	await unsent();
});

test("a lost acknowledgement remains uncertain without a second generation", async () => {
	loseAck = true;
	const api = await queue();
	const { send } = await review(api, await stage(models[1]), models[1]);
	const job = await claimed(send);
	expect(job).toMatchObject({ state: "unknown", task_id: null, file_phase: "edit-unknown" });
	expect(await send()).toEqual({ jobId: job.id });
	expect(calls).toEqual([upload, submit]);
});

test("replay requires the original durable batch and file dispatcher", async () => {
	const api = await queue();
	const { send } = await review(api, await stage(models[1]), models[1]);
	const job = await claimed(send);
	await db.use((tx) => tx.run(sql`UPDATE draft_member SET owner='other' WHERE job_id=${job.id}`));
	expect(await send()).toHaveProperty("error");
	expect(calls).toEqual([upload, submit]);
});

test("a changed acknowledged contract cannot replay or authorize a new sibling", async () => {
	const api = await queue();
	const file = await stage(models[0]);
	const first = await review(api, file, models[0]);
	const job = await claimed(first.send);
	const fresh = await review(api, file, models[0]);
	await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='swapped' WHERE id=${job.id}`));
	expect(await first.send()).toHaveProperty("error");
	expect(await fresh.send()).toHaveProperty("error");
	expect(await imageJobStore(db).list()).toHaveLength(1);
	expect(calls).toEqual([upload, submit]);
});

test.each(["acknowledged", "uncertain"])(
	"a historical %s job can only replay its exact submission",
	async (outcome) => {
		loseAck = outcome === "uncertain";
		let initial: string | null = null;
		const api = await queue(true, undefined, async (url) => {
			if (url === submit) initial = (await imageJobStore(db).list())[0].contract;
			return transport;
		});
		const file = await stage(models[0]);
		const first = await review(api, file, models[0]);
		const job = await claimed(first.send);
		const fresh = await review(api, file, models[0]);
		await db.use((c) =>
			c.transaction(async (tx) => {
				if (!initial) throw Error("No pre-handoff claim");
				const historical = job.task_id ? await bindOriginalTask(tx, initial, job.task_id) : initial;
				await tx.run(sql`UPDATE image_job SET contract=${historical} WHERE id=${job.id}`);
			}),
		);
		expect(await first.send()).toEqual({ jobId: job.id });
		expect(await fresh.send()).toHaveProperty("error");
		expect(await imageJobStore(db).list()).toHaveLength(1);
		expect(calls).toEqual([upload, submit]);
	},
);

test.each(models)(
	"%s replays the prior signed submission with or without a receipt proof",
	async (model) => {
		const api = await queue();
		const first = await review(api, await stage(model), model);
		const job = await claimed(first.send);
		const sign = await reviewSigner(db);
		await stop();
		await open(db.directory, openExtensionFixture);
		time += inventoryFreshMs;
		withdrawn = true;
		const restarted = await queue();
		for (const host of ["files.example.org", undefined]) {
			const contract = previousExtension(sign, model, job, { host, task: job.task_id });
			await db.use((tx) =>
				tx.run(sql`UPDATE image_job SET contract=${contract} WHERE id=${job.id}`),
			);
			expect(await restarted.submit(first.accepted, first.click)).toEqual({ jobId: job.id });
			expect(authenticExtensionClaim(sign, { ...job, contract })).toBe(!!host);
			await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='swapped' WHERE id=${job.id}`));
			expect(await restarted.submit(first.accepted, first.click)).toHaveProperty("error");
			await db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id=${job.task_id} WHERE id=${job.id}`),
			);
		}
		expect(calls).toEqual([upload, submit]);
	},
);

test("the sealed receipt excludes canonical host spellings without resolving them", async () => {
	const id = crypto.randomUUID();
	await db.use((c) => c.transaction((tx) => insertExtension(tx, id, "fixture", models[0], time)));
	const pending = await imageJobStore(db).get(id);
	if (!pending) throw Error("Missing extension");
	const sign = await reviewSigner(db);
	expect(sealExtensionReceipt(sign, pending, "https://.../")).toBeUndefined();
	for (const [source, other] of [
		["Bücher.example.", "xn--bcher-kva.example.."],
		["93.184.216.34", "0x5db8d822..."],
		["[::ffff:5db8:d822]", "93.184.216.34"],
		["[2001:4860:0:0::8888]", "[2001:4860::8888]"],
	]) {
		const contract = sealExtensionReceipt(sign, pending, `https://${source}/assigned`);
		if (!contract) throw Error("Missing receipt tag");
		const sent = { ...pending, contract, file_phase: "edit-unknown", state: "unknown" } as const;
		const distinct = extensionDistinctOutput(sent, sign);
		expect(distinct?.(`http://${other}:81/another?signed#fragment`)).toBeFalse();
		expect(distinct?.("https://cdn.example/result")).toBeTrue();
		expect(
			sealExtensionReceipt(sign, { ...pending, contract }, "https://other.example/"),
		).toBeUndefined();
	}
});

test("losing the Review signer after a grant prevents upload", async () => {
	const api = await queue(true, undefined, async () => {
		await db.use((c) => c.run(sql`DELETE FROM image_review_key`));
		return transport;
	});
	const first = await review(api, await stage(models[0]), models[0]);
	const id = await released(first.send);
	expect(await imageJobStore(db).get(id)).toMatchObject({ state: "rejected", task_id: null });
	expect(calls).toEqual([]);
});

async function released(send: () => ReturnType<FileQueue["extension"]["submit"]>) {
	const result = await send();
	if (!("jobId" in result)) throw Error(JSON.stringify(result));
	const { jobId } = result;
	for (let i = 0; i < 500; i++) {
		const done = await db.use((tx) =>
			tx.get(sql`SELECT 1 FROM draft_member WHERE job_id=${jobId} AND live=0`),
		);
		if (done) return jobId;
		await Bun.sleep(2);
	}
	throw Error("Dispatcher did not release the claim");
}

test.each([
	["binding", sql`binding=binding || 'other'`],
	["consent", sql`accepted_unknown=0`],
	["quote", sql`quote='{}'`],
	["terms", sql`video_terms='[]'`],
	["Save limit", sql`save_seconds=15`],
] as const)("changing %s during model pin prevents handoff", async (_, change) => {
	const api = await queue(true, undefined, async (url) => {
		if (url === submit) await db.use((tx) => tx.run(sql`UPDATE image_job SET ${change}`));
		return transport;
	});
	const { send } = await review(api, await stage(models[0]), models[0]);
	const id = await released(send);
	expect(calls).toEqual([upload]);
	expect(await imageJobStore(db).get(id)).toMatchObject({ state: "rejected", task_id: null });
	expect(await db.use((tx) => draftAssignments(tx, id))).toMatchObject([{ used: 0 }]);
});

test("an extension upload initiator keeps the captured key through model pin", async () => {
	const authorizations: (string | null)[] = [];
	const api = await queue(true, undefined, async (url) => {
		if (url !== submit) return transport;
		await providerStore(db).save("toapis", "replacement", time, false, 1);
		return async (url, init) => {
			authorizations.push(new Headers(init.headers).get("authorization"));
			return transport(url, init);
		};
	});
	const { send } = await review(api, await stage(models[0]), models[0]);
	const id = await released(send);
	expect(await providerStore(db).revision("toapis")).toBe(2);
	expect(authorizations).toEqual(["Bearer fixture"]);
	expect(await imageJobStore(db).get(id)).toMatchObject({ revision: 1, task_id: "task-1" });
	expect(calls).toEqual([upload, submit]);
});

test("a refused acknowledgement allows business lookup only after restoring the original claim", async () => {
	const model = models[1];
	const api = await queue(true, undefined, async () => async (url, init) => {
		const reply = await transport(url, init);
		if (url === submit) await db.use((tx) => tx.run(sql`UPDATE image_job SET accepted_unknown=0`));
		return reply;
	});
	const { send } = await review(api, await stage(model), model);
	const id = await released(send);
	const jobs = imageJobStore(db);
	expect(await jobs.get(id)).toMatchObject({
		state: "unknown",
		file_phase: "edit-unknown",
		task_id: null,
	});
	const business = `siluet-${id}`;
	expect(posts).toMatchObject([{ client_business_id: business }]);
	const reads: string[] = [];
	const tracking = createJobTracking(db, providerStore(db), {
		now,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			reads.push(`${init.method ?? "GET"} ${url}`);
			return Response.json({
				object: "generation.task",
				model,
				id: "task-1",
				client_business_id: business,
				status: "queued",
			});
		},
	});
	try {
		time += 15_000;
		await tracking.lookup(id);
		expect(reads).toEqual([]);
		await db.use((tx) => tx.run(sql`UPDATE image_job SET accepted_unknown=1 WHERE id=${id}`));
		expect(await send()).toEqual({ jobId: id });
		time += 15_000;
		await tracking.lookup(id);
		expect(reads).toEqual([`GET ${submit}/${business}`]);
		expect(await jobs.get(id)).toMatchObject({
			state: "waiting",
			file_phase: "edit-recorded",
			task_id: "task-1",
		});
		expect(await send()).toEqual({ jobId: id });
		expect(calls).toEqual([upload, submit]);
	} finally {
		await tracking.close();
	}
});

test.each([upload, submit])(
	"closing the installation while pinning %s prevents that POST",
	async (endpoint) => {
		const api = await queue(true, undefined, async (url) => {
			if (url === endpoint) runtimeEntry(db).closing.abort();
			return transport;
		});
		const first = await review(api, await stage(models[0]), models[0]);
		const id = await released(first.send);
		expect(await imageJobStore(db).get(id)).toMatchObject({ state: "rejected", task_id: null });
		expect(await first.send()).toEqual({ error: "invalid" });
		expect(calls).toEqual(endpoint === upload ? [] : [upload]);
	},
);

test.each(models)(
	"%s refuses replay, Review and receipt reuse after reopening outside the trial",
	async (model) => {
		const api = await queue();
		const file = await stage(model);
		const first = await review(api, file, model);
		await claimed(first.send);
		const next = await review(api, file, model);
		expect(next.accepted.batch.terms.requiresUploadConsent).toBeFalse();
		runtimeEntry(db).closing.abort();
		expect(await next.send()).toEqual({ error: "invalid" });
		await stop();
		await open(db.directory);
		const disabled = await queue();
		expect(await disabled.submit(first.accepted, first.click)).toEqual({ error: "invalid" });
		expect(await disabled.submit(next.accepted, next.click)).toEqual({ error: "invalid" });
		expect(await disabled.review(scope, request(await stage(model), model))).toEqual({
			error: "invalid",
		});
		expect(await imageJobStore(db).list()).toHaveLength(1);
		expect(calls).toEqual([upload, submit]);
	},
);

test.each(models)(
	"%s recovers each interrupted draft phase locally after the trial closes",
	async (model) => {
		const owner = "fixture-runtime";
		const pending = [
			["reserved", "unsent", "cancelled"],
			["granted", "unsent", "unsent"],
			["uploading", "upload-unknown", "unknown"],
			["retrying", "upload-unknown", "unknown"],
			["stored", "stored", "stored"],
			["editing", "edit-unknown", "stored"],
		] as const;
		const trial = extensionEnabled(db);
		const jobs = pending.map(([phase, expected, outcome]) => ({
			phase,
			expected,
			outcome,
			id: crypto.randomUUID(),
			key: { batch: phase, file: 1, copy: 1 },
		}));
		for (const { phase, id, key } of jobs) {
			await db.use((c) =>
				c.transaction(
					async (tx) => {
						await insertExtension(tx, id, owner, model, time);
						await claimDraftMember(
							tx,
							owner,
							id,
							key.batch,
							[{ position: 1, file: 1, copy: 1, transfer: "first" }],
							now,
							trial,
						);
						if (phase === "reserved") return;
						expect(await grantDraftCopy(tx, owner, key, time, undefined, trial)).toBe(id);
						if (phase === "granted") return;
						const marker = await startDraftUpload(tx, owner, key, time, time, undefined, trial);
						if (!marker) throw Error("Missing upload marker");
						if (phase === "uploading") return;
						expect(
							await endDraftUpload(
								tx,
								owner,
								marker,
								phase === "retrying" ? "retry" : "stored",
								time,
							),
						).toBeTrue();
						if (phase === "editing") {
							expect(await startDraftHandoff(tx, owner, id, time, undefined, trial)).toBeFalse();
							expect(
								await startDraftHandoff(tx, owner, id, time, undefined, trial, source),
							).toBeTrue();
						}
					},
					{ behavior: "immediate" },
				),
			);
		}
		await stop();
		await open(db.directory);
		time += 15_000;
		await db.use((c) =>
			c.transaction(
				async (tx) => {
					for (const { phase, id, key } of jobs) {
						if (phase === "reserved")
							expect(await grantDraftCopy(tx, owner, key, time)).toBeUndefined();
						if (phase === "granted" || phase === "retrying")
							expect(await startDraftUpload(tx, owner, key, time)).toBeUndefined();
						if (phase === "stored")
							expect(await startDraftHandoff(tx, owner, id, time)).toBeFalse();
					}
				},
				{ behavior: "immediate" },
			),
		);
		await fileAttemptStore(db, "restarted").recover(time);
		const tracking = createJobTracking(db, providerStore(db), {
			now,
			scheduleRead: () => {
				calls.push("poll");
				return () => {};
			},
			fetch: transport,
		});
		try {
			await tracking.resume();
			for (const { expected, id, outcome } of jobs) {
				await tracking.lookup(id);
				expect(await imageJobStore(db).get(id)).toMatchObject({
					state: expected.endsWith("unknown") ? "unknown" : "rejected",
					file_phase: expected,
					file_stop: expected === "edit-unknown" ? null : "interrupted",
					task_id: null,
				});
				expect(await db.use((tx) => draftAssignments(tx, id))).toMatchObject([
					{ outcome, used: Number(expected === "edit-unknown") },
				]);
				expect(await tracking.runAgainTarget("video", id)).toBeFalse();
			}
			expect(calls).toEqual([]);
		} finally {
			await tracking.close();
		}
	},
);

describe.each(models)("%s", (model) => {
	test.each(signingKeyChanges)(
		"a signing key %s since Review refuses the claim before its upload",
		async (_, change) => {
			const api = await queue();
			const { send } = await review(api, await stage(model), model);
			await db.use((c) => c.run(change));
			expect(await send()).toMatchObject({ error: "signing-key" });
			await unsent();
		},
	);
});
