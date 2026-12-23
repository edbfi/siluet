import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import toapisBundle from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { fixtureLayout, fixtureSamples, m1Clip } from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import { m2Clip } from "../../../../../tests/fixtures/video/m2-mp4";
import { box } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { StoredEvent } from "../../../shared/diagnostics/event";
import { flashEditOperation, seedanceEditOperation } from "../../../shared/media-catalog/registry";
import {
	flashMp4ProfileHeader,
	type Mp4StageDescriptor,
} from "../../../shared/media-staging/descriptor";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { fileAttemptStore } from "../../db/file-attempt";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { submitCooldown } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { measuredFlashEvidence } from "../../providers/toapis/flash-edit";
import { redactEvent } from "../diagnostics/redaction";
import { createJobTracking } from "../jobs/tracking";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { contractRecovery } from "../queue/contract";
import { createDraftBatches } from "./draft-batches";
import { inClaim } from "./in-claim.fixture";
import { localEditProfile, parseLocalMp4 } from "./local-mp4";
import { projectPending } from "./pending";
import { createFileQueue, type FileQueue, type FileQueueOptions } from "./queue";
import type { PinPost } from "./upload-attempts";
import * as previews from "./video/toapis/preview";
import { completeFileJob, expectVideoRecovery, returnedMessage } from "./video-recovery.fixture";

const key = seedanceEditOperation.key;
const flashKey = flashEditOperation.key;
type FlashTier = "480P" | "720P";
const scope = {
	owner: "creator",
	session: "mp4-queue",
	batch: { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] },
};
const draft = crypto.randomUUID();
const prompt = "Match the sky in https://art.example.org/sunset?sig=private-prompt.";
const upload = "https://api.toapis.com/v1/uploads/videos";
const submit = "https://api.toapis.com/v1/videos/generations";
const source = "https://files.example.org/private-source.mp4?sig=private-upload";
const task = "mp4-edit-task";
const body = (
	slot:
		| { kind: "file"; stage: Mp4StageDescriptor }
		| { kind: "pending"; draft: string; generation: number },
	flashTier?: FlashTier,
) => ({
	operationKey: flashTier ? flashKey : key,
	draft: {
		prompt,
		resolution: flashTier ?? "720p",
		generate_audio: flashTier === "720P",
		frames: [slot],
	},
	...(flashTier && { acceptUnknown: false }),
	count: 1,
	retryLimit: 0,
	acceptTerms: false,
});

function request(value: unknown, action: "review" | "submit") {
	const parsed = parseLocalMp4(value, action);
	if (!parsed) throw new Error("Expected a valid local MP4 edit.");
	return parsed;
}

let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let prepare: Awaited<ReturnType<typeof createStreamedMp4Preparation>>;
let batches: ReturnType<typeof createDraftBatches>;
let time: number;
const now = () => time;
const queues: FileQueue[] = [];
const events: StoredEvent[] = [];
const endpoints: string[] = [];
const posts: unknown[] = [];
const uploads: unknown[] = [];

const transport: CheckFetch = async (url, init) => {
	endpoints.push(url);
	if (init.method !== "POST") throw new Error("Expected POST.");
	if (url === upload) {
		const form = await new Response(init.body, { headers: init.headers }).formData();
		const file = form.get("file");
		if (!(file instanceof File)) throw new Error("Missing multipart source clip.");
		uploads.push({
			name: file.name,
			size: file.size,
			mime: file.type,
			digest: createHash("sha256")
				.update(new Uint8Array(await file.arrayBuffer()))
				.digest("hex"),
		});
		return Response.json({
			success: true,
			data: { id: "private-copy-id", url: source, mime_type: "video/mp4", size: file.size },
		});
	}
	if (url !== submit) throw new Error("Unexpected endpoint.");
	const post = JSON.parse(String(init.body));
	posts.push(post);
	return Response.json({
		id: posts.length === 1 ? task : `${task}-${posts.length}`,
		object: "generation.task",
		model: post.model,
		client_business_id: post.client_business_id,
		status: "queued",
	});
};

async function open(directory: string) {
	db = await openRuntimeInstallation(directory);
	const scratch = createScratchPool(db);
	await scratch.reclaim();
	stages = createStages(await scratch.scope("image"), { now, streamed: await scratch.streamed() });
	prepare = await createStreamedMp4Preparation(db, scratch);
	batches = createDraftBatches(8, now);
}

async function stop() {
	for (const queue of queues.splice(0)) await queue.close();
	batches.shutdown();
	await stages.close();
	await db.close();
}

beforeEach(async () => {
	time = Date.parse(toapisBundle.observedAt) + 86_400_000;
	endpoints.length = uploads.length = posts.length = events.length = 0;
	await open(await createOwnerDirectory());
	await claimOwner(db, scope.owner, scope.session, time);
	await providerStore(db).save("toapis", "private-fixture-key", time, false, 0);
	await listModels(1, [key.model, flashKey.model]);
});

async function listModels(generation: number, models: string[], checkedAt = time) {
	const recorded = await db.use((tx) =>
		recordSnapshot(tx, {
			origin: "https://api.toapis.com",
			scope: "video",
			revision: 1,
			generation,
			checkedAt,
			result: { outcome: "succeeded", models },
		}),
	);
	expect(recorded).toBeTrue();
}

afterEach(async () => {
	await stop();
	await rm(db.directory, { recursive: true, force: true });
});

async function queue(
	localMp4Qualified?: boolean,
	{
		audio,
		flash,
		readMeasuredFlashEvidence = measuredFlashEvidence,
		loadFeeds = (ms) => loadStudioPricingFeeds(ms, db.directory),
		schedule = () => {},
		afterWrite,
		throttle = false,
		pin,
	}: {
		audio?: boolean;
		flash?: boolean;
		readMeasuredFlashEvidence?: FileQueueOptions["readMeasuredFlashEvidence"];
		loadFeeds?: FileQueueOptions["loadFeeds"];
		schedule?: (job: ImageJob) => void;
		afterWrite?: () => void;
		throttle?: boolean;
		pin?: PinPost;
	} = {},
) {
	const runtime = crypto.randomUUID();
	const files = await createFileQueue(
		afterWrite ? inClaim("run", afterWrite)(db) : db,
		runtime,
		stages,
		providerStore(db).credential,
		{
			batches,
			schedule,
			options: {
				pin:
					pin ??
					(async () =>
						throttle
							? async (url, init) => {
									const result = await transport(url, init);
									if (url !== submit) return result;
									return Response.json(
										{ error: { code: "rate_limit_exceeded" } },
										{
											status: 429,
											headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" },
										},
									);
								}
							: transport),
				balance: async () => null,
			},
		},
		{
			now,
			localMp4Qualified,
			localMp4AudioQualified: audio,
			localFlashMp4Qualified: flash,
			readMeasuredFlashEvidence,
			loadFeeds,
			record: (input) => {
				const { event } = redactEvent(input, { now: time, runtime, dataDirectory: db.directory });
				if (event) events.push(event);
			},
		},
	);
	queues.push(files);
	return files.mp4;
}

function stage(bytes = m1Clip(), generation = 1, flash = false) {
	return prepare(
		new Request("https://studio.test", {
			method: "POST",
			headers: {
				"content-length": String(bytes.length),
				...(flash && { [flashMp4ProfileHeader]: "1" }),
			},
			body: bytes,
		}),
		(media, stop) => stages.put({ ...scope, draft }, media, { ...stop, generation }),
		() => {},
	);
}

async function reviewed(api: FileQueue["mp4"], file: Mp4StageDescriptor, flashTier?: FlashTier) {
	const value = body({ kind: "file", stage: file }, flashTier);
	const review = await api.review(scope, request(value, "review"));
	if (!("token" in review) || !review.batch) throw new Error(JSON.stringify(review));
	const accepted = {
		...scope,
		batch: { ...scope.batch, terms: review.batch.terms, acceptUploadCost: true },
	};
	const click = {
		...body({ kind: "file", stage: review.files[0].stage }, flashTier),
		...(flashTier && { acceptUnknown: true }),
		acceptTerms: true,
		token: review.token,
	};
	return { review, accepted, click };
}

async function expectUnsent() {
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(endpoints).toEqual([]);
}

test("MP4 Review reports a listing that expired during stage validation", async () => {
	await listModels(2, [key.model], time - inventoryFreshMs + 1);
	const file = await stage();
	const validate = stages.reviewAll;
	stages.reviewAll = async (owner, descriptors, revision) => {
		const result = await validate(owner, descriptors, revision);
		await db.use(async () => {});
		time++;
		return result;
	};
	const { review } = await reviewed(await queue(), file);
	expect(review.access.state).toBe("stale");
	expect(review.blockers).toContain(review.access.text);
});

test("MP4 Review refuses a batch when the model disappears after pricing and file checks", async () => {
	const api = await queue();
	const value = body({ kind: "file", stage: await stage() });
	const preview = previews.mp4Preview;
	let change: Promise<void> | undefined;
	using _preview = spyOn(previews, "mp4Preview").mockImplementationOnce((live) => {
		// Queue a manual check ahead of the grant, after the listing was used for terms.
		change = listModels(2, []);
		return preview(live);
	});
	using grant = spyOn(batches, "review");
	const answer = await api.review(scope, request(value, "review"));
	await change;
	expect(answer).toEqual({ error: "stale" });
	expect(grant).not.toHaveBeenCalled();
});

test.each([{ error: "stale" }, { error: "busy" }] as const)(
	"MP4 Review returns %o when the listing expires during batch issuance",
	async (expected) => {
		await listModels(2, [key.model], time - inventoryFreshMs + 1);
		const file = await stage();
		const api = await queue();
		const review = batches.review;
		batches.review = (...args) => {
			time++;
			return expected.error === "busy" ? "busy" : review(...args);
		};
		const value = body({ kind: "file", stage: file });
		expect(await api.review(scope, request(value, "review"))).toEqual(expected);
	},
);

test("Flash claim needs a fresh listing of the exact model even while the stage remains valid", async () => {
	const api = await queue();
	const file = await stage(m1Clip(), 1, true);
	await listModels(2, [key.model, "seedance-2-5-flash-global"]);
	const absent = await reviewed(api, file, "720P");
	expect(absent.review.access.state).toBe("absent");
	expect(absent.review.blockers).toContain(absent.review.access.text);
	expect(await api.submit(absent.accepted, request(absent.click, "submit"))).toEqual({
		error: "stale",
	});

	await listModels(3, [flashKey.model], time - inventoryFreshMs + 1);
	const { review, accepted, click } = await reviewed(api, file, "720P");
	expect(review.access.state).toBe("listed");
	expect(review.blockers).toEqual([]);
	time++;
	expect(await api.submit(accepted, request(click, "submit"))).toEqual({ error: "stale" });
	expect((await reviewed(api, file, "720P")).review.access.state).toBe("stale");
	await expectUnsent();
});

test("Flash requires both gates and cannot exchange stages with Standard", async () => {
	const api = await queue();
	const standard = await stage();
	const wrong = body({ kind: "file", stage: standard }, "720P");
	expect(await api.review(scope, request(wrong, "review"))).toEqual({ error: "invalid" });
	const file = await stage(m1Clip(), 2, true);
	const slot = { kind: "file", stage: file } as const;
	expect(await api.review(scope, request(body(slot), "review"))).toEqual({ error: "invalid" });
	const { accepted, click } = await reviewed(api, file, "720P");
	const value = body(slot, "720P");
	for (const held of [await queue(true, { flash: false }), await queue(false)]) {
		expect(await held.review(scope, request(value, "review"))).toEqual({ error: "invalid" });
		expect(await held.submit(accepted, request(click, "submit"))).toEqual({ error: "invalid" });
	}
	expect(parseLocalMp4({ ...click, localFlashMp4Qualified: true }, "submit")).toBeNull();
	for (const patch of [
		{ resolution: "1080p" },
		{ duration: 15 },
		{ frames: [{ ...slot, role: "reference_video" }] },
		{ frames: [slot, slot] },
		{ frames: [{ role: "reference_video", url: source }] },
	])
		expect(parseLocalMp4({ ...click, draft: { ...click.draft, ...patch } }, "submit")).toBeNull();
	for (const patch of [
		{ resolution: "480p" },
		{ generate_audio: false },
		{ frames: wrong.draft.frames },
	]) {
		const changed = { ...click, draft: { ...click.draft, ...patch } };
		expect(await api.submit(accepted, request(changed, "submit"))).toEqual({ error: "invalid" });
	}
	await expectUnsent();
});

test("each Flash evidence change blocks a fresh Review and an unused claim", async () => {
	let evidence = measuredFlashEvidence();
	const api = await queue(true, { readMeasuredFlashEvidence: () => evidence });
	const file = await stage(m1Clip(), 1, true);
	const { review, accepted, click } = await reviewed(api, file, "720P");
	expect(review.blockers).toEqual([]);
	expect(review).toMatchObject({
		terms: expect.stringMatching(/adaptive framing.*result count.*Gallery/i),
		acceptance: expect.stringMatching(/total charge is unknown/i),
		evidence: { date: "2026-12-19" },
		preview: { prompt: "[Prompt hidden]" },
	});
	const disclosures = review.disclosures.join(" ");
	expect(disclosures).toContain("not individually live-tested");
	expect(disclosures).toContain("10% buffer");
	expect(disclosures).toContain("disable_nsfw: false");
	expect(disclosures).toContain("up to 15 seconds");
	expect(disclosures).not.toMatch(/public URL|source-clip URL/i);
	for (const pin of ["page", "statusGuide", "pricingGuide", "uploadGuide"] as const) {
		evidence = { ...measuredFlashEvidence(), [pin]: "f".repeat(64) };
		expect(await api.submit(accepted, request(click, "submit"))).toEqual({ error: "stale" });
		const blocked = await reviewed(api, file, "720P");
		expect(blocked.review.blockers).not.toHaveLength(0);
		expect(blocked.review.acceptance).toBeUndefined();
		expect(blocked.review).not.toHaveProperty("terms");
		expect(blocked.review).not.toHaveProperty("evidence");
		expect(await api.submit(blocked.accepted, request(blocked.click, "submit"))).toEqual({
			error: "stale",
		});
	}
	await expectUnsent();
});

function flashFeed() {
	const { model } = flashKey;
	const observedAt = new Date(time - pricingMaxAgeMs + 1000).toISOString().replace(".000Z", "Z");
	const feed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			observedAt,
			models: {
				...toapisSnapshot.models,
				[model]: { ...toapisSnapshot.models[key.model], source: model },
			},
			rates: [
				...toapisSnapshot.rates,
				{ model, tier: { resolution: "480p", has_video_input: "true" }, usd: "3.25" },
			],
		}),
	);
	if (!feed) throw new Error("Invalid Flash test feed");
	return feed;
}

test.each(["inventory", "price"])(
	"Flash rolls back a claim when the %s expires during slot writes",
	async (boundary) => {
		const feed = flashFeed();
		if (boundary === "inventory")
			await listModels(2, [flashKey.model], time - inventoryFreshMs + 1);
		let advance = 0;
		const api = await queue(true, {
			loadFeeds: async () => ({ toapis: feed }),
			afterWrite: () => {
				time += advance;
				advance = 0;
			},
		});
		const { accepted, click } = await reviewed(api, await stage(m1Clip(), 1, true), "480P");
		advance = boundary === "inventory" ? 1 : 1000;
		expect(await api.submit(accepted, request(click, "submit"))).toEqual({ error: "stale" });
		expect(advance).toBe(0);
		await expectUnsent();
	},
);

test("Flash persists edit throttling and replays without another upload or submission", async () => {
	const scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue(true, { throttle: true, schedule: scheduled.resolve });
	const { accepted, click } = await reviewed(api, await stage(m1Clip(), 1, true), "480P");
	const send = () => api.submit(accepted, request(click, "submit"));
	const queued = await send();
	if (!("jobId" in queued)) throw Error(JSON.stringify(queued));
	expect(await scheduled.promise).toMatchObject({ id: queued.jobId, throttle: 1 });
	expect(await db.use((tx) => submitCooldown(tx, "toapis"))).toBe(time + 30_000);
	expect(await send()).toEqual(queued);
	expect(endpoints).toEqual([upload, submit]);
});

test("Flash prices a normalized video-input tier and refuses the expired quote before upload", async () => {
	const feed = flashFeed();
	const api = await queue(true, { loadFeeds: async () => ({ toapis: feed }) });
	const file = await stage(m1Clip(), 1, true);
	const { review, accepted, click } = await reviewed(api, file, "480P");
	expect(review.preview).toMatchObject({ resolution: "480p", generate_audio: false });
	expect(review.quote).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { usd: "3.25" },
	});
	time += 1000;
	expect(await api.submit(accepted, request(click, "submit"))).toEqual({ error: "stale" });
	expect((await reviewed(api, file, "480P")).review.quote).toMatchObject({
		reason: "expired-feed",
	});
	await expectUnsent();
});

test("a signed Standard MP4 edit cannot override a disabled profile at Review or Queue", async () => {
	const file = await stage();
	const { click, accepted } = await reviewed(await queue(), file);
	const held = await queue(false);
	const value = body({ kind: "file", stage: file });
	expect(parseLocalMp4({ ...value, localMp4Qualified: true }, "review")).toBeNull();
	expect(parseLocalMp4({ ...click, localMp4Qualified: true }, "submit")).toBeNull();
	expect(await held.review(scope, request(value, "review"))).toEqual({ error: "invalid" });
	expect(await held.submit(accepted, request(click, "submit"))).toEqual({ error: "invalid" });
	await expectUnsent();
});

test("M2 needs both gates and an M1b Review cannot authorize the wider profile", async () => {
	const m1 = await queue(true, { audio: false });
	const m2 = await queue();
	const held = await queue(false, { audio: true });
	const silent = await stage(m1Clip());
	const { review, accepted, click } = await reviewed(m1, silent);
	expect(review.disclosures.join(" ")).toContain("video-only");
	expect(await m2.submit(accepted, request(click, "submit"))).toHaveProperty("error");
	const fresh = await reviewed(m2, silent);
	expect(fresh.review.batch?.terms.batch).not.toBe(review.batch?.terms.batch);
	expect(fresh.review.uploadDisclosure.join(" ")).toContain("video only");
	const audio = await stage(m2Clip(), 2);
	const value = body({ kind: "file", stage: audio });
	expect(parseLocalMp4({ ...value, localMp4AudioQualified: true }, "review")).toBeNull();
	const forged = { ...audio, audio: "aac-lc" };
	expect(parseLocalMp4(body({ kind: "file", stage: forged }), "review")).toBeNull();
	for (const api of [held, m1])
		expect(await api.review(scope, request(value, "review"))).toEqual({ error: "invalid" });
	const approved = await reviewed(m2, audio);
	expect(parseLocalMp4({ ...approved.click, localMp4AudioQualified: true }, "submit")).toBeNull();
	for (const api of [held, m1])
		expect(await api.submit(approved.accepted, request(approved.click, "submit"))).toHaveProperty(
			"error",
		);
	await expectUnsent();
});

test.each([true, false])(
	"M2 discloses source audio separately from generated audio, cleaning %s",
	async (clean) => {
		if (!clean) await mediaCleaning(db).set(false, 0);
		const scheduled = Promise.withResolvers<ImageJob>();
		const api = await queue(true, { schedule: scheduled.resolve });
		const clip = m2Clip();
		const file = await stage(clip);
		const { review, accepted, click } = await reviewed(api, file);
		const text = review.uploadDisclosure.join(" ");
		expect(text).toContain("AAC-LC");
		expect(text).toContain("Generate audio");
		expect(text).toContain(clean ? "without re-encoding" : "keeps its metadata");
		expect(text).not.toContain("video only");
		expect(review.disclosures.join(" ")).toContain("optional AAC-LC");
		expect(review.disclosures.join(" ")).not.toContain("video-only");
		expect(file.digest === createHash("sha256").update(clip).digest("hex")).toBe(!clean);
		const queued = await api.submit(accepted, request(click, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		const job = await scheduled.promise;
		expect(job.video_terms).toBe(JSON.stringify(localEditProfile(true).disclosures));
		expect(job.save_seconds).toBe(15);
		expect(JSON.stringify({ job, events })).not.toMatch(/4\.000 seconds|854 × 480|Lavc|aac-lc/);
		expect(uploads).toEqual([
			{ name: "source.mp4", mime: "video/mp4", size: file.size, digest: file.digest },
		]);
		expect(posts).toEqual([
			{
				...request(click, "submit").body,
				video_with_roles: [{ role: "reference_video", url: source }],
				client_business_id: `siluet-${queued.jobId}`,
			},
		]);
		expect(posts[0]).toMatchObject({ generate_audio: false });
		expect(endpoints).toEqual([upload, submit]);
	},
);

test("Review shows measured MP4 facts, the video-input rate and local Save terms", async () => {
	const file = await stage();
	const { review } = await reviewed(await queue(true), file);
	expect(review.blockers).toEqual([]);
	expect(review.uploadEndpoint).toBe(upload);
	expect(review.files).toMatchObject([{ position: 1, stage: file }]);
	expect(review.batch).toMatchObject({
		status: ["upload"],
		terms: { requiresUploadConsent: true, slots: [{ position: 1, copy: 1, transfer: "first" }] },
	});
	expect(review.quote).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { unit: "million-total-tokens", usd: "6" },
	});
	const uploadText = review.uploadDisclosure.join(" ");
	expect(uploadText).toContain("4.000 seconds");
	expect(uploadText).toContain(`${file.size.toLocaleString("en-US")} bytes`);
	expect(uploadText).toContain("854 × 480");
	expect(uploadText).toContain("H.264");
	expect(uploadText).toContain("cleaned and verified the MP4 without re-encoding");
	expect(uploadText).toContain("up to 5 times");
	const disclosures = review.disclosures.join(" ");
	expect(disclosures).toContain("up to 15 seconds");
	expect(review.acceptance).toMatch(/unknown/i);
	expect(review.acceptance).toMatch(/15[- ]second/);
	expect(disclosures + review.acceptance).not.toMatch(/source-clip URL|public URL|30-second Save/);
	expect(review.preview).toMatchObject({
		video_operation: "edit",
		duration: -1,
		aspect_ratio: "adaptive",
		video_with_roles: [{ role: "reference_video", url: "[Source clip MP4 upload]" }],
	});
	for (const secret of [file.handle, file.digest])
		expect(JSON.stringify(review.preview)).not.toContain(secret);
	for (const secret of ["private-prompt", "private-fixture-key", db.directory])
		expect(JSON.stringify(review)).not.toContain(secret);
	await expectUnsent();
});

test.each(["M1b", "M2", "Flash"])(
	"a pending %s source requires fresh Review after its measurements arrive",
	async (profile) => {
		const audio = profile === "M2";
		const flash = profile === "Flash";
		const tier = flash ? "720P" : undefined;
		const api = await queue(true, { audio, flash });
		const pending = { ...scope };
		const value = body({ kind: "pending", draft, generation: 1 }, tier);
		expect(projectPending(value, pending)).toBe(true);
		expect(request(value, "review").files[0].stage.mime).toBe("video/mp4");
		const provisional = await api.review(pending, request(value, "review"));
		if (!("token" in provisional)) throw new Error(JSON.stringify(provisional));
		expect(provisional).toMatchObject({
			provisional: true,
			files: [],
			unresolved: ["video properties"],
		});
		expect(provisional.uploadDisclosure.join(" ")).not.toMatch(/video only|source audio/i);
		const file = audio ? await stage(m2Clip()) : await stage(m1Clip(), 1, flash);
		const { accepted, click } = await reviewed(api, file, tier);
		expect(
			await api.submit(accepted, request({ ...click, token: provisional.token }, "submit")),
		).toEqual({ error: "invalid" });
		expect(
			await api.submit({ ...accepted, whenReady: provisional.token }, request(click, "submit")),
		).toMatchObject({
			error: "changed",
			categories: expect.arrayContaining(["disclosure"]),
		});
		await expectUnsent();
	},
);

test("Flash still requires Save and edit price consent when reusing an authorized upload", async () => {
	let scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue(true, { schedule: (job) => scheduled.resolve(job) });
	const file = await stage(m1Clip(), 1, true);
	for (const first of [true, false]) {
		const { review, accepted, click } = await reviewed(api, file, "720P");
		expect(review.batch?.terms.requiresUploadConsent).toBe(first);
		expect(review.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
		expect(review.quote).not.toHaveProperty("advertisedUnitRate");
		const noUploadConsent = { ...accepted, batch: { ...accepted.batch, acceptUploadCost: false } };
		const editor = first ? accepted : noUploadConsent;
		for (const consent of ["acceptTerms", "acceptUnknown"])
			expect(await api.submit(editor, request({ ...click, [consent]: false }, "submit"))).toEqual({
				error: "invalid",
			});
		if (first) {
			const { acceptUnknown: _price, ...missingPrice } = click;
			expect(await api.submit(editor, request(missingPrice, "submit"))).toEqual({
				error: "invalid",
			});
			expect(await api.submit(noUploadConsent, request(click, "submit"))).toEqual({
				error: "stale",
			});
			await expectUnsent();
		}
		const canonical = { ...click, draft: { ...click.draft, resolution: "720p" } };
		const queued = await api.submit(editor, request(canonical, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		expect(await scheduled.promise).toMatchObject({ id: queued.jobId, state: "waiting" });
		scheduled = Promise.withResolvers<ImageJob>();
	}
	expect(endpoints).toEqual([upload, submit, submit]);
	expect(posts).toHaveLength(2);
	for (const post of posts)
		expect(post).toMatchObject({ video_with_roles: [{ role: "reference_video", url: source }] });
});

test("Queue requires both the edit terms and the new upload cost agreement", async () => {
	const api = await queue(true);
	const { accepted, click } = await reviewed(api, await stage());
	const { acceptTerms: _terms, ...missing } = click;
	expect(parseLocalMp4(missing, "submit")).toBeNull();
	expect(parseLocalMp4({ ...click, acceptUnknown: true }, "submit")).toBeNull();
	expect(await api.submit(accepted, request({ ...click, acceptTerms: false }, "submit"))).toEqual({
		error: "invalid",
	});
	const refused = { ...accepted, batch: { ...accepted.batch, acceptUploadCost: false } };
	expect(await api.submit(refused, request(click, "submit"))).toEqual({ error: "stale" });
	await expectUnsent();
});

test("changing the request, its stage identity or the cleaning setting invalidates consent", async () => {
	const api = await queue(true);
	const { accepted, click } = await reviewed(api, await stage());
	const changed = { ...click, draft: { ...click.draft, generate_audio: true } };
	expect(await api.submit(accepted, request(changed, "submit"))).toEqual({ error: "invalid" });
	const replacement = await stage(m1Clip(), 2);
	expect(await api.submit(accepted, request(click, "submit"))).toEqual({
		error: "stale",
		positions: [1],
	});
	const swapped = {
		...click,
		draft: { ...click.draft, frames: [{ kind: "file", stage: replacement }] },
	};
	expect(await api.submit(accepted, request(swapped, "submit"))).toEqual({ error: "invalid" });
	const fresh = await reviewed(api, replacement);
	await mediaCleaning(db).set(false, 0);
	expect(await api.submit(fresh.accepted, request(fresh.click, "submit"))).toEqual({
		error: "changed",
		categories: ["batch"],
	});
	await expectUnsent();
});

// Repeat the two independent 60 fps pictures in the M1 anchor for exactly 15 seconds.
async function fifteenSeconds() {
	const source = await readFile(budgetAnchorPath);
	const [first, second] = fixtureSamples(source);
	const picture = first.subarray(4 + first.readUInt32BE());
	const samples = Array.from({ length: 900 }, (_, i) => (i % 2 ? second : picture));
	const { ftyp, moov } = fixtureLayout({
		source,
		sizes: samples.map((sample) => sample.length),
		chunkCounts: [samples.length],
		fullTables: true,
	});
	return Buffer.concat([ftyp, moov, box("mdat", ...samples)]);
}

test.each([
	{ clean: true, profile: "Standard" },
	{ clean: false, profile: "Standard" },
	{ clean: true, profile: "720P" },
	{ clean: false, profile: "480P" },
] as const)(
	"a 15-second MP4 queues once and replays after restart ($profile, cleaning $clean)",
	async ({ clean, profile }) => {
		if (!clean) await mediaCleaning(db).set(false, 0);
		const tier = profile === "Standard" ? undefined : profile;
		const flash = !!tier;
		const model = flash ? "seedance-2-5-flash" : "seedance-2-5";
		const scheduled = Promise.withResolvers<ImageJob>();
		const api = await queue(true, { schedule: scheduled.resolve });
		const clip = await fifteenSeconds();
		const file = await stage(clip, 1, flash);
		const { review, accepted, click } = await reviewed(api, file, tier);
		expect(review.blockers).toEqual([]);
		expect(review.preview).toMatchObject({ model, resolution: tier === "480P" ? "480p" : "720p" });
		expect(review.uploadDisclosure.join(" ")).toContain("15.000 seconds");
		await expectUnsent();
		if (!clean) {
			expect(review.uploadDisclosure).toContain(
				"The original MP4 keeps its metadata and will be used unchanged.",
			);
			expect(file.digest).toBe(createHash("sha256").update(clip).digest("hex"));
		}
		const queued = await api.submit(accepted, request(click, "submit"));
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		const { jobId } = queued;
		const job = await scheduled.promise;
		if (flash)
			expect(contractRecovery(job.contract)).toMatchObject({
				mode: "business-id",
				flashEdit: true,
			});
		expect(job).toMatchObject({
			id: jobId,
			model,
			state: "waiting",
			task_id: task,
			operation: "video-edit",
			video_terms: JSON.stringify(flash ? review.disclosures : localEditProfile(true).disclosures),
			save_seconds: 15,
		});
		expect(uploads).toEqual([
			{ name: "source.mp4", mime: "video/mp4", size: file.size, digest: file.digest },
		]);
		expect(posts).toEqual([
			{
				model,
				prompt,
				video_operation: "edit",
				duration: -1,
				aspect_ratio: "adaptive",
				resolution: tier === "480P" ? "480p" : "720p",
				generate_audio: tier === "720P",
				output_format: "mp4",
				return_last_frame: false,
				disable_nsfw: false,
				video_with_roles: [{ role: "reference_video", url: source }],
				client_business_id: `siluet-${jobId}`,
			},
		]);
		const { review: reuse } = await reviewed(api, file, tier);
		expect(reuse.batch).toMatchObject({
			status: ["no-expiry"],
			terms: { requiresUploadConsent: false, slots: [{ position: 1, copy: 1, transfer: "share" }] },
		});
		expect(JSON.stringify(reuse)).not.toMatch(/private-source|private-upload|private-copy-id/);
		const directory = db.directory;
		await stop();
		await open(directory);
		time += 6000;
		const restarted = await queue(true, {
			flash,
			readMeasuredFlashEvidence: () => ({ ...measuredFlashEvidence(), page: "f".repeat(64) }),
		});
		expect(await restarted.submit(accepted, request(click, "submit"))).toEqual(queued);
		expect(
			await restarted.submit(accepted, request({ ...click, acceptTerms: false }, "submit")),
		).toEqual({ error: "invalid" });
		if (flash) {
			expect(
				await restarted.submit(accepted, request({ ...click, acceptUnknown: false }, "submit")),
			).toEqual({ error: "invalid" });
		}
		const jobs = await imageJobStore(db).list();
		expect(jobs).toMatchObject([{ id: jobId, state: "waiting", save_seconds: 15 }]);
		expect(events.filter(({ type }) => type === "upload.succeeded")).toMatchObject([
			{ ids: { job: jobId }, detail: { mime: "video/mp4", position: 1, copy: 1 } },
		]);
		const recorded = JSON.stringify({ jobs, events });
		for (const secret of [
			file.handle,
			file.digest,
			"private-fixture-key",
			"private-copy-id",
			"private-source",
			"private-upload",
			"private-prompt",
			directory,
		])
			expect(recorded).not.toContain(secret);
		expect(endpoints).toEqual([upload, submit]);
	},
);

test("an uncertain MP4 edit recovers after restart without repeating either POST", async () => {
	const scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue(true, {
		schedule: scheduled.resolve,
		pin: async () => async (url, init) => {
			const response = await transport(url, init);
			return url === submit ? new Response(null, { status: 503 }) : response;
		},
	});
	const { accepted, click } = await reviewed(api, await stage());
	const queued = await api.submit(accepted, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	const job = await scheduled.promise;
	expect(job).toMatchObject({
		id: queued.jobId,
		state: "unknown",
		file_phase: "edit-unknown",
		business_id: `siluet-${queued.jobId}`,
	});
	const directory = db.directory;
	await stop();
	await open(directory);
	await expectVideoRecovery(db, job, time);
	expect(endpoints).toEqual([upload, submit]);
});

test("recovery after an MP4 upload but before submission sends no edit or lookup", async () => {
	const recovered = Promise.withResolvers<void>();
	const api = await queue(true, {
		pin: async (endpoint) => {
			if (endpoint === submit) {
				await fileAttemptStore(db, "next").recover(time);
				recovered.resolve();
			}
			return transport;
		},
	});
	const { accepted, click } = await reviewed(api, await stage());
	const queued = await api.submit(accepted, request(click, "submit"));
	if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
	await recovered.promise;
	const directory = db.directory;
	await stop();
	await open(directory);
	expect(await imageJobStore(db).get(queued.jobId)).toMatchObject({
		state: "rejected",
		file_stop: "interrupted",
		file_phase: "stored",
		task_id: null,
	});
	const jobs = createJobTracking(db, providerStore(db), { now, fetch: transport });
	try {
		await jobs.resume();
		await jobs.refresh(queued.jobId);
		expect(endpoints).toEqual([upload]);
	} finally {
		await jobs.close();
	}
});

test.each([
	["Standard refuses its uploaded source clip", undefined, true],
	["Standard saves another clip", undefined, false],
	["Flash refuses its uploaded source clip", "720P", true],
	["Flash saves another clip", "720P", false],
] as const)("%s as the result of an edit", async (_, tier, returned) => {
	const scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue(true, { flash: true, schedule: scheduled.resolve });
	const { accepted, click } = await reviewed(api, await stage(m1Clip(), 1, !!tier), tier);
	const submitted = request(click, "submit");
	const queued = await api.submit(accepted, submitted);
	const job = await scheduled.promise;
	const url = returned
		? source.replace("sig=private-upload", "sig=again")
		: "https://files.example.org/edited.mp4";
	expect(await completeFileJob(db, job, time, url)).toEqual(
		returned
			? { library: "unsupported", message: returnedMessage, downloads: 0 }
			: { library: "saved", message: null, downloads: 1 },
	);
	expect(await api.submit(accepted, submitted)).toEqual(queued);
});

test("a lookup after an uncertain edit refuses the uploaded source as the result", async () => {
	const scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue(true, {
		schedule: scheduled.resolve,
		pin: async () => async (url, init) => {
			const response = await transport(url, init);
			return url === submit ? new Response(null, { status: 503 }) : response;
		},
	});
	const { accepted, click } = await reviewed(api, await stage());
	await api.submit(accepted, request(click, "submit"));
	const job = await scheduled.promise;
	expect(job.state).toBe("unknown");
	const url = source.replace("sig=private-upload", "sig=again");
	expect(await completeFileJob(db, job, time, url)).toEqual({
		library: "unsupported",
		message: returnedMessage,
		downloads: 0,
	});
});

describe.each([
	["Standard", undefined],
	["Flash", "720P"],
] as const)("%s", (_, tier) => {
	test.each(signingKeyChanges)(
		"a signing key %s since Review refuses a local clip before its upload",
		async (_, change) => {
			const api = await queue(true, { flash: true });
			const { accepted, click } = await reviewed(api, await stage(m1Clip(), 1, !!tier), tier);
			await db.use((tx) => tx.run(change));
			expect(await api.submit(accepted, request(click, "submit"))).toMatchObject({
				error: "signing-key",
			});
			await expectUnsent();
		},
	);
});
