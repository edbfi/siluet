import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { StoredEvent } from "../../../shared/diagnostics/event";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { miniImageAudioKey as key } from "../../../shared/media-catalog/toapis-video-rows";
import type { WavStageDescriptor } from "../../../shared/media-staging/descriptor";
import { draftAssignments } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { UploadTransportError } from "../../providers/upload-post";
import { readLog } from "../diagnostics/log";
import { createDiagnostics, type Diagnostics } from "../diagnostics/recorder";
import { redactEvent } from "../diagnostics/redaction";
import { createStreamedWavPreparation } from "../media-cleanup/wav-preparation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { signingKeyRefusals } from "../queue/contracts/sealed-input";
import { derivedVideoWording } from "../queue/derived-video/review";
import { fileDispatcher } from "./dispatch";
import { createDraftBatches } from "./draft-batches";
import type { Composer } from "./draft-review";
import { parseMiniWav, wavTransferTerms } from "./mini-wav";
import { projectPending } from "./pending";
import { createFileQueue, type FileQueue, type FileQueueOptions } from "./queue";
import { clickFor, orderedBody, parsedRequest } from "./request.fixture";
import { completeFileJob, expectVideoRecovery, returnedMessage } from "./video-recovery.fixture";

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
	images = [image],
) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: "Use image 1 and follow the rhythm of audio 1.",
		options: { resolution: "720p", duration: 10, aspect_ratio: "16:9", generate_audio: true },
		references: [...images, "kind" in stage ? stage : { kind: "file", stage }],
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
	let afterUpload: (() => Promise<Response>) | undefined;
	const hooks = {
		beforePull: async (_body: BodyInit | null | undefined) => {},
		submission: undefined as Response | undefined,
		beforePin: async (): Promise<unknown> => undefined,
	};
	const endpoints: string[] = [];
	const uploads: { name: string; size: number; digest: string }[] = [];
	const posts: unknown[] = [];
	const events: StoredEvent[] = [];
	let diagnostics: Diagnostics | undefined;
	const runtime = crypto.randomUUID();
	const transport: CheckFetch = async (url, init) => {
		endpoints.push(url);
		if (init.method !== "POST") throw new Error("Expected a provider POST.");
		if (url === uploadEndpoint) {
			await hooks.beforePull(init.body);
			const form = await new Response(init.body, { headers: init.headers }).formData();
			const file = form.get("file");
			if (!(file instanceof File)) throw new Error("Missing multipart WAV.");
			uploads.push({
				name: file.name,
				size: file.size,
				digest: digest(new Uint8Array(await file.arrayBuffer())),
			});
			if (afterUpload) return afterUpload();
			return Response.json({
				success: true,
				data: { id: "fixture-wav", url: audio, mime_type: "audio/wav", size: file.size },
			});
		}
		if (url !== submitEndpoint) throw new Error("Unexpected provider endpoint.");
		const post = JSON.parse(String(init.body));
		posts.push(post);
		if (hooks.submission) return hooks.submission;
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
	async function staging() {
		const scratch = createScratchPool(db);
		await scratch.reclaim();
		return {
			batches: createDraftBatches(8, () => now),
			stages: createStages(await scratch.scope("image"), {
				now: () => now,
				streamed: await scratch.streamed(),
				buffers: 1,
			}),
			prepare: await createStreamedWavPreparation(db, scratch),
		};
	}
	let { stages, prepare, batches } = await staging();
	const queues: FileQueue[] = [];
	async function openQueue({ drafts, ...options }: FileQueueOptions & { drafts?: boolean } = {}) {
		const nonce = crypto.randomUUID();
		const transportOptions: Parameters<typeof fileDispatcher>[3] = {
			now: () => now,
			pin: async (_endpoint, bound) => {
				await hooks.beforePin();
				return async (url, init) => {
					const response = await transport(url, init);
					if (typeof bound !== "number") {
						bound.facts.status = response.status;
						bound.facts.ms = 17;
					}
					return response;
				};
			},
			balance: async () => null,
			record: (input) => {
				diagnostics?.record(input);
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
		await diagnostics?.close();
		await db.close();
	}
	return {
		hooks,
		get db() {
			return db;
		},
		av: join(directory, "scratch", "av"),
		buffered: () => stages.buffered,
		get queue() {
			return queues[0];
		},
		get stages() {
			return stages;
		},
		onUpload(hook: () => Promise<Response>) {
			afterUpload = hook;
		},
		endpoints,
		uploads,
		posts,
		events,
		openQueue,
		async diagnostics() {
			diagnostics = await createDiagnostics(directory, {
				installation: db,
				interval: null,
				clock: { now: () => now },
			});
			return diagnostics;
		},
		advance(ms: number) {
			now += ms;
		},
		promptSentinel: () => sentinelPrompts(db),
		async restart() {
			await stop();
			db = await openRuntimeInstallation(directory);
			({ stages, prepare, batches } = await staging());
			return openQueue();
		},
		async close() {
			await stop();
			await rm(directory, { recursive: true, force: true });
		},
		disableCleaning: () => mediaCleaning(db).set(false, 0),
		jobs: () => imageJobStore(db).list(),
		discard: (stage: WavStageDescriptor) => stages.discardDraft({ ...scope, draft: stage.draft }),
		stage(bytes = smallWav(), draft: string = crypto.randomUUID(), generation?: number) {
			return prepare(
				new Request("https://studio.test", {
					method: "POST",
					headers: { "content-length": String(bytes.length) },
					body: bytes,
				}),
				(media, stop) => stages.put({ ...scope, draft }, media, { ...stop, generation }),
				() => {},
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

async function reviewFor(
	queue: FileQueue["wav"],
	stage: WavStageDescriptor,
	batch?: Composer,
	images = [image],
) {
	const review = await queue.review({ ...scope, batch }, request(body(stage, images), "review"));
	if (!("token" in review)) throw new Error(`Missing WAV Review: ${JSON.stringify(review)}`);
	const click = {
		...body(review.files[0].stage, images),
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
	const queue = await fixture.openQueue();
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

test("Mini rejects a reordered image list before upload and a colliding receipt before generation", async () => {
	const queue = await fixture.openQueue();
	const images = [image, audio.replace("audio.example.net", "AUDIO.example.net:443")];
	const { click } = await reviewFor(queue, await fixture.stage(), undefined, images);
	const [first, second, wav] = click.draft.references;
	const changed = { ...click, draft: { ...click.draft, references: [second, first, wav] } };
	expect(await queue.submit(scope, request(changed, "submit"))).toEqual({ error: "invalid" });
	await expectNoJobOrTransfer();
	const queued = await queue.submit(scope, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	expect(await fixture.settled(queued.jobId)).toMatchObject({
		file_stop: "unusable",
		file_stop_slot: 3,
	});
	expect(fixture.endpoints).toEqual([uploadEndpoint]);
});

test("Mini reuses the same ToAPIs WAV without expiry after 61 minutes and fresh consent", async () => {
	const queue = await fixture.openQueue({ drafts: true });
	const editor = { composer: crypto.randomUUID(), attachments: [crypto.randomUUID()] };
	const draft = crypto.randomUUID();
	const bytes = smallWav();
	// The repeat counts twice, and both uses precede the single WAV in slot 10.
	const images = [image, ...Array.from({ length: 7 }, (_, i) => image + i), image];
	async function review(revision: number) {
		const batch = { ...editor, revision };
		const stage = await fixture.stage(bytes, draft, revision);
		const { review, click } = await reviewFor(queue, stage, batch, images);
		if (!review.batch) throw new Error("Missing WAV batch plan.");
		const { terms } = review.batch;
		const accepted = {
			...scope,
			batch: { ...batch, terms, acceptUploadCost: terms.requiresUploadConsent },
		};
		expect(review.references?.at(-2)).toBe("Reference image 9 · images.example.com");
		expect(review.references?.at(-1)).toBe("Audio reference · local WAV");
		expect(review.wording.terms).toContain("all complete reference image links");
		expect(JSON.stringify(review.preview)).not.toContain("img-fixture");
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
		terms: { requiresUploadConsent: true, slots: [{ position: 10, copy: 1, transfer: "first" }] },
	});
	const original = await submit(first);
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);

	fixture.advance(61 * 60_000);
	const expired = request(body(first.stage, images), "review");
	expect(await queue.review({ ...scope, batch: { ...editor, revision: 1 } }, expired)).toEqual({
		error: "stale",
		positions: [10],
	});
	// The same attachment is being prepared again. Even a usable receipt needs a final Review.
	const pending = { ...scope, batch: { ...editor, revision: 2 } };
	const projected = body({ kind: "pending", draft, generation: 2 }, images);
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
			slots: [{ position: 10, copy: 1, transfer: "share" }],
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
		{ ids: { job: original }, detail: { position: 10, copy: 1, mime: "audio/wav" } },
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
			image_with_roles: images.map((url) => ({ url, role: "reference_image" })),
			audio_with_roles: [{ url: audio, role: "reference_audio" }],
			client_business_id: `siluet-${id}`,
		})),
	);
	expect(await fixture.db.use((tx) => draftAssignments(tx, reused))).toMatchObject([
		{
			batch_id: first.plan.terms.batch,
			position: 10,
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
		const queue = await fixture.openQueue({ prompts: sentinel.claims });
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
	const queue = await fixture.openQueue();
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
	const queue = await fixture.openQueue();
	const { review, click } = await reviewFor(queue, await fixture.stage());
	expect(review.wording.terms).toBe(wavTransferTerms);
	expect(review.requiresConsent).toBe(true);

	const { acceptTerms: _acceptTerms, ...withoutTerms } = click;
	expect(await queue.submit(scope, request(withoutTerms, "submit"))).toEqual({ error: "invalid" });
	expect(await queue.submit(scope, request({ ...click, acceptUnknown: false }, "submit"))).toEqual({
		error: "invalid",
	});
	const revised = await fixture.openQueue({
		videoWording: (...args) => ({
			...derivedVideoWording(...args),
			output: "Revised output terms.",
		}),
	});
	expect(await revised.submit(scope, request(click, "submit"))).toEqual({ error: "stale" });
	await expectNoJobOrTransfer();
});

test("an identical accepted WAV Queue replays after restart without another upload or submission", async () => {
	const queue = await fixture.openQueue();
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

test("a streamed head can run beside a full buffer and an older buffered head on another provider", async () => {
	await providerStore(fixture.db).save("poyo", "fixture-key", Date.now(), true, 0);
	const queue = await fixture.openQueue();
	const bytes = new Uint8Array([1]);
	const stageImage = () =>
		fixture.stages.put(
			{ ...scope, draft: crypto.randomUUID() },
			{
				bytes,
				size: 1,
				digest: digest(bytes),
				mime: "image/png",
				transform: "none",
				revision: 0,
				rotated: false,
				width: 1,
				height: 1,
			},
		);
	const blocker = await fixture.stages.claimAll(
		scope,
		[await stageImage()],
		"full",
		async () => true,
	);
	if (!("held" in blocker) || !blocker.held.tryBuffer())
		throw new Error("Missing buffer reservation.");
	try {
		const live = parsedRequest(
			orderedBody({ ...createSeedreamDraft("poyo", "edit"), prompt: "Blend" }, [
				await stageImage(),
			]),
		);
		const review = await fixture.queue.review(scope, live);
		if (!("token" in review)) throw new Error(JSON.stringify(review));
		const older = await fixture.queue.submit(scope, clickFor(live, review));
		if (!("jobId" in older)) throw new Error(JSON.stringify(older));
		const { click } = await reviewFor(queue, await fixture.stage());
		const wav = await queue.submit(scope, request(click, "submit"));
		if (!("jobId" in wav)) throw new Error(JSON.stringify(wav));
		expect((await imageJobStore(fixture.db).get(wav.jobId))?.file_phase).not.toBe("waiting");
		expect(await fixture.settled(wav.jobId)).toMatchObject({ state: "waiting" });
		expect(fixture.buffered()).toBe(1);
		expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
		expect(await fixture.queue.leave(older.jobId)).toBe("left");
	} finally {
		await blocker.held.release();
	}
});

test("waiting WAVs keep their files without a buffer until Leave or the provider grant", async () => {
	const queue = await fixture.openQueue();
	const active = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	fixture.hooks.beforePull = async () => {
		started.resolve();
		await active.promise;
	};
	const enqueue = async () => {
		const stage = await fixture.stage();
		const { click } = await reviewFor(queue, stage);
		const queued = await queue.submit(scope, request(click, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		return { stage, id: queued.jobId };
	};
	try {
		const first = await enqueue();
		await started.promise;
		const second = await enqueue();
		const last = await enqueue();
		await fixture.discard(second.stage);
		expect(await imageJobStore(fixture.db).get(second.id)).toMatchObject({
			file_phase: "waiting",
			file_dispatch_place: 1,
		});
		expect(await fixture.queue.leave(last.id)).toBe("left");
		expect(await fixture.settled(last.id)).toMatchObject({
			file_phase: "unsent",
			file_stop: "cancelled",
			file_dispatch_place: 0,
		});
		expect((await readdir(fixture.av)).sort()).toEqual(
			[first.stage.handle, second.stage.handle].sort(),
		);
		expect(fixture.endpoints).toEqual([uploadEndpoint]);
		expect(fixture.buffered()).toBe(0);
		const path = join(fixture.av, second.stage.handle);
		const changed = await Bun.file(path).bytes();
		changed[changed.length - 1] ^= 1;
		await Bun.write(path, changed);
		active.resolve();
		expect(await fixture.settled(first.id)).toMatchObject({ state: "waiting" });
		expect(await fixture.settled(second.id)).toMatchObject({
			file_phase: "unsent",
			file_stop: "stage-changed",
			file_stop_slot: 2,
		});
		expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
		expect(
			fixture.events.filter(
				(event) => event.ids.job === second.id && event.type === "upload.failed",
			),
		).toEqual([
			expect.objectContaining({
				type: "upload.failed",
				ids: expect.objectContaining({ job: second.id, request: null }),
				attempt: null,
				http: null,
				excerpt: null,
				detail: {
					position: 2,
					files: 1,
					outcome: "unsent",
					reason: "stage-changed",
					retriesUsed: 0,
					sent: false,
				},
			}),
		]);
		const recorded = JSON.stringify(fixture.events);
		for (const privateValue of [
			image,
			"img-fixture",
			second.stage.digest,
			second.stage.handle,
			"fixture-key",
		])
			expect(recorded).not.toContain(privateValue);
	} finally {
		active.resolve();
	}
});

test("a streamed WAV stays pinned with no dispatch buffer and an identical-byte replacement refuses its retry", async () => {
	await replaceBeforeRetry(false);
});

test("a numbered WAV report explains the changed stage after an uncertain upload", async () => {
	const diagnostics = await fixture.diagnostics();
	const job = await replaceBeforeRetry(true);
	await diagnostics.flush();
	const page = await readLog(diagnostics, new URLSearchParams({ job, report: "latest" }));
	expect(page.report).toMatchObject({
		text: expect.stringMatching(
			/Last HTTP status: 503.*Siluet reason: stage-changed.*Slot 2 · Copy 1.*upload\.attempt\.failed.*upload\.failed/su,
		),
	});
});

async function replaceBeforeRetry(drafts: boolean) {
	const queue = await fixture.openQueue({ drafts });
	const batch = drafts
		? { composer: crypto.randomUUID(), attachments: [crypto.randomUUID()], revision: 1 }
		: undefined;
	const bytes = smallWav();
	const stage = await fixture.stage(bytes, crypto.randomUUID(), batch?.revision);
	const { review, click } = await reviewFor(queue, stage, batch);
	const terms = review.batch?.terms;
	const accepted =
		batch && terms
			? { ...scope, batch: { ...batch, terms, acceptUploadCost: terms.requiresUploadConsent } }
			: scope;
	const path = join(fixture.av, stage.handle);
	fixture.onUpload(async () => {
		expect(fixture.buffered()).toBe(0);
		expect(await readdir(fixture.av)).toEqual([stage.handle]);
		const replacement = join(fixture.av, crypto.randomUUID());
		await Bun.write(replacement, bytes);
		await rename(replacement, path);
		return Response.json({}, { status: 503 });
	});
	const queued = await queue.submit(accepted, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	expect(await fixture.settled(queued.jobId)).toMatchObject({
		file_stop: "stage-changed",
		file_stop_slot: 2,
		file_phase: "upload-unknown",
	});
	expect(fixture.endpoints).toEqual([uploadEndpoint]);
	expect(fixture.posts).toEqual([]);
	expect(fixture.events.at(-1)).toMatchObject({
		type: "upload.failed",
		summary: expect.stringContaining("before retry"),
		detail: { reason: "stage-changed", outcome: "unknown" },
	});
	if (drafts) await fixture.discard(stage);
	for (let tries = 0; (await readdir(fixture.av)).length && tries < 40; tries++) await Bun.sleep(5);
	expect(await readdir(fixture.av)).toEqual([]);
	return queued.jobId;
}

async function dispatchWav(stage: WavStageDescriptor) {
	const queue = await fixture.openQueue();
	const { click } = await reviewFor(queue, stage);
	const queued = await queue.submit(scope, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	return fixture.settled(queued.jobId);
}

test.each([true, false])(
	"a change before the first WAV pull stops the attempt (proven unsent: %s)",
	async (unsent) => {
		const stage = await fixture.stage();
		fixture.hooks.beforePull = async (body) => {
			await Bun.write(join(fixture.av, stage.handle), new Uint8Array(1));
			if (unsent) {
				await expect(new Response(body).bytes()).rejects.toThrow();
				throw new UploadTransportError("connect", true);
			}
		};
		expect(await dispatchWav(stage)).toMatchObject({
			file_phase: unsent ? "unsent" : "upload-unknown",
			file_stop: "stage-changed",
			file_stop_slot: 2,
		});
		expect(fixture.uploads).toEqual([]);
		expect(fixture.endpoints).toEqual([uploadEndpoint]);
		expect(fixture.events.at(-1)).toMatchObject({
			type: "upload.failed",
			summary: expect.stringContaining(unsent ? "before upload" : "Attempt 1 of 6"),
			detail: {
				bytesRead: 0,
				reason: "stage-changed",
				outcome: unsent ? "unsent" : "unknown",
				retriesUsed: 0,
			},
		});
	},
);

test.each([
	{ status: 400, phase: "upload-rejected", reason: "validation", attempts: 1 },
	{ status: 408, phase: "upload-unknown", reason: "timeout", attempts: 6 },
	{ status: 429, phase: "upload-unknown", reason: "throttled", attempts: 6 },
	{ status: 503, phase: "upload-unknown", reason: "http-5xx", attempts: 6 },
])(
	"WAV upload HTTP $status stops before generation and records each attempt",
	async ({ status, phase, reason, attempts }) => {
		const stage = await fixture.stage();
		fixture.onUpload(async () =>
			Response.json({ success: false, message: "Invalid audio." }, { status }),
		);
		expect(await dispatchWav(stage)).toMatchObject({ file_phase: phase });
		expect(fixture.endpoints).toEqual(Array(attempts).fill(uploadEndpoint));
		expect(fixture.uploads.map((upload) => upload.digest)).toEqual(
			Array(attempts).fill(stage.digest),
		);
		expect(fixture.events.filter((event) => event.type === "upload.attempt.failed")).toHaveLength(
			attempts - 1,
		);
		expect(fixture.events.at(-1)).toMatchObject({
			type: "upload.failed",
			detail: { reason, bytesRead: stage.size, retriesUsed: attempts - 1 },
		});
	},
);

test("Mini records a confirmed input refusal after exactly one WAV upload and one generation POST", async () => {
	fixture.hooks.submission = Response.json(
		{ error: { code: "invalid_private_assets", message: audio } },
		{ status: 400 },
	);
	const job = await dispatchWav(await fixture.stage());
	expect(job).toMatchObject({
		state: "rejected",
		file_phase: "edit-recorded",
		rejection: "media-input",
	});
	expect(JSON.stringify(job)).not.toContain(audio);
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
});

test("after an uncertain Mini POST only a matching lookup can save, and Retry download never sends the WAV again", async () => {
	fixture.hooks.submission = new Response(null, { status: 503 });
	const job = await dispatchWav(await fixture.stage());
	expect(job).toMatchObject({
		state: "unknown",
		file_phase: "edit-unknown",
		business_id: `siluet-${job.id}`,
	});
	await fixture.restart();
	await expectVideoRecovery(fixture.db, job, Date.now());
	expect(fixture.endpoints).toEqual([uploadEndpoint, submitEndpoint]);
});

test("an uploaded WAV returned as the result is not saved", async () => {
	const job = await dispatchWav(await fixture.stage());
	const url = `${audio.split("?")[0]}?sig=again`;
	expect(await completeFileJob(fixture.db, job, Date.now(), url)).toEqual({
		library: "unsupported",
		message: returnedMessage,
		downloads: 0,
	});
});

test("a lookup after an uncertain send refuses the uploaded WAV as the result", async () => {
	fixture.hooks.submission = new Response(null, { status: 503 });
	const job = await dispatchWav(await fixture.stage());
	expect(job.state).toBe("unknown");
	const url = `${audio.split("?")[0]}?sig=again`;
	expect(await completeFileJob(fixture.db, job, Date.now(), url)).toEqual({
		library: "unsupported",
		message: returnedMessage,
		downloads: 0,
	});
});

test.each(["binding=replace(binding,'.f','.i')", "binding='Media1'||substr(binding,7)"])(
	"a local file job with a broken seal saves nothing (%s)",
	async (change) => {
		const job = await dispatchWav(await fixture.stage());
		await fixture.db.use((db) => db.run(sql.raw(`UPDATE image_job SET ${change}`)));
		const url = "https://files.example.org/result.mp4";
		expect(await completeFileJob(fixture.db, job, Date.now(), url)).toMatchObject({
			library: "unsupported",
			downloads: 0,
		});
	},
);

test("a business ID changed just before the handoff is never signed or sent", async () => {
	const stage = await fixture.stage();
	fixture.onUpload(async () => {
		await fixture.db.use((db) => db.run(sql`UPDATE image_job SET business_id='siluet-other'`));
		return Response.json({
			success: true,
			data: { id: "fixture-wav", url: audio, mime_type: "audio/wav", size: stage.size },
		});
	});
	const job = await dispatchWav(stage);
	expect(fixture.endpoints).toEqual([uploadEndpoint]);
	expect(job).toMatchObject({ state: "rejected", file_phase: "stored", file_stop: "interrupted" });
	expect(job.binding).toMatch(/^[0-9a-f]{64}$/);
});

test.each(signingKeyChanges)(
	"a signing key %s since Review refuses a local WAV before its upload",
	async (_, change, refusal) => {
		const queue = await fixture.openQueue();
		const { click } = await reviewFor(queue, await fixture.stage());
		await fixture.db.use((db) => db.run(sql.raw(change)));
		expect(await queue.submit(scope, request(click, "submit"))).toEqual(
			signingKeyRefusals[refusal],
		);
		await expectNoJobOrTransfer();
	},
);

test("a signing key lost while a WAV waits stops it before its upload", async () => {
	const queue = await fixture.openQueue();
	const { click } = await reviewFor(queue, await fixture.stage());
	fixture.hooks.beforePin = () => fixture.db.use((db) => db.run(sql`DELETE FROM image_review_key`));
	const queued = await queue.submit(scope, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	expect(await fixture.settled(queued.jobId)).toMatchObject({
		state: "rejected",
		file_stop: "interrupted",
		task_id: null,
	});
	expect(fixture.endpoints).toEqual([]);
	expect(fixture.events.filter(({ type }) => type === "upload.failed")).toMatchObject([
		{ attempt: null, detail: { reason: "interrupted" } },
	]);
});

test.each([
	["lost", "DELETE FROM image_review_key"],
	["unreadable", "DROP TABLE image_review_key"],
])("a signing key %s during a WAV upload stops the job before generation", async (_, change) => {
	const stage = await fixture.stage();
	fixture.onUpload(async () => {
		await fixture.db.use((db) => db.run(change));
		return Response.json({
			success: true,
			data: { id: "fixture-wav", url: audio, mime_type: "audio/wav", size: stage.size },
		});
	});
	expect(await dispatchWav(stage)).toMatchObject({
		state: "rejected",
		file_phase: "stored",
		file_stop: "interrupted",
	});
	expect(fixture.endpoints).toEqual([uploadEndpoint]);
});

test("a stale WAV Review still says so when the signing key is lost as well", async () => {
	const queue = await fixture.openQueue();
	const { click } = await reviewFor(queue, await fixture.stage());
	await fixture.db.use((db) => db.run(sql`DELETE FROM image_review_key`));
	await fixture.disableCleaning();
	expect(await queue.submit(scope, request(click, "submit"))).toMatchObject({ error: "stale" });
	await expectNoJobOrTransfer();
});
