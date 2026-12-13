import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { seedanceRequest } from "../../../shared/video-studio/seedance";
import { draftAssignments } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import { createJobTracking } from "../jobs/tracking";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { createDraftBatches, type DraftScope } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { createDraftLine } from "./draft-line";
import type { FileDispatch } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";

const scope = { owner: "owner", session: "session", composer: "studio", revision: 1 };
const owner = "runtime";
const url = "https://storage.example.org/source.mp4?sig=private";
const upload = "https://api.toapis.com/v1/uploads/videos";
const options = { resolution: "720p", generate_audio: false };
let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let line: ReturnType<typeof createDraftLine>;
let time: number;
const now = () => time;
const calls: string[] = [];
const posts: unknown[] = [];
let tamper: boolean;
let submission: Response | undefined;
let business: string;
let draft: ResolvedDraft;
let live: FileDispatch;
let batches: ReturnType<typeof createDraftBatches>;
let claims: ReturnType<typeof createDraftClaims>;

async function setup(
	size = 65_537,
	buffers = 1,
	transport: Parameters<typeof createDraftLine>[5] = {},
) {
	time = 100;
	tamper = false;
	submission = undefined;
	calls.length = posts.length = 0;
	db = await openRuntimeInstallation(await createOwnerDirectory());
	await providerStore(db).save("toapis", "fixture", time, false, 0);
	await providerStore(db).save("poyo", "fixture", time, true, 0);
	const scratch = createScratchPool(db);
	await scratch.reclaim();
	const streamed = await scratch.streamed();
	stages = createStages(await scratch.scope("image"), { streamed, now, buffers });
	batches = createDraftBatches(2, now);
	claims = createDraftClaims(db, stages, owner, batches, now);
	// Synthetic stage after admission. The dispatch buffer cannot hold even one pull.
	const mode = {
		revision: 1,
		rotated: false,
		width: 854,
		height: 480,
		mp4: { duration: 4, width: 854, height: 480, codec: "avc1" as const },
	};
	const stage = await stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			...mode,
			mime: "video/mp4",
			transform: "none",
			size,
			async write(file) {
				const hash = createHash("sha256");
				const block = new Uint8Array(Math.min(size, 1_000_000)).fill(7);
				for (let offset = 0; offset < size; offset += block.length) {
					const bytes = block.subarray(0, size - offset);
					await file.writeFile(bytes);
					hash.update(bytes);
				}
				return hash.digest("hex");
			},
		},
	);
	const slot = {
		kind: "file",
		stage,
		role: "reference_video",
		attachment: "source",
		mode,
		profile: "mp4",
		uploadContract: "mp4",
	} as const;
	draft = {
		...seedanceEditOperation.key,
		credentialRevision: 1,
		contract: null,
		prompt: "Change the sky",
		options,
		cleaning: { enabled: true, revision: 1 },
		slots: [slot],
	};
	live = {
		input: { provider: "toapis" },
		slots: [slot],
		files: [{ position: 1, stage }],
		video: "toapis",
		accepts: (position) => position === 1,
		build: ([source]) => {
			const request = seedanceRequest(
				seedanceEditOperation,
				{ ...options, frames: [{ role: "reference_video", url: source }] },
				draft.prompt,
			);
			return request && { url: toapisVideoSubmitUrl, body: request.body, business };
		},
	};
	const path = join(streamed.directory, stage.handle);
	line = createDraftLine(db, owner, batches, claims, () => {}, {
		now,
		pin: async (endpoint) => async (target, init) => {
			calls.push(target);
			if (endpoint !== target) throw new Error("Wrong pin");
			if (target === upload) {
				if (tamper) await writeFile(path, new Uint8Array(size));
				await new Response(init.body).bytes();
				return Response.json({
					success: true,
					data: { id: "stored", url, mime_type: stage.mime, size: stage.size },
				});
			}
			posts.push(JSON.parse(String(init.body)));
			return (
				submission ??
				Response.json({
					id: `task-${business}`,
					object: "generation.task",
					model: draft.model,
					client_business_id: business,
				})
			);
		},
		...transport,
	});
	return path;
}

afterEach(async () => {
	await line?.close();
	await stages?.close();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

function review(draftToReview = draft, context = scope) {
	const plan = batches.review(context, draftToReview);
	if (typeof plan === "string") throw new Error(plan);
	return plan;
}

async function enqueue(job: string, draft: ResolvedDraft, live: FileDispatch, scope: DraftScope) {
	if (draft.provider === "toapis") business = job;
	const { terms } = review(draft, scope);
	const claimed = await claims.claim(
		{ scope, draft, terms, job, binding: job, acceptUploadCost: true },
		async (tx) => {
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,business_id)
			VALUES (${job},${job},${draft.provider},1,'{}','submitting',${draft.model},${draft.operation},${time},'waiting',${owner},1,${draft.provider === "toapis" ? job : null})`);
			return true;
		},
	);
	expect(claimed).toHaveProperty("position");
	await line.add({
		job,
		batch: terms.batch,
		key: "fixture",
		draft,
		live,
		fingerprint: draftIdentity(draft).fingerprint,
	});
}

async function run(job: string) {
	await enqueue(job, draft, live, scope);
	return settled(job);
}

async function settled(job: string) {
	for (let i = 0; i < 500; i++) {
		if (
			!(await db.use((tx) =>
				tx.get(sql`SELECT 1 FROM draft_member WHERE live=1 AND job_id=${job}`),
			))
		)
			return imageJobStore(db).get(job);
		await Bun.sleep(2);
	}
	throw new Error("Dispatch did not settle");
}

test.each(["wrong role", "wrong model", "wrong source", "wrong kind"])(
	"an MP4 with the %s cannot reach the edit",
	async (change) => {
		await setup();
		if (change === "wrong role") draft.slots[0].role = "reference_audio";
		if (change === "wrong model") draft.model = "seedance-2-5-flash";
		if (change === "wrong kind") {
			draft.operation = "multimodal-reference-to-video";
			draft.model = "seedance-2-mini";
			const stage = { ...live.files[0].stage, mime: "audio/wav", transform: "none" } as const;
			live = { ...live, files: [{ position: 1, stage }] };
		}
		if (change === "wrong source" && live.video === "toapis") {
			const build = live.build;
			live = { ...live, build: () => build(["https://example.org/another.mp4"]) };
		}
		expect(await run("edit")).toMatchObject({ state: "rejected", file_stop: "unusable" });
		expect(calls).toEqual(change === "wrong source" ? [upload] : []);
	},
);

test.each([400, 503])(
	"a %i edit response leaves the MP4 eligible without resubmitting",
	async (status) => {
		await setup();
		submission = Response.json({ error: { code: "invalid_private_assets" } }, { status });
		expect(await run("edit")).toMatchObject(
			status === 400 ? { state: "rejected", rejection: "media-input" } : { state: "unknown" },
		);
		await line.wake();
		expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
		expect(review().status).toEqual(["no-expiry"]);
	},
);

test.each(["intact", "changed"])(
	"a verified unreadable source needs a fresh grant for its %s replacement",
	async (condition) => {
		await setup();
		expect(await run("edit")).toMatchObject({ state: "waiting", task_id: "task-edit" });
		expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
		expect(posts).toMatchObject([
			{
				client_business_id: "edit",
				duration: -1,
				video_with_roles: [{ role: "reference_video", url }],
			},
		]);
		expect(review().status).toEqual(["no-expiry"]);
		time += 5000;
		const reads: string[] = [];
		const tracking = createJobTracking(db, providerStore(db), {
			now,
			commitUnreadable: line.commitUnreadable,
			scheduleRead: () => () => {},
			fetch: async (target) => {
				reads.push(target);
				return Response.json({
					id: "task-edit",
					object: "generation.task",
					model: draft.model,
					client_business_id: "edit",
					status: "failed",
					error: { reason: "reference_media_unreadable" },
				});
			},
		});
		try {
			await tracking.refresh("edit");
		} finally {
			await tracking.close();
		}
		expect(reads).toEqual(["https://api.toapis.com/v1/videos/generations/task-edit"]);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ used: 1, copy: 1, retired: "unreadable" },
		]);
		expect(review()).toMatchObject({
			status: ["replace"],
			terms: {
				requiresUploadConsent: true,
				slots: [{ position: 1, copy: 2, transfer: "unreadable" }],
			},
		});
		tamper = condition === "changed";
		const replacement = await run("replacement");
		if (tamper) {
			expect(replacement).toMatchObject({ file_stop: "stage-changed" });
			expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload]);
		} else {
			expect(replacement).toMatchObject({ state: "waiting", task_id: "task-replacement" });
			expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload, toapisVideoSubmitUrl]);
			expect(await db.use((tx) => draftAssignments(tx, "replacement"))).toMatchObject([
				{ used: 1, copy: 2, retired: null },
			]);
		}
		expect(stages.buffered).toBe(0);
	},
);

async function enqueueImage(bytes: Uint8Array<ArrayBuffer>) {
	const mode = { revision: 1, rotated: false, width: 256, height: 256 };
	const stage = await stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			...mode,
			bytes,
			size: bytes.length,
			digest: createHash("sha256").update(bytes).digest("hex"),
			mime: "image/png",
			transform: "none",
		},
	);
	const prompt = "Change the sky";
	const request = parsedRequest(
		orderedBody({ ...createSeedreamDraft("poyo", "edit"), prompt }, [stage]),
	);
	const still: ResolvedDraft = {
		...request.entry.key,
		credentialRevision: 1,
		contract: null,
		prompt,
		options: {},
		cleaning: { enabled: true, revision: 1 },
		slots: [
			{
				kind: "file",
				role: "reference",
				attachment: "image",
				stage,
				mode,
				profile: "still",
				uploadContract: "image",
			},
		],
	};
	await enqueue("image", still, request, { ...scope, composer: "image" });
}

test("a queued 50 MB MP4 streams beside a buffered image and stops if changed between attempts", async () => {
	const bytes = new Uint8Array(32_000);
	const imageStarted = Promise.withResolvers<void>();
	const releaseImage = Promise.withResolvers<void>();
	const chunks: number[] = [];

	const reservations: number[] = [];
	const path = await setup(50_000_000, bytes.length, {
		balance: async () => null,
		pin: async () => {
			return async (target, init) => {
				calls.push(target);
				if (target === fileUploadRoutes.poyo) {
					imageStarted.resolve();
					await releaseImage.promise;
					return Response.json({ success: false, code: 400 }, { status: 400 });
				}
				if (target !== upload || !(init.body instanceof ReadableStream))
					throw Error("Unexpected POST");
				reservations.push(stages.buffered);
				for await (const chunk of init.body) chunks.push(chunk.byteLength);
				return new Response(null, { status: 503 });
			};
		},
		sleep: async (ms) => {
			// The first POST has drained. Change one byte without changing the file size.
			const file = await open(path, "r+");
			try {
				await file.write(new Uint8Array([0]));
			} finally {
				await file.close();
			}
			time += ms;
		},
	});
	try {
		await enqueueImage(bytes);
		await imageStarted.promise;
		expect(stages.buffered).toBe(bytes.length);
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=10000 WHERE provider='toapis'`),
		);
		await enqueue("edit", draft, live, scope);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ outcome: "reserved", granted_to: null, attempts: 0 },
		]);
		expect(calls).toEqual([fileUploadRoutes.poyo]);
		time = 10_000;
		await line.wake();
		expect(await settled("edit")).toMatchObject({ file_stop: "stage-changed" });
		expect(stages.buffered).toBe(bytes.length);
		expect(reservations).toEqual([bytes.length]);
		expect(calls).toEqual([fileUploadRoutes.poyo, upload]);
		const payload = chunks.slice(1, -1); // Exclude the multipart header and trailer.
		expect(payload.reduce((sum, size) => sum + size, 0)).toBe(50_000_000);
		expect(Math.max(...payload)).toBe(65_536);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ granted_to: "edit", attempts: 1, uncertain: 1, used: 0 },
		]);
	} finally {
		releaseImage.resolve();
	}
	await settled("image");
	expect(stages.buffered).toBe(0);
});
