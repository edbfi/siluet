import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { exifOrientation } from "../../../../../tests/fixtures/local-image";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { miniLocalFrameKey as key } from "../../../shared/media-catalog/toapis-video-rows";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { fileAttemptStore } from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { sendToapisFileVideo } from "../../providers/toapis/file-edit";
import { createAutoSave } from "../gallery/auto-save";
import { createJobTracking } from "../jobs/tracking";
import { createMediaPreparation } from "../media-cleanup/preparation";
import { type DerivedVideoRows, derivedVideoRows } from "../queue/derived-video";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const scope = { owner: "owner", session: "test-session" };
const receipt = "https://uploads.example.net/start.png?sig=one#start";
const result = "https://cdn.example.net/primary.mp4?sig=primary";
const fallback = "https://cdn.example.net/fallback.mp4?sig=fallback";
const upload = "https://api.toapis.com/v1/uploads/images";
const generation = "https://api.toapis.com/v1/videos/generations";
const fixtureKey = "fixture-key";
const fixtureTask = "task-1";
const fixtureBody = (stage: StageDescriptor) => ({
	operationKey: key,
	draft: {
		model: key.model,
		operation: key.operation,
		prompt: "  A wave of reeds.  ",
		options: { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: false },
		frames: [{ kind: "file", stage }],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
function frameRequest(value: unknown, action: "review" | "submit") {
	const parsed = parseFileRequest(value, action);
	if (!parsed || !("derivedVideoFile" in parsed) || parsed.referenceFiles)
		throw new Error("Expected a local-frame request.");
	return parsed;
}
const task = (business: string, fields: Record<string, unknown> = {}) =>
	Response.json({
		id: fixtureTask,
		object: "generation.task",
		model: key.model,
		client_business_id: business,
		status: "queued",
		...fields,
	});
const done = (business: string, expiry: number, fallbackUrl?: string) =>
	task(business, {
		status: "completed",
		expires_at: Math.floor(expiry / 1000),
		result: { type: "video", data: [{ url: result, fallback_url: fallbackUrl, format: "mp4" }] },
	});
const uploadSuccess = (file: File, url: string, fields: Record<string, unknown> = {}) =>
	Response.json({
		success: true,
		data: { id: "image-1", url, mime_type: file.type, size: file.size, ...fields },
	});

async function openFixture() {
	const directory = await createOwnerDirectory();
	// Use a date close to the test process for upload receipts. The adapter checks wall-clock expiry.
	const start = Date.now();
	const hooks = {
		now: start,
		replyUpload: (file: File) => uploadSuccess(file, receipt),
		replyPost: (business: string) => task(business),
		replyStatus: () => task("fixture"),
		replyDownload: (_url: URL) => new Response(new Uint8Array(h264Aac())),
		beforeGeneration: () => {},
		beforeMultipart: () => undefined as Response | undefined,
	};
	const calls = {
		uploads: [] as { bytes: Buffer; name: string; mime: string }[],
		posts: [] as string[],
		status: [] as string[],
		downloads: [] as string[],
	};
	const asOf = new Date(start).toISOString().replace(/\.\d{3}Z$/, "Z");
	const feeds = decodePricingFeeds(
		toapisFeed({
			...toapisSnapshot,
			observedAt: asOf,
			models: {
				...toapisSnapshot.models,
				[key.model]: { ...toapisSnapshot.models["seedance-2-5"], source: key.model },
			},
			rates: [
				...toapisSnapshot.rates,
				{
					model: key.model,
					tier: { resolution: "720p", has_video_input: "false" },
					usd: "1.88806",
				},
				{ model: key.model, tier: { resolution: "720p", has_video_input: "true" }, usd: "9.99" },
			],
		}),
	);
	let db = await openRuntimeInstallation(directory);
	await claimOwner(db, scope.owner, scope.session, start);
	await providerStore(db).save("toapis", fixtureKey, start, false, 0, false, []);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${start},'succeeded',${JSON.stringify([key.model])})`),
	);
	async function open(nonce: string, buffers?: number, videoRows?: DerivedVideoRows) {
		const credentials = providerStore(db);
		const stages = await openTestStages(db, { now: () => hooks.now, buffers });
		const read: CheckFetch = async (url, init) => {
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${fixtureKey}`);
			if (init.method === "GET") {
				calls.status.push(url);
				return hooks.replyStatus();
			}
			if (url === upload) {
				const premature = hooks.beforeMultipart();
				if (premature) return premature;
				const body = await new Response(init.body, { headers: init.headers }).formData();
				expect([...body.keys()]).toEqual(["file"]);
				const file = body.get("file");
				if (!(file instanceof File)) throw new Error("Missing multipart image.");
				calls.uploads.push({
					bytes: Buffer.from(await file.arrayBuffer()),
					name: file.name,
					mime: file.type,
				});
				return hooks.replyUpload(file);
			}
			expect(url).toBe(generation);
			const post = String(init.body);
			calls.posts.push(post);
			return hooks.replyPost(JSON.parse(post).client_business_id);
		};
		const jobs = createJobTracking(db, credentials, {
			now: () => hooks.now,
			random: () => 0,
			scheduleRead: () => () => {},
			fetch: read,
			onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
		});
		const autoSave = createAutoSave(db, {
			readForSave: jobs.readForSave,
			readability: credentials.jobReadability,
			now: () => hooks.now,
			transport: {
				resolve: async (host) => {
					expect(host).toBe("cdn.example.net");
					return "93.184.216.34";
				},
				request: async (url) => {
					calls.downloads.push(url.pathname);
					return hooks.replyDownload(url);
				},
			},
		});
		const dispatch = fileDispatcher(db, nonce, jobs.schedule, {
			now: () => hooks.now,
			random: () => 0,
			// Each wait passes at once on the fixture clock.
			sleep: async (ms) => {
				hooks.now += Math.max(0, ms);
			},
			pin: async () => read,
			toapisVideo(...args) {
				hooks.beforeGeneration();
				return sendToapisFileVideo(...args);
			},
		});
		const queue = await createFileQueue(db, nonce, stages, credentials.credential, dispatch, {
			now: () => hooks.now,
			loadFeeds: async () => feeds,
			videoRows,
			inventory: {
				review: async () => {
					throw new Error("Review attempted a live inventory call.");
				},
			},
		});
		await fileAttemptStore(db, nonce).recover(hooks.now);
		await jobs.resume();
		autoSave.start();
		return { stages, queue, jobs, autoSave };
	}
	let runtime = await open("first-runtime");
	async function stop() {
		await runtime.queue.close();
		await runtime.jobs.close();
		await runtime.autoSave.close();
		await db.close();
	}
	return {
		hooks,
		calls,
		get runtime() {
			return runtime;
		},
		get db() {
			return db;
		},
		async reopen({ buffers, videoRows }: { buffers?: number; videoRows?: DerivedVideoRows } = {}) {
			await stop();
			db = await openRuntimeInstallation(directory);
			runtime = await open(crypto.randomUUID(), buffers, videoRows);
		},
		async close() {
			await stop();
			await rm(directory, { recursive: true, force: true });
		},
		async stage(raw: Uint8Array = referencePng) {
			const prepare = createMediaPreparation(db);
			return prepare(raw, new AbortController().signal, async (media) => ({
				bytes: Buffer.from(media.bytes),
				stage: await runtime.stages.put({ ...scope, draft: crypto.randomUUID() }, media),
			}));
		},
		async review(stage: StageDescriptor) {
			const request = fixtureBody(stage);
			const review = await runtime.queue.frames.review(scope, frameRequest(request, "review"));
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			const reviewed = { ...fixtureBody(review.files[0].stage), token: review.token };
			return {
				review,
				reviewed,
				click: frameRequest({ ...reviewed, acceptTerms: true, acceptUnknown: true }, "submit"),
			};
		},
		async settled(id: string) {
			for (let retry = 0; retry < 200; retry++) {
				const job = await imageJobStore(db).get(id);
				if (job && ["waiting", "rejected", "unknown"].includes(job.state)) return job;
				await Bun.sleep(5);
			}
			throw new Error("The Mini attempt did not settle.");
		},
		async submit(click: ReturnType<typeof frameRequest>) {
			const claimed = await runtime.queue.frames.submit(scope, click);
			if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
			return this.settled(claimed.jobId);
		},
		async deliver() {
			await Bun.sleep(5);
			await runtime.autoSave.idle();
		},
	};
}

async function withFixture(
	run: (fixture: Awaited<ReturnType<typeof openFixture>>) => Promise<void>,
) {
	const fixture = await openFixture();
	try {
		await run(fixture);
	} finally {
		await fixture.close();
	}
}

test.each(["png", "jpeg"] as const)(
	"Mini reviews a local %s offline and sends its exact bytes before one video",
	(format) =>
		withFixture(async (api) => {
			const raw = await sharp({
				create: { width: 250, height: 100, channels: 3, background: "#427399" },
			})
				.toFormat(format)
				.toBuffer();
			const sideways =
				format === "jpeg"
					? Buffer.concat([raw.subarray(0, 2), exifOrientation(6), raw.subarray(2)])
					: raw;
			const { stage, bytes } = await api.stage(sideways);
			expect(stage.transform).toBe(format === "jpeg" ? "reencoded-rotation" : "none");
			const { review, reviewed, click } = await api.review(stage);
			const { queue } = api.runtime;
			expect(review.blockers).toEqual([]);
			expect(review.requiresConsent).toBe(true);
			expect(review.quote).toMatchObject({
				status: "unknown",
				advertisedUnitRate: { usd: "1.88806" },
			});
			expect(review.frames).toEqual(["Starting frame · local file"]);
			expect(review.wording.framing).toContain(format === "jpeg" ? "100 × 250" : "250 × 100");
			expect(review.preview).toHaveProperty("image_with_roles", [
				{ role: "first_frame", url: "[Starting frame upload]" },
			]);
			const secondReview = await api.review(stage);
			for (const consent of [{ acceptTerms: true }, { acceptUnknown: true }]) {
				expect(
					await queue.frames.submit(scope, frameRequest({ ...reviewed, ...consent }, "submit")),
				).toEqual({ error: "invalid" });
			}
			expect(api.calls).toEqual({ uploads: [], posts: [], status: [], downloads: [] });
			const [one, two, contender] = await Promise.all([
				queue.frames.submit(scope, click),
				queue.frames.submit(scope, click),
				queue.frames.submit(scope, secondReview.click),
			]);
			const accepted = [one, contender].filter((answer) => "jobId" in answer);
			expect(one).toEqual(two);
			expect(accepted).toHaveLength(1);
			const [claim] = accepted;
			if (!("jobId" in claim)) throw new Error(JSON.stringify(accepted));
			const job = await api.settled(claim.jobId);
			expect(job).toMatchObject({
				file_phase: "edit-recorded",
				save_seconds: 15,
				accepted_unknown: 1,
				task_id: fixtureTask,
			});
			expect(api.calls.uploads).toEqual([
				{
					bytes,
					name: format === "jpeg" ? "reference.jpg" : "reference.png",
					mime: `image/${format}`,
				},
			]);
			expect(api.calls.posts).toEqual([
				JSON.stringify({
					duration: 10,
					resolution: "720p",
					aspect_ratio: "16:9",
					generate_audio: false,
					disable_nsfw: false,
					return_last_frame: false,
					model: key.model,
					prompt: "A wave of reeds.",
					image_with_roles: [{ role: "first_frame", url: receipt }],
					client_business_id: `siluet-${job.id}`,
				}),
			]);
			expect(JSON.stringify(job)).not.toContain(receipt);
			expect(await api.runtime.stages.reviewAll(scope, [stage], 0)).toEqual({ stale: [0] });
			await providerStore(api.db).remove("toapis");
			await api.reopen({ videoRows: { ...derivedVideoRows, row: () => undefined } });
			const replay = "jobId" in one ? click : secondReview.click;
			expect(await api.runtime.queue.frames.submit(scope, replay)).toEqual({ jobId: job.id });
			expect(
				await api.runtime.queue.frames.submit(scope, { ...replay, acceptUnknown: false }),
			).toEqual({ error: "invalid" });
			expect(api.calls.uploads).toHaveLength(1);
			expect(api.calls.posts).toHaveLength(1);
		}),
);

test("Mini refuses nearest exterior aspect ratios, a changed stage, a busy buffer and adjacent file variants", () =>
	withFixture(async (api) => {
		for (const [width, height] of [
			[251, 100],
			[100, 251],
		]) {
			const { stage } = await api.stage(
				await sharp({ create: { width, height, channels: 3, background: "red" } })
					.png()
					.toBuffer(),
			);
			expect(
				await api.runtime.queue.frames.review(scope, frameRequest(fixtureBody(stage), "review")),
			).toMatchObject({ error: "frame-shape", width, height });
		}
		const { stage } = await api.stage();
		const { click, reviewed } = await api.review(stage);
		const replacement = await api.stage();
		const changed = {
			...fixtureBody(replacement.stage),
			token: reviewed.token,
			acceptUnknown: true,
			acceptTerms: true,
		};
		expect(await api.runtime.queue.frames.submit(scope, frameRequest(changed, "submit"))).toEqual({
			error: "invalid",
		});
		await api.runtime.stages.discardDraft({ ...scope, draft: stage.draft });
		expect(await api.runtime.queue.frames.submit(scope, click)).toMatchObject({ error: "stale" });
		const draft = fixtureBody(replacement.stage);
		const webp = fixtureBody({ ...replacement.stage, mime: "image/webp", transform: "none" });
		expect(parseFileRequest(webp, "review")).toBeNull();
		expect(parseFileRequest({ ...changed, draft: webp.draft }, "submit")).toBeNull();
		for (const [changedKey, frames] of [
			[{ ...key, model: "seedance-2-mini-global" }, draft.draft.frames],
			[
				{ ...key, operation: "first-and-last-frame-to-video" },
				[...draft.draft.frames, "https://end.example.net/end.png"],
			],
			[{ ...key, operation: "text-to-video" }, draft.draft.frames],
		] as const) {
			expect(
				parseFileRequest({
					...draft,
					operationKey: changedKey,
					draft: {
						...draft.draft,
						operation: changedKey.operation,
						model: changedKey.model,
						frames,
					},
				}),
			).toBeNull();
		}
		await api.reopen({ buffers: 1 });
		const later = await api.stage();
		const busy = await api.review(later.stage);
		expect(await api.runtime.queue.frames.submit(scope, busy.click)).toEqual({ error: "busy" });
		expect(await api.runtime.jobs.list()).toEqual([]);
		expect(api.calls).toEqual({ uploads: [], posts: [], status: [], downloads: [] });
	}));

test("Mini keeps the original only under the signed cleaning setting and refuses stale access or tampered bytes", () =>
	withFixture(async (api) => {
		await mediaCleaning(api.db).set(false, 0);
		const { stage } = await api.stage();
		expect(stage.transform).toBe("original");
		const first = await api.review(stage);
		expect(first.review.uploadDisclosure.join(" ")).toContain("Not cleaned.");
		await api.db.use((tx) =>
			tx.run(
				sql`UPDATE provider_inventory SET checked_at=${api.hooks.now - 1000} WHERE scope='video'`,
			),
		);
		expect(await api.runtime.queue.frames.submit(scope, first.click)).toEqual({ error: "stale" });
		const current = await api.review(stage);
		const changed = Buffer.from(referencePng);
		changed[0] ^= 0xff;
		await writeFile(join(api.runtime.stages.directory, stage.handle), changed);
		expect(await api.runtime.queue.frames.submit(scope, current.click)).toMatchObject({
			error: "stale",
		});
		expect(await api.runtime.jobs.list()).toEqual([]);
		expect(api.calls).toEqual({ uploads: [], posts: [], status: [], downloads: [] });
	}));

test.each([
	{ name: "exact URL limit", kind: "boundary", expected: "edit-recorded" },
	{ name: "overlong URL", kind: "long", expected: "stored" },
	{ name: "unusable HTTPS receipt", kind: "unusable", expected: "stored" },
	{ name: "mismatching file size", kind: "mismatch", expected: "stored" },
	{ name: "expired receipt", kind: "expired", expected: "stored" },
	{ name: "receipt expires after the generation marker", kind: "guard", expected: "stored" },
	{ name: "upload refusal", kind: "rejection", expected: "upload-rejected" },
	{ name: "upload throttle", kind: "throttle", expected: "upload-unknown" },
	{ name: "truncated multipart consumption", kind: "premature", expected: "upload-unknown" },
] as const)("Mini $name preserves the send boundaries", ({ kind, expected }) =>
	withFixture(async (api) => {
		const { hooks, calls } = api;
		const expiry = hooks.now + 60_000;
		const atLimit = `https://uploads.example.net/${"x".repeat(2048 - "https://uploads.example.net/".length)}`;
		hooks.replyUpload = (file) => {
			switch (kind) {
				case "boundary":
					return uploadSuccess(file, atLimit, { expires_at: "2026-01-01T10:00:00" });
				case "long":
					return uploadSuccess(file, `${atLimit}x`);
				case "unusable":
					return uploadSuccess(file, "https://uploads.example.net:8443/path");
				case "mismatch":
					return uploadSuccess(file, receipt, { size: file.size + 1 });
				case "expired":
					return uploadSuccess(file, receipt, {
						expires_at: new Date(hooks.now - 1000).toISOString(),
					});
				case "guard":
					return uploadSuccess(file, receipt, { expires_at: new Date(expiry).toISOString() });
				case "rejection":
					return Response.json({ success: false }, { status: 400 });
				case "throttle":
					return Response.json({ success: false }, { status: 429 });
				default:
					return uploadSuccess(file, receipt);
			}
		};
		if (kind === "guard")
			hooks.beforeGeneration = () => {
				hooks.now = expiry;
			};
		let premature = 0;
		if (kind === "premature")
			hooks.beforeMultipart = () => {
				premature++;
				return Response.json({
					success: true,
					data: { id: "image-1", url: receipt, mime_type: "image/png", size: referencePng.length },
				});
			};
		const { click } = await api.review((await api.stage()).stage);
		const job = await api.submit(click);
		expect(job.file_phase).toBe(expected);
		// A throttle and a success before the whole body are retried to the sixth sent attempt.
		if (kind === "premature") expect([premature, calls.uploads.length]).toEqual([6, 0]);
		else expect(calls.uploads).toHaveLength(kind === "throttle" ? 6 : 1);
		if (kind === "boundary") {
			expect(JSON.parse(calls.posts[0]).image_with_roles).toEqual([
				{ url: atLimit, role: "first_frame" },
			]);
			return;
		}
		expect(calls.posts).toEqual([]);
		if (kind === "guard") {
			expect(job.file_stop).toBe("expired-link");
			expect(
				await api.db.use((tx) =>
					tx.all(sql`SELECT kind FROM provider_start WHERE provider='toapis'`),
				),
			).toHaveLength(0);
		}
		await api.reopen();
		hooks.now += 6000;
		await api.runtime.jobs.lookup(job.id);
		await api.runtime.jobs.refresh(job.id);
		expect((await api.runtime.jobs.list())[0]).toMatchObject({
			canLookup: false,
			filePhase: expected,
		});
		expect(await api.runtime.queue.frames.submit(scope, click)).toEqual({ jobId: job.id });
		expect(calls.status).toEqual([]);
		expect(calls.posts).toEqual([]);
	}),
);

test("Mini records confirmed generation rejection separately from upload and a throttle blocks a new claim", () =>
	withFixture(async (api) => {
		api.hooks.replyPost = () =>
			Response.json(
				{ error: { code: "invalid_private_assets", message: receipt } },
				{ status: 400 },
			);
		const first = await api.review((await api.stage()).stage);
		const rejected = await api.submit(first.click);
		expect(rejected).toMatchObject({
			state: "rejected",
			file_phase: "edit-recorded",
			rejection: "media-input",
		});
		const [summary] = await api.runtime.jobs.list();
		expect(summary.message).toBe(
			"The Starting frame uploaded successfully. ToAPIs refused it before creating a video task.",
		);
		expect(JSON.stringify(summary)).not.toContain(receipt);
		api.hooks.replyPost = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{
					status: 429,
					headers: { "X-RateLimit-Category": "async_submit", "Retry-After": "30" },
				},
			);
		const second = await api.review((await api.stage()).stage);
		const throttled = await api.submit(second.click);
		expect(throttled).toMatchObject({ state: "unknown", file_phase: "edit-unknown", throttle: 1 });
		const { stage } = await api.stage();
		const third = await api.review(stage);
		expect(await api.runtime.queue.frames.submit(scope, third.click)).toEqual({
			error: "cooldown",
			until: api.hooks.now + 30_000,
		});
		expect(await imageJobStore(api.db).list()).toHaveLength(2);
		expect(api.calls.posts).toHaveLength(2);
		expect(api.calls.uploads).toHaveLength(2);
		api.hooks.now += 30_000;
		api.hooks.replyPost = (business) => task(business);
		expect(await api.submit(third.click)).toMatchObject({ file_phase: "edit-recorded" });
		expect(api.calls.posts).toHaveLength(3);
		expect(api.calls.uploads).toHaveLength(3);
	}));

test("Mini recovers a matching business ID after an uncertain generation and skips an expired result", () =>
	withFixture(async (api) => {
		api.hooks.replyPost = () => new Response(null, { status: 503 });
		const { click } = await api.review((await api.stage()).stage);
		const job = await api.submit(click);
		const business = `siluet-${job.id}`;
		expect(job).toMatchObject({
			state: "unknown",
			file_phase: "edit-unknown",
			business_id: business,
		});
		await api.reopen();
		api.hooks.now += 6000;
		api.hooks.replyStatus = () => task("wrong-business");
		await api.runtime.jobs.lookup(job.id);
		expect((await api.runtime.jobs.list())[0]).toMatchObject({
			state: "unknown",
			canLookup: true,
			taskId: null,
		});
		api.hooks.now += 6000;
		api.hooks.replyStatus = () => done(business, api.hooks.now - 1000, fallback);
		await api.runtime.jobs.lookup(job.id);
		await api.deliver();
		expect((await api.runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "expired",
			taskId: fixtureTask,
			filePhase: "edit-recorded",
		});
		expect(api.calls.status).toEqual([`${generation}/${business}`, `${generation}/${business}`]);
		expect(api.calls.downloads).toEqual([]);
		expect(api.calls.uploads).toHaveLength(1);
		expect(api.calls.posts).toHaveLength(1);
	}));

test("Mini retries a failed result download on the same task and uses fallback only after the primary", () =>
	withFixture(async (api) => {
		const { click } = await api.review((await api.stage()).stage);
		const job = await api.submit(click);
		const business = `siluet-${job.id}`;
		api.hooks.replyStatus = () => done(business, api.hooks.now + 3_600_000, fallback);
		api.hooks.replyDownload = () => new Response(null, { status: 404 });
		api.hooks.now += 6000;
		await api.runtime.jobs.refresh(job.id);
		await api.deliver();
		for (const wait of [30_000, 120_000]) {
			api.hooks.now += wait;
			api.runtime.autoSave.start();
			await api.deliver();
		}
		expect((await api.runtime.jobs.list())[0]).toMatchObject({
			library: "failed",
			retryable: true,
		});
		api.hooks.replyDownload = (url) =>
			url.pathname === "/primary.mp4"
				? new Response(null, { status: 404 })
				: new Response(new Uint8Array(h264Aac()));
		expect(await api.runtime.autoSave.retry(job.id)).toBe(true);
		await api.deliver();
		expect((await api.runtime.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(api.calls.downloads).toEqual(
			Array.from({ length: 4 }, () => ["/primary.mp4", "/fallback.mp4"]).flat(),
		);
		expect(api.calls.uploads).toHaveLength(1);
		expect(api.calls.posts).toHaveLength(1);
	}));
