import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { flashEditOperation } from "../../../shared/media-catalog/registry";
import { parseVideo } from "../../../shared/video-studio/request";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { flashEditReviewEvidence } from "../../providers/toapis/flash-edit";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createVideoAccess } from "../providers/video-access";
import { createVideoQueue } from "../queue/video";
import { createJobTracking } from "./tracking";

const key = flashEditOperation.key;
const source = "https://source-sentinel.example.com/private/take.mp4?sig=flash-fixture#t=2";
const prompt = "Turn the afternoon into a blue-hour dusk.";
const credential = "flash-fixture-key";
const request = {
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: true,
	acceptTerms: true,
	draft: {
		prompt: ` ${prompt} `,
		resolution: "720p",
		generate_audio: true,
		frames: [{ role: "reference_video", url: source }],
	},
};
const primary = "https://93.184.216.34/flash.mp4?secret=primary";
const fallback = "https://93.184.216.34/backup.mp4?secret=fallback";
const expected = "https://api.toapis.com/v1/videos/generations";
const task = { id: "tsk_flash_fixture", object: "generation.task", model: key.model };
const settled = {
	billing: { status: "settled", credits: "4.5", cost_usd: "0.0225" },
	usage: { total_tokens: 87300 },
	generation: { usage: { total_tokens: 1 } },
};
const charge = { status: "settled", credits: "4.5", usd: "0.0225", totalTokens: 87300 } as const;
const complete = {
	...task,
	...settled,
	status: "completed",
	result: { type: "video", data: [{ url: primary }] },
};
const queueBody = {
	model: "seedance-2-5-flash",
	prompt,
	video_operation: "edit",
	duration: -1,
	aspect_ratio: "adaptive",
	resolution: "720p",
	generate_audio: true,
	output_format: "mp4",
	return_last_frame: false,
	disable_nsfw: false,
	video_with_roles: [{ url: source, role: "reference_video" }],
};

let db: Awaited<ReturnType<typeof openRuntimeInstallation>>;
let directory: string;
let now: number;
let jobs: ReturnType<typeof createJobTracking> | undefined;
let saver: ReturnType<typeof createAutoSave> | undefined;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-11T00:00:00Z");
	await providerStore(db).save("toapis", credential, now, false, 0, false, []);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([key.model])})`),
	);
});
afterEach(async () => {
	await saver?.close();
	await jobs?.close();
	await db.close();
	await rm(directory, { recursive: true, force: true });
	saver = undefined;
	jobs = undefined;
});

function fixture() {
	const posts: unknown[] = [];
	const reads: string[] = [];
	const transfers: string[] = [];
	let response = () => Response.json({ ...task, status: "queued" });
	let status: unknown = { ...task, status: "queued" };
	let media = (_url: URL) => new Response(new Uint8Array(h264Aac()));
	const admission = {
		...flashEditReviewEvidence,
		qualified: true,
		page: String(flashEditReviewEvidence.page),
	};
	async function start() {
		const store = providerStore(db);
		const tracking = createJobTracking(db, store, {
			now: () => now,
			random: () => 0,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
				if (init.method === "POST") {
					expect(url).toBe(expected);
					posts.push(JSON.parse(String(init.body)));
					return response();
				}
				expect(url.startsWith(`${expected}/`)).toBe(true);
				reads.push(url);
				return Response.json(status);
			},
			onDelivery: (id, delivery) => saver?.deliver(id, delivery),
		});
		jobs = tracking;
		const saves = createAutoSave(db, {
			now: () => now,
			readForSave: tracking.readForSave,
			readability: store.jobReadability,
			transport: {
				resolve: async () => {
					throw new Error("Unexpected DNS");
				},
				request: async (url, init) => {
					expect(url.origin).toBe("https://93.184.216.34");
					expect(new Headers(init.headers).has("authorization")).toBe(false);
					transfers.push(url.href);
					return media(url);
				},
			},
		});
		saver = saves;
		saves.start();
		const queue = await createVideoQueue(
			db,
			createVideoAccess(db, store),
			tracking.dispatchVideo,
			async () => ({}),
			() => now,
			undefined,
			undefined,
			() => admission,
		);
		return { tracking, saves, queue };
	}
	async function submit(
		queue: Awaited<ReturnType<typeof createVideoQueue>>,
		draft: typeof request.draft = request.draft,
	) {
		const edit = parseVideo({ ...request, draft });
		if (!edit) throw new Error("Invalid Flash fixture");
		const review = await queue.review("owner", edit);
		const input = { ...edit, token: review.token };
		const queued = await queue.submit("owner", input);
		if (!("jobId" in queued) || !queued.jobId) throw new Error(JSON.stringify(queued));
		const id = queued.jobId;
		const row = await imageJobStore(db).get(id);
		if (!row?.business_id) throw new Error("Missing reserved business ID");
		return { id, input, business: row.business_id };
	}
	async function advance() {
		now += 6000;
		await saver?.idle();
	}
	return {
		posts,
		reads,
		transfers,
		admission,
		start,
		submit,
		advance,
		status: (value: unknown) => {
			status = value;
		},
		acknowledge: (value: typeof response) => {
			response = value;
		},
		media: (value: typeof media) => {
			media = value;
		},
		job: async (id: string) => (await jobs?.list())?.find((job) => job.id === id),
	};
}

const galleryBoundary = () => retimeClip(h264Aac(), 8);
const overGalleryBoundary = () => {
	const bytes = galleryBoundary();
	const videoEdit = "moov/trak#0/edts/elst";
	return setField(bytes, videoEdit, 8, payload(bytes, videoEdit).readUInt32BE(8) + 1);
};

test.each([
	["16 seconds", galleryBoundary, "saved"],
	["one presentation tick beyond 16 seconds", overGalleryBoundary, "unsupported"],
] as const)(
	"a Flash claim retains its original Save bound after restart and re-pin at %s",
	async (_, clip, library) => {
		const f = fixture();
		const first = await f.start();
		f.acknowledge(() => new Response(null, { status: 503 }));
		const { id, input, business } = await f.submit(first.queue);
		expect(await f.job(id)).toMatchObject({ state: "unknown" });
		expect((await imageJobStore(db).get(id))?.save_seconds).toBe(15);
		expect(f.posts).toEqual([{ ...queueBody, client_business_id: business }]);
		await first.saves.close();
		await first.tracking.close();
		await db.close();
		db = await openRuntimeInstallation(directory);
		f.admission.page = "0".repeat(64);
		f.admission.qualified = false;
		const restarted = await f.start();
		await restarted.tracking.resume();
		await f.advance();

		f.status({ ...task, model: "seedance-2-5", client_business_id: business, status: "queued" });
		await restarted.tracking.lookup(id);
		expect(await f.job(id)).toMatchObject({ state: "unknown" });
		await f.advance();
		f.status({ ...task, client_business_id: business, status: "queued" });
		await restarted.tracking.lookup(id);
		expect(await f.job(id)).toMatchObject({ state: "waiting", taskId: task.id });
		await f.advance();

		const bytes = clip();
		f.media(() => new Response(new Uint8Array(bytes)));
		f.status(complete);
		await restarted.tracking.refresh(id);
		await restarted.saves.idle();
		expect(await f.job(id)).toMatchObject({ state: "completed", library, billing: charge });
		expect(await restarted.saves.retry(id)).toBe(false);
		expect(await restarted.queue.submit("owner", input)).toEqual({ jobId: id });
		expect(f.posts).toHaveLength(1);
		expect(f.reads).toEqual([
			`${expected}/${business}`,
			`${expected}/${business}`,
			`${expected}/${task.id}`,
		]);
		expect(f.transfers).toEqual([primary]);
		const video = await createGallery(db).openVideo(id);
		try {
			if (library === "saved") expect(await video?.handle.readFile()).toEqual(bytes);
			else expect(video).toBeFalsy();
		} finally {
			await video?.handle.close();
		}
	},
);

const held = [
	["missing result", null],
	["malformed second item", { type: "video", data: [{ url: primary }, null] }],
	["zero items", { type: "video", data: [] }],
	["wrong result type", { data: [{ url: primary }] }],
	["MOV hint", { type: "video", data: [{ url: primary, format: "mov" }] }],
	["invalid format hint", { type: "video", data: [{ url: primary, format: 7 }] }],
	["unusable primary", { type: "video", data: [{ url: "not a URL", fallback_url: fallback }] }],
] as const;
test.each(held)(
	"Flash holds %s before download, preserving the settled charge and usage",
	async (_, result) => {
		const f = fixture();
		const { tracking, saves, queue } = await f.start();
		const { id } = await f.submit(queue);
		await f.advance();
		f.status({ ...complete, result });
		await tracking.refresh(id);
		expect(await f.job(id)).toMatchObject({
			state: "completed",
			library: "unsupported",
			message:
				"The provider did not return a video result Gallery can save. Check provider history.",
			retryable: false,
			billing: charge,
		});
		expect(await saves.retry(id)).toBe(false);
		expect(f.transfers).toEqual([]);
		expect(await createGallery(db).openVideo(id)).toBeFalsy();
		expect(f.posts).toHaveLength(1);
	},
);

for (const kind of ["30 seconds", "a frame above the ordinary edge"] as const) {
	test(`Flash holds a complete MP4 with ${kind}, preserving the charge`, async () => {
		const f = fixture();
		const { tracking, saves, queue } = await f.start();
		const { id } = await f.submit(queue);
		const bytes =
			kind === "30 seconds"
				? retimeClip(h264Aac(), 15)
				: await readFile(
						new URL("../../../../../tests/fixtures/video/h3-max-widescreen.mp4", import.meta.url),
					);
		f.media(() => new Response(new Uint8Array(bytes)));
		await f.advance();
		f.status(complete);
		await tracking.refresh(id);
		await saves.idle();
		expect(await f.job(id)).toMatchObject({
			state: "completed",
			library: "unsupported",
			retryable: false,
			billing: charge,
		});
		expect(await saves.retry(id)).toBe(false);
		expect(f.transfers).toEqual([primary]);
		expect(await createGallery(db).openVideo(id)).toBeFalsy();
		expect(f.posts).toHaveLength(1);
	});
}

test("Flash treats a null format as omitted and verifies the result before Save", async () => {
	const f = fixture();
	const { tracking, saves, queue } = await f.start();
	const { id } = await f.submit(queue);
	f.status({
		...complete,
		result: { type: "video", data: [{ url: primary, format: null }] },
	});
	await f.advance();
	await tracking.refresh(id);
	await saves.idle();
	expect(await f.job(id)).toMatchObject({ library: "saved", billing: charge });
	expect(f.transfers).toEqual([primary]);
	expect(f.posts).toHaveLength(1);
});

test("Flash retains conflicting credit evidence across a USD-only read and restart", async () => {
	const f = fixture();
	const first = await f.start();
	const { id } = await f.submit(first.queue);
	for (const amount of [{ credits: "5" }, { cost_usd: "0.025" }]) {
		await f.advance();
		f.status({ ...complete, result: null, billing: { status: "settled", ...amount } });
		await first.tracking.refresh(id);
	}
	const partial = { ...charge, credits: null, usd: "0.025" };
	expect((await f.job(id))?.billing).toEqual(partial);
	await first.saves.close();
	await first.tracking.close();
	await db.close();
	db = await openRuntimeInstallation(directory);
	const next = await f.start();
	expect((await f.job(id))?.billing).toEqual(partial);
	await f.advance();
	f.status({
		...complete,
		result: null,
		billing: { status: "settled", credits: "6", cost_usd: "0.025" },
	});
	await next.tracking.refresh(id);
	expect((await f.job(id))?.billing).toEqual({
		status: "conflicting",
		totalTokens: charge.totalTokens,
	});
	expect(f.posts).toHaveLength(1);
});

test("Flash keeps reported usage when a later status contradicts a completed edit", async () => {
	const f = fixture();
	const { tracking, queue } = await f.start();
	const { id } = await f.submit(queue);
	await f.advance();
	f.status({ ...complete, result: null });
	await tracking.refresh(id);
	expect((await f.job(id))?.billing).toEqual(charge);

	await f.advance();
	f.status({ ...task, status: "failed" });
	await tracking.refresh(id);
	const job = await f.job(id);
	expect(job).toMatchObject({ state: "completed", library: "unsupported", retryable: false });
	expect(job?.billing).toEqual({ status: "conflicting", totalTokens: charge.totalTokens });
	expect(f.posts).toHaveLength(1);
	expect(f.transfers).toEqual([]);
});

test("Flash treats an expired result as final without any transfer", async () => {
	const f = fixture();
	const { tracking, saves, queue } = await f.start();
	const { id } = await f.submit(queue);
	await f.advance();
	f.status({ ...complete, expires_at: Math.floor(now / 1000) - 1 });
	await tracking.refresh(id);
	expect(await f.job(id)).toMatchObject({
		state: "completed",
		library: "expired",
		retryable: false,
		billing: charge,
	});
	expect(await saves.retry(id)).toBe(false);
	expect(f.transfers).toEqual([]);
	expect(f.posts).toHaveLength(1);
});

test("Flash uses one fallback after each inaccessible primary and retries only the transfer", async () => {
	const f = fixture();
	const { tracking, saves, queue } = await f.start();
	const { id } = await f.submit(queue);
	f.status({
		...complete,
		result: { type: "video", data: [{ url: primary, fallback_url: fallback, format: "MP4" }] },
	});
	f.media(() => new Response(null, { status: 404 }));
	await f.advance();
	await tracking.refresh(id);
	await saves.idle();
	for (const delay of saveBackoff) {
		now += delay;
		saves.recheck();
		await saves.idle();
	}
	expect(await f.job(id)).toMatchObject({
		state: "completed",
		library: "failed",
		retryable: true,
		billing: charge,
	});
	expect(f.transfers).toEqual([primary, fallback, primary, fallback, primary, fallback]);
	f.media((url) =>
		url.href === primary
			? new Response(null, { status: 404 })
			: new Response(new Uint8Array(h264Aac())),
	);
	await f.advance();
	expect(await saves.retry(id)).toBe(true);
	await saves.idle();
	expect(await f.job(id)).toMatchObject({ library: "saved", billing: charge });
	expect(f.transfers.slice(-2)).toEqual([primary, fallback]);
	expect(f.reads.every((url) => url === `${expected}/${task.id}`)).toBe(true);
	expect(f.posts).toHaveLength(1);
});

test("Flash pauses on status identity conflict and redacts unreadable-source failures", async () => {
	const f = fixture();
	const { tracking, queue } = await f.start();
	const { id } = await f.submit(queue);
	await f.advance();
	f.status({ ...complete, task_id: "different_task" });
	await tracking.refresh(id);
	expect(await f.job(id)).toMatchObject({
		state: "waiting",
		tracking: "paused",
		taskId: task.id,
		billing: { status: "unknown" },
		message: "Task identity or status could not be verified. Check provider history.",
	});
	await f.advance();
	f.status({
		...task,
		status: "failed",
		error: { reason: "reference_media_unreadable", message: `${source} ${credential} ${prompt}` },
		billing: { status: "refunded", credits: "0", cost_usd: "0" },
	});
	await tracking.refresh(id);
	const job = await f.job(id);
	expect(job).toMatchObject({
		state: "failed",
		message: "The provider could not read the source clip.",
		billing: { status: "refunded", credits: "0", usd: "0" },
	});
	for (const secret of [source, "source-sentinel", "sig=", credential, prompt])
		expect(JSON.stringify(job)).not.toContain(secret);
	expect(f.transfers).toEqual([]);
	expect(f.posts).toHaveLength(1);
});

test("Flash records a consistent source refusal once, without provider text or retry", async () => {
	const f = fixture();
	const { queue } = await f.start();
	f.acknowledge(() =>
		Response.json(
			{
				success: false,
				error: { code: "invalid_private_assets", type: "invalid_request_error", message: source },
			},
			{ status: 400 },
		),
	);
	const { id, input } = await f.submit(queue, { ...request.draft, resolution: "480p" });
	const job = await f.job(id);
	expect(job).toMatchObject({ state: "rejected", retryable: false });
	expect(job?.message).toContain("readable MP4 or MOV video that is 2–15 seconds");
	expect(job?.message).not.toContain("source-sentinel");
	expect(await queue.submit("owner", input)).toEqual({ jobId: id });
	expect(f.posts).toEqual([
		{ ...queueBody, resolution: "480p", client_business_id: expect.any(String) },
	]);
	expect(f.reads).toEqual([]);
	expect(f.transfers).toEqual([]);
});

test("a throttled Flash submit honors backoff with no automatic POST", async () => {
	const f = fixture();
	const { queue } = await f.start();
	f.acknowledge(() =>
		Response.json(
			{ error: { code: "rate_limit_exceeded", message: source } },
			{ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" } },
		),
	);
	const { id, input } = await f.submit(queue, { ...request.draft, generate_audio: false });
	expect(await f.job(id)).toMatchObject({ throttled: true, submitAfter: now + 30_000 });
	const next = await queue.review("owner", input);
	expect(await queue.submit("owner", { ...input, token: next.token })).toMatchObject({
		error: "cooldown",
		until: now + 30_000,
	});
	expect(await queue.submit("owner", input)).toEqual({ jobId: id });
	expect(f.posts).toEqual([
		{ ...queueBody, generate_audio: false, client_business_id: expect.any(String) },
	]);
	expect(f.reads).toEqual([]);
	expect(f.transfers).toEqual([]);
});
