import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { miniImageAudioKey as key } from "../../../shared/media-catalog/toapis-video-rows";
import type { WavStageDescriptor } from "../../../shared/media-staging/descriptor";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { createWavPreparation } from "../media-cleanup/preparation";
import { sentinelPrompts } from "../prompts/sentinel.fixture";
import { fileDispatcher } from "./dispatch";
import { parseMiniWav, wavTransferTerms } from "./mini-wav";
import { createFileQueue, type FileQueue, type FileQueueOptions } from "./queue";
import { openTestStages } from "./stages.fixture";

const scope = { owner: "creator", session: "wav-queue-fixture" };
const image = "https://images.example.com/photo.png?sig=Keep%2BCase";
const audio = "https://uploads.example.net/prepared.wav";
const uploadEndpoint = "https://toapis.com/v1/uploads/audios";
const submitEndpoint = "https://toapis.com/v1/videos/generations";
const taskId = "fixture-wav-task";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const smallWav = () =>
	wave([
		["fmt ", pcmFormat()],
		["data", pcmSamples(16_000)],
	]);
const body = (stage: WavStageDescriptor) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: "A rhythm for the lighthouse",
		options: { resolution: "720p", duration: 4, aspect_ratio: "16:9", generate_audio: true },
		references: [image, { kind: "file", stage }],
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
	const now = Date.now();
	const endpoints: string[] = [];
	const uploads: { name: string; size: number; digest: string }[] = [];
	const posts: unknown[] = [];
	const transport: CheckFetch = async (url, init) => {
		endpoints.push(url);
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
			id: taskId,
			object: "generation.task",
			model: key.model,
			client_business_id: post.client_business_id,
			status: "queued",
		});
	};
	let db = await openRuntimeInstallation(directory);
	await claimOwner(db, scope.owner, scope.session, now);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
	await db.use((tx) =>
		recordSnapshot(tx, {
			origin: "https://toapis.com",
			scope: "video",
			revision: 1,
			generation: 1,
			checkedAt: now,
			result: { outcome: "succeeded", models: [key.model] },
		}),
	);
	let stages = await openTestStages(db, { now: () => now });
	const queues: FileQueue[] = [];
	async function openQueue(options: FileQueueOptions = {}) {
		const nonce = crypto.randomUUID();
		const dispatch = fileDispatcher(db, nonce, () => {}, {
			now: () => now,
			pin: async () => transport,
		});
		const queue = await createFileQueue(db, nonce, stages, providerStore(db).credential, dispatch, {
			now: () => now,
			loadFeeds: async () => ({}),
			...options,
		});
		queues.push(queue);
		return queue.wav;
	}
	async function stop() {
		for (const queue of queues.splice(0)) await queue.close();
		await stages.close();
		await db.close();
	}
	return {
		endpoints,
		uploads,
		posts,
		openQueue,
		promptSentinel: () => sentinelPrompts(db),
		async restart() {
			await stop();
			db = await openRuntimeInstallation(directory);
			stages = await openTestStages(db, { now: () => now });
			return openQueue({ localWavQualified: true });
		},
		async close() {
			await stop();
			await rm(directory, { recursive: true, force: true });
		},
		disableCleaning: () => mediaCleaning(db).set(false, 0),
		jobs: () => imageJobStore(db).list(),
		discard: (stage: WavStageDescriptor) => stages.discardDraft({ ...scope, draft: stage.draft }),
		stage(bytes = smallWav()) {
			return createWavPreparation(db)(
				new Blob([bytes]).stream(),
				new AbortController().signal,
				(media, stop) => stages.put({ ...scope, draft: crypto.randomUUID() }, media, stop),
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

async function reviewFor(queue: FileQueue["wav"], stage: WavStageDescriptor) {
	const review = await queue.review(scope, request(body(stage), "review"));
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
