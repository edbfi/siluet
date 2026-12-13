import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StoredEvent } from "../../../shared/diagnostics/event";
import { miniImageAudioKey as key } from "../../../shared/media-catalog/toapis-video-rows";
import type { WavStageDescriptor } from "../../../shared/media-staging/descriptor";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { draftAssignments } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { redactEvent } from "../diagnostics/redaction";
import { createWavPreparation } from "../media-cleanup/preparation";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { fileDispatcher } from "./dispatch";
import { createDraftBatches } from "./draft-batches";
import type { Composer } from "./draft-review";
import { parseMiniWav, wavTransferTerms } from "./mini-wav";
import { projectPending } from "./pending";
import { createFileQueue, type FileQueue, type FileQueueOptions } from "./queue";
import { openTestStages } from "./stages.fixture";

const scope = { owner: "creator", session: "wav-queue-fixture" };
const image = "https://images.example.com/guide.png?sig=img-fixture#image-fragment";
const audio = "https://audio.example.net/guide.wav?sig=wav-fixture#audio-fragment";
const uploadEndpoint = "https://api.toapis.com/v1/uploads/audios";
const submitEndpoint = "https://api.toapis.com/v1/videos/generations";
const taskId = "fixture-wav-task";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const smallWav = () =>
	wave([
		["fmt ", pcmFormat()],
		["data", pcmSamples(16_000)],
	]);
const body = (
	stage: WavStageDescriptor | { kind: "pending"; draft: string; generation: number },
) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: "Use image 1 and follow the rhythm of audio 1.",
		options: { resolution: "720p", duration: 10, aspect_ratio: "16:9", generate_audio: true },
		references: [image, "kind" in stage ? stage : { kind: "file", stage }],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});

function request(value: unknown, action: "review" | "submit") {
	const parsed = parseMiniWav(value, action);
	if (!parsed) throw new Error("Expected a valid local WAV request.");
	return parsed;
}

async function openFixture() {
	const directory = await createOwnerDirectory();
	let now = Date.now();
	const endpoints: string[] = [];
	const uploads: { name: string; size: number; digest: string }[] = [];
	const posts: unknown[] = [];
	const events: StoredEvent[] = [];
	const runtime = crypto.randomUUID();
	const transport: CheckFetch = async (url, init) => {
		endpoints.push(url);
		if (init.method !== "POST") throw new Error("Expected a provider POST.");
		if (url === uploadEndpoint) {
			const form = await new Response(init.body, { headers: init.headers }).formData();
			const file = form.get("file");
			if (!(file instanceof File)) throw new Error("Missing multipart WAV.");
			uploads.push({
				name: file.name,
				size: file.size,
				digest: digest(new Uint8Array(await file.arrayBuffer())),
			});
			return Response.json({
				success: true,
				data: { id: "fixture-wav", url: audio, mime_type: "audio/wav", size: file.size },
			});
		}
		if (url !== submitEndpoint) throw new Error("Unexpected provider endpoint.");
		const post = JSON.parse(String(init.body));
		posts.push(post);
		return Response.json({
			id: posts.length === 1 ? taskId : `${taskId}-${posts.length}`,
			object: "generation.task",
			model: key.model,
			client_business_id: post.client_business_id,
			status: "queued",
		});
	};
	let db = await openRuntimeInstallation(directory);
	await claimOwner(db, scope.owner, scope.session, now);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0, false, []);
	await db.use((tx) =>
		recordSnapshot(tx, {
			origin: "https://api.toapis.com",
			scope: "video",
			revision: 1,
			generation: 1,
			checkedAt: now,
			result: { outcome: "succeeded", models: [key.model] },
		}),
	);
	let batches = createDraftBatches(8, () => now);
	let stages = await openTestStages(db, { now: () => now });
	const queues: FileQueue[] = [];
	async function openQueue({ drafts, ...options }: FileQueueOptions & { drafts?: boolean } = {}) {
		const nonce = crypto.randomUUID();
		const transportOptions: Parameters<typeof fileDispatcher>[3] = {
			now: () => now,
			pin: async () => transport,
			balance: async () => null,
			record: (input) => {
				const { event } = redactEvent(input, { now, runtime, dataDirectory: directory });
				if (event) events.push(event);
			},
			sleep: async (ms) => {
				now += ms;
			},
		};
		const dispatch = drafts
			? { batches, schedule: () => {}, options: transportOptions }
			: fileDispatcher(db, nonce, () => {}, transportOptions);
		const queue = await createFileQueue(db, nonce, stages, providerStore(db).credential, dispatch, {
			now: () => now,
			record: transportOptions.record,
			loadFeeds: async () => ({}),
			...options,
		});
		queues.push(queue);
		return queue.wav;
	}
	async function stop() {
		for (const queue of queues.splice(0)) await queue.close();
		batches.shutdown();
		await stages.close();
		await db.close();
	}
	return {
		get db() {
			return db;
		},
		endpoints,
		uploads,
		posts,
		events,
		openQueue,
		advance(ms: number) {
			now += ms;
		},
		promptSentinel: () => sentinelPrompts(db),
		async restart() {
			await stop();
			db = await openRuntimeInstallation(directory);
			stages = await openTestStages(db, { now: () => now });
			batches = createDraftBatches(8, () => now);
			return openQueue({ localWavQualified: true });
		},
		async close() {
			await stop();
			await rm(directory, { recursive: true, force: true });
		},
		disableCleaning: () => mediaCleaning(db).set(false, 0),
		jobs: () => imageJobStore(db).list(),
		discard: (stage: WavStageDescriptor) => stages.discardDraft({ ...scope, draft: stage.draft }),
		stage(bytes = smallWav(), draft: string = crypto.randomUUID(), generation?: number) {
			return createWavPreparation(db)(
				new Blob([bytes]).stream(),
				new AbortController().signal,
				(media, stop) => stages.put({ ...scope, draft }, media, { ...stop, generation }),
				() => {},
				new Headers({ "content-length": String(bytes.length) }),
			);
		},
		async settled(id: string) {
			for (let attempt = 0; attempt < 400; attempt++) {
				const job = await imageJobStore(db).get(id);
				if (job && job.state !== "submitting") return job;
				await Bun.sleep(5);
			}
			throw new Error("WAV dispatch did not settle.");
		},
	};
}

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
	fixture = await openFixture();
});
afterEach(async () => {
	await fixture?.close();
});

async function reviewFor(queue: FileQueue["wav"], stage: WavStageDescriptor, batch?: Composer) {
	const review = await queue.review({ ...scope, batch }, request(body(stage), "review"));
	if (!("token" in review)) throw new Error(`Missing WAV Review: ${JSON.stringify(review)}`);
	const click = {
		...body(review.files[0].stage),
		token: review.token,
		acceptTerms: true,
		acceptUnknown: true,
	};
	return { review, click };
}

async function expectNoJobOrTransfer() {
	expect(await fixture.jobs()).toEqual([]);
	expect(fixture.endpoints).toEqual([]);
}

test("the released WAV hold refuses Review and Queue with a valid signed request", async () => {
	const stage = await fixture.stage();
	const qualified = await fixture.openQueue({ localWavQualified: true });
	const { click } = await reviewFor(qualified, stage);
	const held = await fixture.openQueue();
	expect(parseMiniWav({ ...body(stage), localWavQualified: true }, "review")).toBeNull();
	expect(parseMiniWav({ ...click, localWavQualified: true }, "submit")).toBeNull();
	expect(await held.review(scope, request(body(stage), "review"))).toEqual({ error: "invalid" });
	expect(await held.submit(scope, request(click, "submit"))).toEqual({ error: "invalid" });
	await expectNoJobOrTransfer();
});

test("WAV Review refuses a prepared file above 15 MB and Queue sends exactly 15,000,000 bytes", async () => {
	const limit = 15_000_000;
	const base = smallWav();
	// RIFF chunks are word-aligned, so two bytes is the next valid file size.
	const original = (size: number) =>
		wave([
			["fmt ", pcmFormat()],
			["data", pcmSamples(16_000)],
			["JUNK", Buffer.alloc(size - base.length - 8, 0x61)],
		]);
	await fixture.disableCleaning();
	const queue = await fixture.openQueue({ localWavQualified: true });
	const over = await fixture.stage(original(limit + 2));
	expect(await queue.review(scope, request(body(over), "review"))).toEqual({
		error: "limit",
		provider: "toapis",
		position: 2,
		limit,
		size: limit + 2,
	});
	await fixture.discard(over);
	await expectNoJobOrTransfer();

	const wav = original(limit);
	const { review, click } = await reviewFor(queue, await fixture.stage(wav));
	expect(review.files[0]).toMatchObject({ position: 2, stage: { size: limit } });
	expect(review.uploadDisclosure.join(" ")).toContain("15,000,000 bytes");
	const queued = await queue.submit(scope, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(`WAV Queue refused: ${JSON.stringify(queued)}`);
	expect(await fixture.settled(queued.jobId)).toMatchObject({ state: "waiting", task_id: taskId });
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
	expect(fixture.uploads).toEqual([{ name: "reference.wav", size: limit, digest: digest(wav) }]);
	expect(fixture.posts).toEqual([
		expect.objectContaining({
			image_with_roles: [{ role: "reference_image", url: image }],
			audio_with_roles: [{ role: "reference_audio", url: audio }],
		}),
	]);
});

test("Mini reuses the same ToAPIs WAV without expiry after 61 minutes and fresh consent", async () => {
	const queue = await fixture.openQueue({ localWavQualified: true, drafts: true });
	const editor = { composer: crypto.randomUUID(), attachments: [crypto.randomUUID()] };
	const draft = crypto.randomUUID();
	const bytes = smallWav();
	async function review(revision: number) {
		const batch = { ...editor, revision };
		const stage = await fixture.stage(bytes, draft, revision);
		const { review, click } = await reviewFor(queue, stage, batch);
		if (!review.batch) throw new Error("Missing WAV batch plan.");
		const { terms } = review.batch;
		const accepted = {
			...scope,
			batch: { ...batch, terms, acceptUploadCost: terms.requiresUploadConsent },
		};
		return { accepted, click, plan: review.batch, stage };
	}
	async function submit({ accepted, click }: Awaited<ReturnType<typeof review>>) {
		const queued = await queue.submit(accepted, request(click, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		expect(await fixture.settled(queued.jobId)).toMatchObject({ state: "waiting" });
		return queued.jobId;
	}
	const first = await review(1);
	expect(first.plan).toMatchObject({
		position: 1,
		status: ["upload"],
		terms: { requiresUploadConsent: true, slots: [{ position: 2, copy: 1, transfer: "first" }] },
	});
	const original = await submit(first);
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);

	fixture.advance(61 * 60_000);
	const expired = request(body(first.stage), "review");
	expect(await queue.review({ ...scope, batch: { ...editor, revision: 1 } }, expired)).toEqual({
		error: "stale",
		positions: [2],
	});
	// The same attachment is being prepared again. Even a usable receipt needs a final Review.
	const pending = { ...scope, batch: { ...editor, revision: 2 } };
	const projected = body({ kind: "pending", draft, generation: 2 });
	expect(projectPending(projected, pending)).toBe(true);
	const provisional = await queue.review(pending, request(projected, "review"));
	if (!("token" in provisional)) throw new Error(JSON.stringify(provisional));
	expect(provisional).toMatchObject({
		provisional: true,
		unresolved: ["audio properties", "existing batch"],
		files: [],
	});
	const second = await review(2);
	expect(second.stage.handle).not.toBe(first.stage.handle);
	expect(second.stage.digest).toBe(first.stage.digest);
	expect(second.click.token).not.toBe(first.click.token);
	expect(second.plan).toMatchObject({
		position: 2,
		status: ["no-expiry"],
		terms: {
			batch: first.plan.terms.batch,
			requiresUploadConsent: false,
			slots: [{ position: 2, copy: 1, transfer: "share" }],
		},
	});
	expect(
		await queue.submit(
			{ ...second.accepted, whenReady: provisional.token },
			request(second.click, "submit"),
		),
	).toMatchObject({
		error: "changed",
		categories: expect.arrayContaining(["disclosure", "batch"]),
	});
	expect(
		await queue.submit(
			second.accepted,
			request({ ...second.click, acceptUnknown: false }, "submit"),
		),
	).toEqual({ error: "invalid" });
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
	const reused = await submit(second);
	expect(reused).not.toBe(original);
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint, submitEndpoint]);
	expect(fixture.uploads).toEqual([
		{ name: "reference.wav", size: bytes.length, digest: digest(bytes) },
	]);
	expect(fixture.events.filter(({ type }) => type === "upload.succeeded")).toMatchObject([
		{ ids: { job: original }, detail: { position: 2, copy: 1, mime: "audio/wav" } },
	]);
	// G11c with the returned WAV URL and each claim's own correlation ID.
	expect(fixture.posts).toEqual(
		[original, reused].map((id) => ({
			duration: 10,
			resolution: "720p",
			aspect_ratio: "16:9",
			generate_audio: true,
			disable_nsfw: false,
			return_last_frame: false,
			model: "seedance-2-mini",
			prompt: "Use image 1 and follow the rhythm of audio 1.",
			image_with_roles: [{ url: image, role: "reference_image" }],
			audio_with_roles: [{ url: audio, role: "reference_audio" }],
			client_business_id: `siluet-${id}`,
		})),
	);
	expect(await fixture.db.use((tx) => draftAssignments(tx, reused))).toMatchObject([
		{
			batch_id: first.plan.terms.batch,
			position: 2,
			copy: 1,
			granted_to: original,
			authorized: 0,
			used: 1,
		},
	]);
});

test("a claimed Mini WAV saves only the prompt and the reviewed non-media fields", async () => {
	const sentinel = fixture.promptSentinel();
	try {
		const queue = await fixture.openQueue({ localWavQualified: true, prompts: sentinel.claims });
		const { click } = await reviewFor(queue, await fixture.stage());
		const queued = await queue.submit(scope, request(click, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		await fixture.settled(queued.jobId);
		const saved = await sentinel.store.read(queued.jobId);
		expect(saved).toMatchObject({ studio: "video", prompt: click.draft.prompt });
		expect(JSON.parse(saved?.draft ?? "null")).toEqual({
			v: 1,
			provider: key.provider,
			model: key.model,
			operation: key.operation,
			options: click.draft.options,
			text: {},
		});
		await sentinel.expectOnlyInPrompts([click.draft.prompt]);
		sentinel.expectQuiet([click.draft.prompt]);
	} finally {
		await sentinel.close();
	}
});

test("a discarded WAV stage reports audio position 2 at Review and Queue", async () => {
	const queue = await fixture.openQueue({ localWavQualified: true });
	const stage = await fixture.stage();
	const { click } = await reviewFor(queue, stage);
	await fixture.discard(stage);

	expect(await queue.review(scope, request(body(stage), "review"))).toEqual({
		error: "stale",
		positions: [2],
	});
	expect(await queue.submit(scope, request(click, "submit"))).toEqual({
		error: "stale",
		positions: [2],
	});
	await expectNoJobOrTransfer();
});

test("WAV Queue requires transfer agreement and unknown-cost consent for the signed Review", async () => {
	const queue = await fixture.openQueue({ localWavQualified: true });
	const { review, click } = await reviewFor(queue, await fixture.stage());
	expect(review.wording.terms).toBe(wavTransferTerms);
	expect(review.requiresConsent).toBe(true);

	const { acceptTerms: _acceptTerms, ...withoutTerms } = click;
	expect(await queue.submit(scope, request(withoutTerms, "submit"))).toEqual({ error: "invalid" });
	expect(await queue.submit(scope, request({ ...click, acceptUnknown: false }, "submit"))).toEqual({
		error: "invalid",
	});
	const revised = await fixture.openQueue({
		localWavQualified: true,
		videoWording: (...args) => ({
			...derivedVideoWording(...args),
			output: "Revised output terms.",
		}),
	});
	expect(await revised.submit(scope, request(click, "submit"))).toEqual({ error: "stale" });
	await expectNoJobOrTransfer();
});

test("an identical accepted WAV Queue replays after restart without another upload or submission", async () => {
	const queue = await fixture.openQueue({ localWavQualified: true });
	const { click } = await reviewFor(queue, await fixture.stage());
	const accepted = request(click, "submit");
	const queued = await queue.submit(scope, accepted);
	if (!("jobId" in queued)) throw new Error(`WAV Queue refused: ${JSON.stringify(queued)}`);
	expect(await fixture.settled(queued.jobId)).toMatchObject({ state: "waiting", task_id: taskId });

	const restarted = await fixture.restart();
	expect(await restarted.submit(scope, accepted)).toEqual(queued);
	const { acceptTerms: _acceptTerms, ...withoutTerms } = click;
	expect(await restarted.submit(scope, request(withoutTerms, "submit"))).toEqual({
		error: "invalid",
	});
	expect(await fixture.jobs()).toHaveLength(1);
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
});
