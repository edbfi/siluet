import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { m2Clip } from "../../../../../tests/fixtures/video/m2-mp4";
import type { Mp4StageDescriptor } from "../../../shared/media-staging/descriptor";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import { draftAssignments } from "../../db/draft-batch";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner, revokeSession } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { createJobTracking } from "../jobs/tracking";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { authenticExtensionClaim } from "../queue/contracts/seedance-extension";
import { reviewSigner } from "../queue/review-signature";
import { createDraftBatches } from "./draft-batches";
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
function request(stage: Mp4StageDescriptor, model: ExtensionModel) {
	return {
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-extension",
		},
		draft: { ...options, frames: [{ kind: "file", stage }] },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		acceptTerms: false,
	};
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
async function open(directory: string) {
	db = await openRuntimeInstallation(directory);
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
	await open(await createOwnerDirectory());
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
	if (!("token" in result) || !result.batch) throw Error(JSON.stringify(result));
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
		expect(b.task_id).toBe("task-2");
		const sign = await reviewSigner(db);
		for (const job of [a, b]) {
			expect(authenticExtensionClaim(sign, job)).toBeTrue();
			expect(job.business_id).toBe(`siluet-${job.id}`);
			expect(JSON.stringify(job)).not.toMatch(
				/private-upload|private-receipt|Counted source|Continue the sunrise/,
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
		await open(directory);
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

test("the ordinary HTTP handler refuses extension, even with a valid offline Review", async () => {
	const file = await stage(models[0]);
	const api = await queue();
	const { accepted, click } = await review(api, file, models[0]);
	for (const action of ["review", "submit"] as const) {
		const body =
			action === "review"
				? { ...request(file, models[0]), batch: scope.batch }
				: { ...click, batch: accepted.batch };
		const event = {
			request: new Request("https://studio.test/", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: {
				session: { username: scope.owner, digest: scope.session },
				studio: { files: queues[0], videoQueue: { observe: async () => undefined } },
			},
		} as unknown as RequestEvent;
		expect((await fileAction(event, action, "video")).status).toBe(400);
	}
	await unsent();
});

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
	expect(await api.review(scope, request(file, models[0]))).toHaveProperty("error");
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
