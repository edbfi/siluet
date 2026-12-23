import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import toapisBundle from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	fixtureLayout,
	fixtureSamples,
	m1Clip,
	mdia,
	stbl,
	trak,
} from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import { m2Clip, trimmedLowRateClip } from "../../../../../tests/fixtures/video/m2-mp4";
import { box, retimeClip, setField } from "../../../../../tests/fixtures/video/mp4-boxes";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import {
	type Mp4StageDescriptor,
	miniMp4ProfileHeader,
} from "../../../shared/media-staging/descriptor";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { findToapisRate } from "../../../shared/pricing/toapis-feed";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { statements } from "../queue/derived-video";
import { derivedVideoWording } from "../queue/derived-video/review";
import { createDraftBatches } from "./draft-batches";
import { parseMiniMp4 } from "./mini-mp4";
import { projectPending } from "./pending";
import { createFileQueue, type FileQueue, type FileQueueOptions } from "./queue";
import { completeFileJob, returnedMessage } from "./video-recovery.fixture";

const key = { ...miniTextKey, operation: "video-reference-to-video" } as const;
const owner = { owner: "creator", session: "mini-mp4-queue" };
const prompt = "Match the lighting in the first clip.";
const options = { resolution: "720p", duration: 8, aspect_ratio: "9:16", generate_audio: false };
const upload = "https://api.toapis.com/v1/uploads/videos";
const submit = "https://api.toapis.com/v1/videos/generations";
const hosted = (n: number) => `https://files.example.org/private-${n}.mp4?sig=private-upload`;
const feeds = decodePricingFeeds(toapisBundle);
const now = () => Date.parse(toapisBundle.observedAt) + 86_400_000;

function scope(count: number) {
	return {
		...owner,
		batch: {
			composer: crypto.randomUUID(),
			revision: 1,
			attachments: Array.from({ length: count }, () => crypto.randomUUID()),
		},
	};
}

const body = (
	...clips: (Mp4StageDescriptor | { kind: "pending"; draft: string; generation: number })[]
) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt,
		options,
		references: clips.map((stage) => ("kind" in stage ? stage : { kind: "file", stage })),
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});

function request(value: unknown, action: "review" | "submit") {
	const parsed = parseMiniMp4(value, action);
	if (!parsed) throw new Error("Expected a valid Mini MP4 request.");
	return parsed;
}

let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let prepare: Awaited<ReturnType<typeof createStreamedMp4Preparation>>;
let batches: ReturnType<typeof createDraftBatches>;
const queues: FileQueue[] = [];
const endpoints: string[] = [];
const uploads: string[] = [];
const posts: unknown[] = [];

const transport: CheckFetch = async (url, init) => {
	endpoints.push(url);
	if (init.method !== "POST") throw new Error("Expected POST.");
	if (url === upload) {
		const form = await new Response(init.body, { headers: init.headers }).formData();
		const file = form.get("file");
		if (!(file instanceof File) || file.type !== "video/mp4")
			throw new Error("Missing multipart MP4.");
		const n = uploads.push(
			createHash("sha256")
				.update(new Uint8Array(await file.arrayBuffer()))
				.digest("hex"),
		);
		return Response.json({
			success: true,
			data: { id: `private-copy-${n}`, url: hosted(n), mime_type: file.type, size: file.size },
		});
	}
	if (url !== submit) throw new Error("Unexpected endpoint.");
	const post = JSON.parse(String(init.body));
	posts.push(post);
	return Response.json({
		id: "mini-mp4-task",
		object: "generation.task",
		model: key.model,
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
	endpoints.length = uploads.length = posts.length = 0;
	await open(await createOwnerDirectory());
	await claimOwner(db, owner.owner, owner.session, now());
	await providerStore(db).save("toapis", "private-fixture-key", now(), false, 0);
	await db.use((tx) =>
		recordSnapshot(tx, {
			origin: "https://api.toapis.com",
			scope: "video",
			revision: 1,
			generation: 1,
			checkedAt: now(),
			result: { outcome: "succeeded", models: [key.model] },
		}),
	);
});
afterEach(async () => {
	await stop();
	await rm(db.directory, { recursive: true, force: true });
});

async function queue(
	overrides: FileQueueOptions = {},
	schedule: (job: ImageJob) => void = () => {},
) {
	const files = await createFileQueue(
		db,
		crypto.randomUUID(),
		stages,
		providerStore(db).credential,
		{ batches, schedule, options: { pin: async () => transport, balance: async () => null } },
		{
			now,
			loadFeeds: async () => feeds,
			...overrides,
		},
	);
	queues.push(files);
	return files.miniMp4;
}

function stage(bytes = m1Clip(), mini = true, draft = crypto.randomUUID()) {
	return prepare(
		new Request("https://studio.test", {
			method: "POST",
			headers: {
				"content-length": String(bytes.length),
				...(mini && { [miniMp4ProfileHeader]: "1" }),
			},
			body: bytes,
		}),
		(media, stop) => stages.put({ ...owner, draft }, media, { ...stop, generation: 1 }),
		() => {},
	);
}

async function reviewed(
	api: FileQueue["miniMp4"],
	editor: ReturnType<typeof scope>,
	...clips: Mp4StageDescriptor[]
) {
	const review = await api.review(editor, request(body(...clips), "review"));
	if (!("token" in review) || !review.batch) throw new Error(JSON.stringify(review));
	const accepted = {
		...editor,
		batch: { ...editor.batch, terms: review.batch.terms, acceptUploadCost: true },
	};
	const click = {
		...body(...review.files.map(({ stage }) => stage)),
		token: review.token,
		acceptTerms: true,
		acceptUnknown: true,
	};
	return { review, accepted, click };
}

async function expectUnsent() {
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(endpoints).toEqual([]);
}

test("Mini MP4 Review and a signed Queue require all three qualifications", async () => {
	const editor = scope(1);
	const clip = await stage(retimeClip(m1Clip(), 1, 2));
	const { accepted, click, review } = await reviewed(await queue(), editor, clip);
	expect(review.references).toEqual(["Video reference · local MP4"]);
	for (const gate of ["localMp4Qualified", "localMp4AudioQualified", "localMiniMp4Qualified"]) {
		const held = await queue({ [gate]: false });
		expect(await held.review(editor, request(body(clip), "review"))).toEqual({ error: "invalid" });
		expect(await held.submit(accepted, request(click, "submit"))).toEqual({ error: "invalid" });
	}
	await expectUnsent();
});

// Keep movie and media on the same 12 kHz clock so one extra tick rounds to 7.000 s.
function sevenSeconds(extra: 0 | 1, trimmed: boolean) {
	const presented = trimmed ? 24_000 : 84_000 + extra;
	const source = readFileSync(budgetAnchorPath);
	const [first, second] = fixtureSamples(source);
	const picture = first.subarray(4 + first.readUInt32BE());
	const samples = Array.from({ length: 420 }, (_, i) => (i % 2 ? second : picture));
	const { ftyp, moov } = fixtureLayout({
		source,
		sizes: samples.map((sample) => sample.length),
		chunkCounts: [samples.length],
		fullTables: true,
	});
	let movie = setField(moov, "moov/mvhd", 12, 12_000);
	movie = setField(movie, "moov/mvhd", 16, presented);
	movie = setField(movie, `${trak}/tkhd`, 20, presented);
	movie = setField(movie, `${trak}/edts/elst`, 8, presented);
	movie = setField(movie, `${mdia}/mdhd`, 16, 84_000 + extra);
	movie = setField(movie, `${stbl}/stts`, 4 + 8 * samples.length, 200 + extra);
	return Buffer.concat([ftyp, movie, box("mdat", ...samples)]);
}

test("a 2 s edit hiding 15 s of 8 kHz audio leaves no room for another 2 s clip", async () => {
	const api = await queue();
	const pair = body(await stage(trimmedLowRateClip()), await stage(retimeClip(m1Clip(), 1, 2)));
	expect(await api.review(scope(2), request(pair, "review"))).toEqual({ error: "invalid" });
	await expectUnsent();
});

test("repeats count toward 15 s even when rounding or a short edit hides one extra tick", async () => {
	const api = await queue();
	const four = await stage();
	const editor = scope(3);
	const { accepted, click } = await reviewed(
		api,
		editor,
		four,
		four,
		await stage(sevenSeconds(0, false)),
	);
	for (const trimmed of [false, true]) {
		const over = body(four, four, await stage(sevenSeconds(1, trimmed)));
		expect(await api.review(editor, request(over, "review"))).toEqual({ error: "invalid" });
		expect(await api.submit(accepted, request({ ...click, draft: over.draft }, "submit"))).toEqual({
			error: "invalid",
		});
	}
	await expectUnsent();
});

test("Mini refuses standard MP4 stages and a changed file before uploading the first slot", async () => {
	const api = await queue();
	const first = await stage();
	const standard = await stage(m1Clip(), false);
	const editor = scope(2);
	expect(await api.review(editor, request(body(first, standard), "review"))).toEqual({
		error: "invalid",
	});
	const second = await stage(m2Clip());
	const { accepted, click } = await reviewed(api, editor, first, second);
	const swapped = { ...click, draft: body(first, standard).draft };
	expect(await api.submit(accepted, request(swapped, "submit"))).toEqual({ error: "invalid" });
	const path = join(db.directory, "scratch", "av", second.handle);
	const bytes = await Bun.file(path).bytes();
	bytes[bytes.length - 1] ^= 1;
	await Bun.write(path, bytes);
	expect(await api.submit(accepted, request(click, "submit"))).toEqual({
		error: "stale",
		positions: [2],
	});
	await expectUnsent();
});

test("a delayed second MP4 needs fresh consent after its measurements arrive", async () => {
	const api = await queue();
	const editor = scope(2);
	const first = await stage();
	const draft = crypto.randomUUID();
	const value = body(first, { kind: "pending", draft, generation: 1 });
	const pending = { ...editor };
	expect(projectPending(value, pending)).toBe(true);
	const provisional = await api.review(pending, request(value, "review"));
	if (!("token" in provisional)) throw new Error(JSON.stringify(provisional));
	expect(provisional).toMatchObject({
		provisional: true,
		files: [{ position: 1, stage: first }],
		unresolved: expect.arrayContaining(["video properties", "upload count"]),
	});
	const { accepted, click } = await reviewed(
		api,
		editor,
		first,
		await stage(m2Clip(), true, draft),
	);
	expect(
		await api.submit(accepted, request({ ...click, token: provisional.token }, "submit")),
	).toEqual({ error: "invalid" });
	expect(
		await api.submit({ ...accepted, whenReady: provisional.token }, request(click, "submit")),
	).toMatchObject({ error: "changed", categories: expect.arrayContaining(["disclosure"]) });
	await expectUnsent();
});

test("Queue binds the ordered MP4 slots, review terms and separate cost consents", async () => {
	const api = await queue();
	const first = await stage();
	const second = await stage(m2Clip());
	const { accepted, click } = await reviewed(api, scope(2), first, second);
	const { acceptTerms: _terms, ...missing } = click;
	for (const altered of [
		missing,
		{ ...click, acceptUnknown: false },
		{ ...click, draft: body(second, first).draft },
	]) {
		expect(await api.submit(accepted, request(altered, "submit"))).toEqual({ error: "invalid" });
	}
	const refused = { ...accepted, batch: { ...accepted.batch, acceptUploadCost: false } };
	expect(await api.submit(refused, request(click, "submit"))).toEqual({ error: "stale" });
	const revised = await queue({
		videoWording: (...args) => ({
			...derivedVideoWording(...args),
			output: "Revised output terms.",
		}),
	});
	expect(await revised.submit(accepted, request(click, "submit"))).toEqual({ error: "stale" });
	await mediaCleaning(db).set(false, 0);
	expect(await api.submit(accepted, request(click, "submit"))).toMatchObject({
		error: "changed",
		categories: ["batch"],
	});
	await expectUnsent();
});

test.each([{ clean: true }, { clean: false }])(
	"exactly 15 seconds keeps three roles, uploads twice and replays after restart (cleaning $clean)",
	async ({ clean }) => {
		if (!clean) await mediaCleaning(db).set(false, 0);
		const scheduled = Promise.withResolvers<ImageJob>();
		const api = await queue({}, scheduled.resolve);
		const four = await stage(m2Clip());
		const seven = await stage(sevenSeconds(0, true));
		// Check both a repeated handle and a separate attachment with identical prepared bytes.
		const repeat = clean ? four : await stage(m2Clip());
		const { review, accepted, click } = await reviewed(api, scope(3), four, seven, repeat);
		const rate =
			feeds.toapis &&
			findToapisRate(feeds.toapis, key.model, {
				resolution: options.resolution,
				has_video_input: "true",
			});
		if (!rate) throw new Error("Missing Mini rate for video input.");
		expect(review).toMatchObject({
			blockers: [],
			requiresConsent: true,
			uploadEndpoint: upload,
			uploads: 2,
			references: [1, 2, 3].map((n) => `Video reference ${n} · local MP4`),
			files: [
				{ position: 1, stage: four },
				{ position: 2, stage: seven },
				{ position: 3, stage: repeat },
			],
			quote: {
				status: "unknown",
				reason: "token-usage-unknown",
				advertisedUnitRate: { unit: "million-total-tokens", usd: rate.usd },
			},
			batch: { terms: { requiresUploadConsent: true } },
		});
		const disclosure = review.uploadDisclosure.join(" ");
		for (const phrase of [
			"AAC-LC",
			"Video reference 1 · 4.000 seconds",
			"Video reference 2 · 2.000 seconds",
			"Video reference 2 counts as 7.000 seconds",
			"Video reference 3 · 4.000 seconds",
			clean ? "without re-encoding" : "metadata",
		])
			expect(disclosure).toContain(phrase);
		const terms = statements(review.wording);
		const text = terms.join(" ");
		expect(text).toMatch(/number/i);
		expect(text).toMatch(/repeat/i);
		expect(text).toContain("soundtrack");
		expect(text).not.toMatch(/public video|never opens|does not enforce|signed query/);
		const submitted = request(click, "submit");
		const queued = await api.submit(accepted, submitted);
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		const { jobId } = queued;
		const job = await scheduled.promise;
		expect(job).toMatchObject({
			id: jobId,
			state: "waiting",
			task_id: "mini-mp4-task",
			operation: key.operation,
			business_id: `siluet-${jobId}`,
			file_references: 3,
			save_seconds: 15,
		});
		expect(JSON.parse(job.contract ?? "{}")).toMatchObject({ references: 3 });
		expect(JSON.parse(job.video_terms ?? "null")).toEqual(terms);
		expect(uploads).toEqual([four.digest, seven.digest]);
		expect(posts).toEqual([
			{
				...options,
				disable_nsfw: false,
				return_last_frame: false,
				model: key.model,
				prompt,
				video_with_roles: [1, 2, 1].map((n) => ({ role: "reference_video", url: hosted(n) })),
				client_business_id: `siluet-${jobId}`,
			},
		]);
		expect(await api.submit(accepted, submitted)).toEqual(queued);
		const directory = db.directory;
		await stop();
		await open(directory);
		const restarted = await queue();
		expect(await restarted.submit(accepted, submitted)).toEqual(queued);
		expect(
			await restarted.submit(accepted, request({ ...click, acceptUnknown: false }, "submit")),
		).toEqual({ error: "invalid" });
		const history = await imageJobStore(db).list();
		expect(history).toMatchObject([{ id: jobId, file_references: 3, save_seconds: 15 }]);
		const recorded = JSON.stringify(history);
		for (const secret of [
			four.handle,
			four.digest,
			seven.handle,
			seven.digest,
			repeat.handle,
			prompt,
			directory,
			"files.example.org",
			"private-",
			"4.000 seconds",
			"854 × 480",
			"7.000 seconds",
		])
			expect(recorded).not.toContain(secret);
		expect(endpoints).toEqual([upload, upload, submit]);
	},
);

test.each([
	["refuses its uploaded MP4", true],
	["saves another clip", false],
] as const)("Mini %s as the result", async (_, returned) => {
	const scheduled = Promise.withResolvers<ImageJob>();
	const api = await queue({}, scheduled.resolve);
	const { accepted, click } = await reviewed(api, scope(1), await stage(m2Clip()));
	const submitted = request(click, "submit");
	const queued = await api.submit(accepted, submitted);
	const job = await scheduled.promise;
	const url = returned
		? hosted(1).replace("sig=private-upload", "sig=again")
		: "https://files.example.org/result.mp4";
	expect(await completeFileJob(db, job, now(), url)).toEqual(
		returned
			? { library: "unsupported", message: returnedMessage, downloads: 0 }
			: { library: "saved", message: null, downloads: 1 },
	);
	// The same accepted click still finds its job.
	expect(await api.submit(accepted, submitted)).toEqual(queued);
});
