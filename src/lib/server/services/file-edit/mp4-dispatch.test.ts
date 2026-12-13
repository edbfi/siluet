import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { seedanceRequest } from "../../../shared/video-studio/seedance";
import { draftAssignments } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { summarizeJob } from "../jobs/summary";
import { createJobTracking } from "../jobs/tracking";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { toapisVideoJobContract } from "../queue/contract";
import { createDraftBatches, type DraftScope } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { createDraftLine } from "./draft-line";
import type { FileDispatch } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";
import { matchesSourceUpload } from "./transfer";
import { frameHandles, frameUploads } from "./video-frames";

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
const receipts: { url: string; expires_at?: string }[] = [];
const streamedValues: number[] = [];
let submission: Response | undefined;
let business: string;
let draft: ResolvedDraft;
let live: FileDispatch;
let batches: ReturnType<typeof createDraftBatches>;
let claims: ReturnType<typeof createDraftClaims>;

async function stageClip(size: number, value: number) {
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
				const block = new Uint8Array(Math.min(size, 1_000_000)).fill(value);
				for (let offset = 0; offset < size; offset += block.length) {
					const bytes = block.subarray(0, size - offset);
					await file.writeFile(bytes);
					hash.update(bytes);
				}
				return hash.digest("hex");
			},
		},
	);
	return {
		kind: "file",
		stage,
		role: "reference_video",
		attachment: "source",
		mode,
		profile: "mp4",
		uploadContract: "mp4",
	} as const;
}

async function setup(
	size = 65_537,
	buffers = 1,
	transport: Parameters<typeof createDraftLine>[5] = {},
) {
	time = Date.now();
	receipts.length = streamedValues.length = 0;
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
	const slot = await stageClip(size, 7);
	const { stage } = slot;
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
				const data = Buffer.from(await new Response(init.body).arrayBuffer());
				const header = data.indexOf("\r\n\r\n");
				expect(data.toString("utf8", 0, header)).toContain(
					'filename="source.mp4"\r\nContent-Type: video/mp4',
				);
				streamedValues.push(data[header + 4]);
				return Response.json({
					success: true,
					data: {
						id: "stored",
						mime_type: stage.mime,
						size: stage.size,
						...(receipts.shift() ?? { url }),
					},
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
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,business_id,contract)
			VALUES (${job},${job},${draft.provider},1,'{}','submitting',${draft.model},${draft.operation},${time},'waiting',${owner},${draft.slots.length},${draft.provider === "toapis" ? job : null},${draft.contract})`);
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

async function reportUnreadable(job: string) {
	time += 5000;
	const reads: string[] = [];
	const tracking = createJobTracking(db, providerStore(db), {
		now,
		commitUnreadable: line.commitUnreadable,
		scheduleRead: () => () => {},
		fetch: async (target) => {
			reads.push(target);
			return Response.json({
				id: `task-${job}`,
				object: "generation.task",
				model: draft.model,
				client_business_id: job,
				status: "failed",
				error: { reason: "reference_media_unreadable" },
			});
		},
	});
	try {
		await tracking.refresh(job);
	} finally {
		await tracking.close();
	}
	expect(reads).toEqual([`https://api.toapis.com/v1/videos/generations/task-${job}`]);
}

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
		await reportUnreadable("edit");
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
			tx.run(sql`UPDATE provider_gate SET submit_after=${time + 10_000} WHERE provider='toapis'`),
		);
		await enqueue("edit", draft, live, scope);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ outcome: "reserved", granted_to: null, attempts: 0 },
		]);
		expect(calls).toEqual([fileUploadRoutes.poyo]);
		time += 10_000;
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

const miniOptions = { ...options, duration: 7, aspect_ratio: "9:16" };
const secondUrl = "https://storage.example.org/second.mp4?sig=private";
const miniBody = (urls: readonly string[]) => ({
	...miniOptions,
	model: miniTextKey.model,
	prompt: "Change the sky",
	return_last_frame: false,
	disable_nsfw: false,
	video_with_roles: urls.map((url) => ({ url, role: "reference_video" as const })),
});

async function mini(order: readonly number[]) {
	await setup();
	const first = draft.slots[0];
	if (first.kind !== "file") throw new Error("Missing first stage");
	const clips = [first];
	for (let i = 1; i <= Math.max(...order); i++)
		clips.push(await stageClip(first.stage.size, 7 + i));
	const slots = order.map((index) => ({ ...clips[index], attachment: String(index) }));
	const key = { ...miniTextKey, operation: "video-reference-to-video" } as const;
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing Mini row");
	draft = {
		...draft,
		...key,
		options: miniOptions,
		slots,
		contract: toapisVideoJobContract(key, row.contract, row.basis, undefined, {
			references: slots.length,
		}),
	};
	const files = slots.map(({ stage }, index) => ({ stage, position: index + 1 }));
	const handles = frameHandles(files);
	if (!handles) throw new Error("Missing Mini file group");
	live = {
		input: { provider: "toapis" },
		slots,
		files,
		uploads: frameUploads(files, handles),
		video: "toapis",
		accepts: (position) => position >= 1 && position <= slots.length,
		build: (urls) => ({ url: toapisVideoSubmitUrl, body: miniBody(urls), business }),
	};
}

test.each([
	{ order: [0], values: [7], urls: [url] },
	{ order: [1, 0], values: [8, 7], urls: [secondUrl, url] },
	{ order: [0, 1, 0], values: [7, 8], urls: [url, secondUrl, url] },
	{
		order: [2, 0, 1],
		values: [9, 7, 8],
		urls: ["https://storage.example.org/third.mp4", url, secondUrl],
	},
])(
	"Mini streams each distinct MP4 once and fills the ordered G11c body for $order",
	async ({ order, values, urls }) => {
		await mini(order);
		receipts.push(...Array.from(new Set(urls), (url) => ({ url })));
		expect(await run("guide")).toMatchObject({ state: "waiting", task_id: "task-guide" });
		expect(streamedValues).toEqual([...values]);
		expect(calls).toEqual([...values.map(() => upload), toapisVideoSubmitUrl]);
		expect(posts).toEqual([{ ...miniBody(urls), client_business_id: "guide" }]);
		expect(stages.buffered).toBe(0);
	},
);

test.each(["fresh", "retired", "other file"])(
	"Mini replaces only the expired MP4 and checks the %s URL",
	async (result) => {
		await mini([0, 1, 0]);
		const deadline = time + 60_000;
		receipts.push({ url }, { url: secondUrl, expires_at: new Date(deadline).toISOString() });
		expect(await run("initial")).toMatchObject({ state: "waiting" });
		const prior = review();
		expect(prior.status).toEqual(["no-expiry", "stored", "no-expiry"]);
		time = deadline;
		const replacement = review();
		expect(replacement).toMatchObject({
			status: ["no-expiry", "replace", "no-expiry"],
			terms: {
				requiresUploadConsent: true,
				slots: [
					{ position: 1, copy: 1, transfer: "share" },
					{ position: 2, copy: 2, transfer: "expired" },
					{ position: 3, copy: 1, transfer: "share" },
				],
			},
		});
		expect(batches.prepare(scope, draft, prior.terms, "stale", true)).toBe("changed");
		expect(batches.prepare(scope, draft, replacement.terms, "no-consent", false)).toBe("changed");
		expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl]);
		const fresh = "https://storage.example.org/new.mp4?sig=fresh";
		receipts.push({
			url:
				result === "fresh"
					? fresh
					: result === "retired"
						? `${secondUrl.replace("storage", "STORAGE")}#new`
						: url,
		});
		const job = await run("replacement");
		expect(streamedValues).toEqual([7, 8, 8]);
		if (result === "fresh") {
			expect(job).toMatchObject({ state: "waiting" });
			expect(posts).toEqual([
				{ ...miniBody([url, secondUrl, url]), client_business_id: "initial" },
				{ ...miniBody([url, fresh, url]), client_business_id: "replacement" },
			]);
			expect(await db.use((tx) => draftAssignments(tx, "replacement"))).toMatchObject([
				{ file: 1, copy: 1, used: 1 },
				{ file: 2, copy: 2, used: 1 },
				{ file: 1, copy: 1, used: 1 },
			]);
		} else {
			expect(job).toMatchObject({ state: "rejected", file_stop: "unusable" });
			expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl, upload]);
			expect(review().status).toEqual(["no-expiry", "replace", "no-expiry"]);
		}
	},
);

test("a confirmed Mini asset refusal cannot identify the failed copy", async () => {
	await mini([0, 1, 0]);
	receipts.push({ url }, { url: secondUrl });
	submission = Response.json({ error: { code: "invalid_private_assets" } }, { status: 400 });
	const job = await run("guide");
	expect(job).toMatchObject({ state: "rejected", rejection: "media-input" });
	if (!job) throw new Error("Missing Mini job");
	expect(summarizeJob(job, true, time).message).toContain("refused the uploaded video references");
	expect(review().status).toEqual(["no-expiry", "no-expiry", "no-expiry"]);
	expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl]);
});

test("Mini requires a reviewed route and at least one file", async () => {
	await mini([0]);
	expect(matchesSourceUpload(live, draft.model, draft.operation)).toBe(false);
	expect(
		matchesSourceUpload(
			{ ...live, slots: [], files: [] },
			draft.model,
			draft.operation,
			draft.route,
		),
	).toBe(false);
});

test.each([
	"role",
	"route",
	"operation",
	"missing repeat",
	"swapped files",
	"mixed sources",
	"too many",
])("Mini refuses %s before the first transfer", async (change) => {
	await mini(change === "too many" ? [0, 1, 0, 1] : [0, 1, 0]);
	if (change === "role") draft.slots[2].role = "first_frame";
	if (change === "route") draft.route = "POST /v1/videos/edits";
	if (change === "operation") draft.operation = "image-reference-to-video";
	if (change === "missing repeat") live = { ...live, files: live.files.slice(0, 2) };
	if (change === "swapped files") {
		const [a, b, c] = live.files;
		live = { ...live, files: [a, { ...b, stage: c.stage }, { ...c, stage: b.stage }] };
	}
	if (change === "mixed sources") {
		const link = { kind: "url", url: secondUrl, role: "reference_video" } as const;
		const slots = [draft.slots[0], link, draft.slots[2]];
		draft = { ...draft, slots };
		live = { ...live, slots, files: [live.files[0], live.files[2]] };
	}
	expect(await run("invalid")).toMatchObject({ state: "rejected", file_stop: "unusable" });
	expect(calls).toEqual([]);
});

test.each(["reordered", "extra media", "wrong duration"])(
	"Mini refuses a filled body with %s at handoff",
	async (change) => {
		await mini([0, 1]);
		receipts.push({ url }, { url: secondUrl });
		if (live.video !== "toapis") throw new Error("Missing Mini dispatch");
		live = {
			...live,
			build: (urls) => ({
				url: toapisVideoSubmitUrl,
				body: {
					...miniBody(change === "reordered" ? [...urls].reverse() : urls),
					...(change === "extra media" && { audio_with_roles: [] }),
					...(change === "wrong duration" && { duration: 10 }),
				},
				business,
			}),
		};
		expect(await run("invalid")).toMatchObject({ state: "rejected", file_stop: "unusable" });
		expect(calls).toEqual([upload, upload]);
	},
);
