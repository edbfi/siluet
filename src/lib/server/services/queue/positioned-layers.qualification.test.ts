import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { chunkedLayerStatus } from "../../../../../tests/fixtures/maximum-layer-status";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	positionedImages,
	sourceLink,
	taskId,
} from "../../../../../tests/fixtures/positioned-layers";
import { standardProfile } from "../../../shared/gallery/limits";
import { layerMetadataBytes, poyoLayerKey } from "../../../shared/gallery/positioned-layers";
import {
	createDerivedDraft,
	referenceFileByteLimit,
	referenceFileShapeError,
} from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { poyoLayerRow } from "../../../shared/media-catalog/poyo-layer";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { positionedHeader } from "../../db/gallery-positioned";
import { galleryStagingStore, imageStagingLimit } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import * as runtimeInstallation from "../../db/runtime-installation";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createPoyoImage } from "../../providers/poyo/image";
import * as layers from "../../providers/poyo/layer-admission";
import { fileDispatcher } from "../file-edit/dispatch";
import { createFileQueue } from "../file-edit/queue";
import { parseFileRequest } from "../file-edit/request";
import { openTestStages } from "../file-edit/stages.fixture";
import * as autoSaveService from "../gallery/auto-save";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { originalStorage } from "../gallery/original-storage";
import { pausedExport } from "../gallery/paused-export.fixture";
import { createSlots } from "../gallery/slots";
import { galleryStorage } from "../gallery/storage";
import * as tracking from "../jobs/tracking";
import { createJobTracking } from "../jobs/tracking";
import { freeSpaceFloor, reserveDisk } from "../media-staging/disk-space";
import { initializeOwner, type StudioRuntime } from "../owner/runtime";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { videoByteLimit } from "../video-media/limits";
import { derivedRows, parseDerivedRequest } from "./derived";
import * as positioned from "./positioned-contract";
import { createSubmissionQueue } from "./submission";

const scope = {
	owner: "layer-fixture-owner",
	session: "fixture-session",
	draft: crypto.randomUUID(),
};
const hosted = "https://files.poyo.ai/uploaded-fixture.png";
const statusPath = "/api/generate/status/";
const body = {
	draft: { ...createDerivedDraft(poyoLayerRow), references: [{ kind: "url", url: sourceLink }] },
	operationKey: poyoLayerKey,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};
const response = (state: string, credits: number, files?: unknown, id = taskId) =>
	Response.json({
		code: 200,
		data: { task_id: id, status: state, credits_amount: credits, files },
	});
const finishedFiles = (reported: Record<string, unknown> = {}) =>
	[0, 1].map((index) => ({
		file_url: `https://93.184.216.34/${index}.png`,
		file_type: "image",
		layer: { z_index: index, ...(index && { bounding_box: { absolute: [15, 20, 200, 125] } }) },
		...(index && reported),
	}));
const finished = () => response("finished", 15.6, finishedFiles());
let now: number;
let feeds: PricingFeeds;
let directory: string;
let installation: RuntimeInstallation;
let active: Awaited<ReturnType<typeof start>>;
let submit: () => Response;
let status: (id: string) => Response | Promise<Response>;
let statusFixture: ReturnType<typeof serveStatusFixture>;
let download: (position: number) => Response | Promise<Response>;
let posts: unknown[];
let queries: number;
let transfers: number[];
let uploads: number;
let stagingBytes: number;
const layerCaptureLimits = { bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 };
let captureLimits: typeof layerCaptureLimits | undefined;
let verification: ReturnType<typeof createSlots> | undefined;
let uploadFailure: "rejected" | "retry" | undefined;
let bytes: Awaited<ReturnType<typeof positionedImages>>;

beforeEach(async () => {
	now = bundledPoyoTime;
	posts = [];
	queries = 0;
	transfers = [];
	uploads = 0;
	uploadFailure = undefined;
	stagingBytes = imageStagingLimit;
	captureLimits = undefined;
	verification = undefined;
	submit = () => response("not_started", 0);
	status = finished;
	statusFixture = serveStatusFixture();
	bytes = await positionedImages();
	download = (position) =>
		new Response(new Uint8Array(bytes[position]), { headers: { "content-type": "image/png" } });
	directory = await createOwnerDirectory();
	feeds = await loadStudioPricingFeeds(now, directory);
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", "fixture-layer-key", now, false, 0);
	active = await start();
});

afterEach(async () => {
	await statusFixture.stop(true);
	await active.close();
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

function serveStatusFixture() {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			expect(request.method).toBe("GET");
			expect(path.startsWith(statusPath)).toBe(true);
			queries++;
			return status(path.slice(statusPath.length));
		},
	});
}

const fixtureFetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 500 } });
	if (init.method === "POST") {
		expect(url).toBe("https://api.poyo.ai/api/generate/submit");
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	const path = new URL(url).pathname;
	expect(url.startsWith(`https://api.poyo.ai${statusPath}`)).toBe(true);
	return globalThis.fetch(new URL(path, statusFixture.url), init);
};
const fixtureTransport: Transport = {
	resolve: async () => {
		throw new Error("Only fixture address expected");
	},
	request: async (target, init) => {
		expect(new Headers(init.headers).get("authorization")).toBeNull();
		const position = Number(target.pathname.slice(1, -4));
		transfers.push(position);
		return download(position);
	},
};

async function start(admit = true, afterRecovery?: () => Promise<void>) {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
	const jobs = createJobTracking(installation, store, {
		fetch: fixtureFetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => saves.deliver(id, delivery),
	});
	const saves = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		captureLimits,
		verification,
		stagingBytes,
		backoff: [5, 5],
		transport: fixtureTransport,
	});
	const gallery = createGallery(installation, { onRemovalCommitted: saves.discard });
	const admission = admit ? undefined : { rows: { ...derivedRows, row: () => undefined } };
	const loadFeeds = async () => feeds;
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		loadFeeds,
		() => now,
		undefined,
		undefined,
		admission,
	);
	const sent = Promise.withResolvers<void>();
	const file = await createFileQueue(
		installation,
		"layer-fixture",
		stages,
		store.credential,
		fileDispatcher(installation, "layer-fixture", jobs.schedule, {
			now: () => now,
			pin: async () => fixtureFetch,
			balance: async () => "500",
			sleep: async (delay) => {
				now += delay;
			},
			async upload() {
				uploads++;
				if (uploadFailure === "rejected") return { kind: "rejected", reason: "validation" };
				if (uploadFailure === "retry" && uploads === 1)
					return { kind: "unknown", retry: true, reason: "reset" };
				return { kind: "ready", url: hosted };
			},
			async edit(_provider, key, request) {
				try {
					return await createPoyoImage(fixtureFetch).submit(key, request);
				} finally {
					sent.resolve();
				}
			},
		}),
		{ ...admission, loadFeeds, now: () => now },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await afterRecovery?.();
	await jobs.resume();
	saves.start();
	return {
		gallery,
		jobs,
		saves,
		queue,
		stages,
		file,
		sent: sent.promise,
		async close() {
			await file.close();
			await jobs.close();
			await saves.close();
		},
	};
}

async function restart(admit = true, afterRecovery?: () => Promise<void>) {
	await active.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	active = await start(admit, afterRecovery);
}

const parse = (input: unknown) => {
	const parsed = parseDerivedRequest(input, "submit");
	if (!parsed) throw new Error("Invalid fixture draft.");
	return parsed;
};
const claim = (token: string, acceptUnknown = false, request = body) =>
	active.queue.submit(scope.owner, parse({ ...request, acceptUnknown, token }));
async function review(request = body) {
	const result = await active.queue.review(scope.owner, parse(request));
	if (!("token" in result)) throw new Error(JSON.stringify(result));
	return result;
}
async function queue(request = body) {
	const { token } = await review(request);
	const result = await claim(token, false, request);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	return { id: result.jobId, token };
}
const job = (id: string) => imageJobStore(installation).get(id);
async function refresh(id: string) {
	now += 8_000;
	await active.jobs.refresh(id);
	await active.saves.idle();
}
const layerFiles = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-layer-"));

test("the ordinary layer path accepts only the exact key, source and supported options", () => {
	const { operationKey, draft } = body;
	expect(parseDerivedRequest(body)?.request?.body).toHaveProperty("model", poyoLayerKey.model);
	for (const patch of [
		{ provider: "toapis" },
		{ operation: "reference-image-edit" },
		{ route: "POST /v1/images/generations" },
		{ model: "seedream-5.5" },
	])
		expect(
			parseDerivedRequest({ ...body, operationKey: { ...operationKey, ...patch } }),
		).toBeNull();
	const prompt = "🗺".repeat(2000);
	expect(
		parseDerivedRequest({ ...body, draft: { ...draft, prompt } })?.request?.body,
	).toHaveProperty("input.prompt", prompt);
	for (const changed of [
		{ prompt: `${prompt}x` },
		{ references: [] },
		{ references: [...draft.references, ...draft.references] },
		{ references: [{ kind: "url", url: "http://127.0.0.1/image.png" }] },
	])
		expect(parseDerivedRequest({ ...body, draft: { ...draft, ...changed } })).toBeNull();
	const limits = derivedRows.row(poyoLayerKey)?.references;
	expect(referenceFileByteLimit("poyo", limits)).toBe(10_000_000);
	for (const width of [512, 6000])
		expect(referenceFileShapeError(limits, { width, height: 512 })).toBeNull();
	for (const width of [511, 6001])
		expect(referenceFileShapeError(limits, { width, height: 512 })).not.toBeNull();
	for (const options of [
		{ max_images: 1 },
		{ max_images: 16 },
		{ max_images: 2.5 },
		{ resolution: "3K" },
		{ output_format: "webp" },
		{ n: 1 },
		{ enable_safety_checker: true },
	])
		expect(
			parseDerivedRequest({
				...body,
				draft: { ...draft, options: { ...draft.options, ...options } },
			}),
		).toBeNull();
});

// The pinned guide's Notes (lines 162–164) require balance at the cap, settle by delivery
// and bill auto as 2K. The catalog's billing formula adds the single input once.
test("Review prices the cap including the base and one input from the bundled Layerize rate", async () => {
	for (const [resolution, max_images, each, total] of [
		["1K", 2, "4", "9.6"],
		["1.5K", 15, "4", "61.6"],
		["2K", 2, "7", "15.6"],
		["auto", 15, "7", "106.6"],
	] as const) {
		const options = { ...body.draft.options, resolution, max_images };
		const reviewed = await review({ ...body, draft: { ...body.draft, options } });
		expect(reviewed).toMatchObject({
			requiresConsent: false,
			quote: {
				status: "maximum",
				perRequest: total,
				batch: total,
				maxAttempts: 1,
				images: { count: max_images, each, references: { count: 1, each: "1.6" } },
				sourceDate: feeds.poyo?.sourceDate,
				expiresAt: new Date(bundledPoyoTime + pricingMaxAgeMs).toISOString(),
			},
		});
	}
	expect(posts).toEqual([]);
});

test("Layerize never quotes a different operation, an ordinary image count or extra references", () => {
	const input = { ...body.draft.options, image_urls: [sourceLink] };
	for (const changed of [
		{ n: 1 },
		{ max_images: 16 },
		{ image_urls: [] },
		{ image_urls: [null] },
		{ image_urls: [sourceLink, sourceLink] },
	])
		expect(estimateDerivedPrice(feeds, poyoLayerRow, { ...input, ...changed }, now)).toMatchObject({
			status: "unknown",
		});
	for (const key of [
		{ ...poyoLayerKey, operation: "reference-image-edit" },
		{ ...poyoLayerKey, model: "seedream-5.5" },
		{ ...poyoLayerKey, route: undefined },
	] as const)
		expect(estimateDerivedPrice(feeds, { ...poyoLayerRow, key }, input, now)).toMatchObject({
			status: "unknown",
		});
});

test("Layerize price expiry invalidates unused Review and needs fresh unknown-cost consent", async () => {
	now += pricingMaxAgeMs - 1;
	const priced = await review();
	expect(priced.requiresConsent).toBe(false);
	now++;
	expect(await claim(priced.token, true)).toMatchObject({ error: "stale" });
	const unknown = await review();
	expect(unknown).toMatchObject({
		requiresConsent: true,
		quote: { status: "unknown", reason: "expired-feed" },
	});
	expect(await claim(unknown.token)).toEqual({ error: "invalid" });
	expect(posts).toEqual([]);
	expect(await claim(unknown.token, true)).toHaveProperty("jobId");
	expect(posts).toHaveLength(1);
});

// Stand in for the previous evidence pins only. The row, schemas, request and Save policy stay live.
async function queueBeforeRepin() {
	const prior = { evidence: "a".repeat(64), rowDigest: "b".repeat(64) };
	const admission = layers.poyoLayerAdmission;
	using _admission = spyOn(layers, "poyoLayerAdmission").mockImplementation((key) => {
		const current = admission(key);
		return current && { ...current, contract: prior.rowDigest };
	});
	const contract = positioned.positionedContractFor;
	using _contract = spyOn(positioned, "positionedContractFor").mockImplementation((request) => {
		const current = contract(request);
		return current && { ...current, ...prior };
	});
	const unused = await review();
	return { unused, prior, ...(await queue()) };
}

test("D2 completion, replay, stale re-pin and offline Save use the original single submission", async () => {
	const { id, token, unused, prior } = await queueBeforeRepin();
	const stored = (await job(id))?.contract;
	expect(JSON.parse(stored ?? "null")).toMatchObject(prior);
	expect(queries).toBe(0);
	await restart();
	const current = await review();
	expect(current.quote).toEqual(unused.quote);
	expect(await claim(token)).toEqual({ jobId: id });
	expect(await claim(unused.token)).toMatchObject({ error: "stale" });
	await refresh(id);
	expect(await active.gallery.get(id)).toMatchObject({ available: true, layerCount: 1 });
	expect((await job(id))?.contract).toBe(stored);
	await restart(false);
	expect(await claim(token)).toEqual({ jobId: id });
	expect(await claim(current.token)).toMatchObject({ error: "stale" });
	expect(posts).toEqual([
		{
			model: poyoLayerKey.model,
			input: {
				image_urls: [sourceLink],
				resolution: "2K",
				max_images: 2,
				output_format: "png",
				text_recognition: false,
				enable_safety_checker: false,
			},
		},
	]);
	expect(queries).toBe(1);
	expect(transfers).toEqual([0, 1]);
});

test.each(["rejected", "failed", "timeout", "lost-ack", "throttled"] as const)(
	"D2 %s never retries a submission",
	async (kind) => {
		if (kind === "rejected")
			submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
		if (kind === "timeout")
			submit = () => {
				throw new DOMException("fixture timeout", "TimeoutError");
			};
		if (kind === "lost-ack") submit = () => new Response("broken acknowledgement");
		if (kind === "throttled")
			submit = () =>
				Response.json({ code: 429, error: { type: "rate_limit_error" } }, { status: 429 });
		if (kind === "failed") status = () => response("failed", 0);
		const { id, token } = await queue();
		if (kind === "failed") await refresh(id);
		await restart();
		expect(await claim(token)).toEqual({ jobId: id });
		expect((await job(id))?.state).toBe(
			kind === "failed" ? "failed" : kind === "rejected" ? "rejected" : "unknown",
		);
		expect(posts).toHaveLength(1);
		expect(await layerFiles()).toEqual([]);
	},
);

test("D2 a failed member restarts the entire atomic Save and never submits again", async () => {
	const { id } = await queue();
	const deliver = download;
	download = (position) =>
		position === 1 ? new Response(null, { status: 503 }) : deliver(position);
	await refresh(id);
	expect(await job(id)).toMatchObject({ state: "completed", save_tries: 1 });
	expect(await active.gallery.get(id)).toBeNull();
	expect(await layerFiles()).toEqual([]);
	download = deliver;
	await refresh(id);
	expect(transfers).toEqual([0, 1, 0, 1]);
	expect(await active.gallery.get(id)).toMatchObject({ layerCount: 1 });
	expect(posts).toHaveLength(1);
});

test("only previously issued or current Layerize status bounds can be read", () => {
	for (const [ocr, statusBytes] of [
		[false, 512 * 1024],
		[true, 256 * 1024 + 1],
		[true, 512 * 1024 + 1],
	] as const) {
		const contract = structuredClone(positioned.positionedContract(15, "image/png", ocr));
		contract.save.limits.statusBytes = statusBytes;
		expect(positioned.contractPositionedSave(JSON.stringify(contract), poyoLayerKey)).toBeNull();
	}
});

const oversized = (init?: ResponseInit) => new Response(" ".repeat(256 * 1024 + 1), init);

test.each(["no OCR", "OCR", "legacy OCR"])(
	"%s tracking and Save recovery enforce the issued response bound across restart",
	async (mode) => {
		const ocr = mode !== "no OCR";
		const options = { ...body.draft.options, text_recognition: ocr };
		const { id } = await queue({ ...body, draft: { ...body.draft, options } });
		const issued = JSON.parse((await job(id))?.contract ?? "null");
		expect(issued.save.limits.statusBytes).toBe((ocr ? 512 : 256) * 1024);
		const limit = (mode === "OCR" ? 512 : 256) * 1024;
		if (mode === "legacy OCR") {
			issued.save.limits.statusBytes = limit;
			await installation.use((db) =>
				db.run(sql`UPDATE image_job SET contract=${JSON.stringify(issued)} WHERE id=${id}`),
			);
		}
		const running = await response("running", 2).text();
		const complete = await finished().text();
		status = () => chunkedLayerStatus(running, limit);
		await refresh(id);
		status = () => chunkedLayerStatus(complete, limit + 1);
		await refresh(id);
		expect(await job(id)).toMatchObject({
			state: "running",
			pause_reason: "status-size",
			billing: '{"status":"reported","credits":"2"}',
		});
		await restart();
		expect(queries).toBe(2);
		expect((await active.jobs.list())[0]).toMatchObject({
			tracking: "paused",
			message: expect.stringContaining("exceeded the supported size"),
		});
		const deliver = download;
		download = () => new Response(null, { status: 503 });
		status = () => chunkedLayerStatus(complete, limit);
		await refresh(id);
		expect(await job(id)).toMatchObject({ state: "completed", save_tries: 1 });
		status = () => chunkedLayerStatus(complete, limit + 1);
		now += 8_000;
		await restart();
		await active.saves.idle();
		expect(await job(id)).toMatchObject({
			state: "completed",
			pause_reason: "status-size",
			save_tries: 1,
			billing: '{"status":"reported","credits":"15.6"}',
		});
		const reads = queries;
		await restart();
		await active.saves.idle();
		expect(queries).toBe(reads);
		status = () => chunkedLayerStatus(complete, limit);
		download = deliver;
		now += 8_000;
		expect(await active.jobs.refreshPausedSave(id)).toBe(true);
		await active.saves.idle();
		expect(queries).toBe(reads + 1);
		expect(await active.gallery.get(id)).toMatchObject({ available: true });
		expect(posts).toHaveLength(1);
	},
);

test("a crash after the size pause commits releases the claim without using the third try", async () => {
	const { id } = await queue();
	const deliver = download;
	download = () => new Response(null, { status: 503 });
	await refresh(id);
	await refresh(id);
	await active.saves.close();
	const before = await job(id);
	expect(before).toMatchObject({ state: "completed", save_tries: 2, save_hold: null });

	// Leave the durable claim at the exact boundary between recording a size pause and releasing it.
	now += 8_000;
	const token = crypto.randomUUID();
	const reservation = 2 * standardProfile.bytes + layerMetadataBytes;
	const claimed = await saveIntentStore(installation).claimStaged(id, token, {
		bytes: reservation,
		limit: imageStagingLimit,
		clock: () => now,
		canSchedule: () => true,
	});
	expect(claimed).toMatchObject({ save_attempt: token });
	status = () => oversized();
	expect(await active.jobs.readForSave(id)).toEqual({ kind: "paused", note: "status-size" });
	const charges = () => galleryStagingStore(installation).charges();
	const charged = await charges();
	expect(charged).toMatchObject([{ job_id: id, attempt: token, bytes: reservation }]);
	const reads = queries;

	await restart(true, async () => {
		expect(await job(id)).toMatchObject({
			state: "completed",
			pause_reason: "status-size",
			billing: '{"status":"reported","credits":"15.6"}',
			save_attempt: null,
			save_claimed_at: null,
			save_tries: 2,
			save_hold: null,
			save_due: before?.save_due,
		});
		expect(await charges()).toEqual(charged);
	});
	await active.saves.idle();
	expect(await charges()).toEqual([{ ...charged[0], attempt: null, bytes: 0 }]);
	expect(queries).toBe(reads);
	status = finished;
	download = deliver;
	now += 8_000;
	expect(await active.jobs.refreshPausedSave(id)).toBe(true);
	await active.saves.idle();
	expect(await active.gallery.get(id)).toMatchObject({ available: true });
	expect(queries).toBe(reads + 1);
	expect(posts).toHaveLength(1);
});

test("an oversized HTTP 429 pauses the layer job and its Retry-After holds a second Poyo job across restart", async () => {
	const { id } = await queue();
	const otherTask = "second-positioned-task";
	submit = () => response("not_started", 0, undefined, otherTask);
	const other = (await queue()).id;
	status = (task) => response("running", 2, undefined, task);
	await refresh(id);
	status = () => oversized({ status: 429, headers: { "Retry-After": "37" } });
	await refresh(id);
	const expires = now + 37_000;
	expect(await job(id)).toMatchObject({
		pause_reason: "status-size",
		state: "running",
		billing: '{"status":"reported","credits":"2"}',
	});
	const reads = queries;
	await restart();
	status = (task) => {
		expect(task).toBe(otherTask);
		return response("running", 3, undefined, task);
	};
	now = expires - 1;
	await active.jobs.refresh(other);
	expect(await job(other)).toMatchObject({ state: "waiting", next_read_at: expires });
	expect(queries).toBe(reads);
	now = expires;
	await active.jobs.refresh(other);
	expect(queries).toBe(reads + 1);
	expect(await job(other)).toMatchObject({ state: "running" });
	expect(await job(id)).toMatchObject({ pause_reason: "status-size" });
	expect(posts).toHaveLength(2);
});

test.each(["recheck", "Remove"])("Download again: refused retirement and %s", async (action) => {
	const { id } = await queue();
	await refresh(id);
	const files = () => installation.use((db) => positionedHeader(db, id));
	const predecessor = await files();
	const old = await layerFiles();
	const missing = old.find((name) => name.endsWith("-2"));
	const blocked = old.find((name) => name.endsWith("-meta"));
	if (!predecessor || !missing || !blocked)
		throw new Error("Expected a complete saved decomposition.");
	await fs.rm(join(directory, missing));
	expect(await active.gallery.get(id)).toMatchObject({ available: false });
	expect((await active.jobs.list())[0]).toMatchObject({ library: "unavailable", retryable: true });

	const realRemove = fs.rm;
	let refuse = true;
	using _refusal = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (refuse && basename(String(path)) === blocked) throw new Error("fixture unlink refusal");
		return realRemove(path, options);
	});
	const deliver = download;
	download = async (position) => {
		expect(await files()).toEqual(predecessor);
		return deliver(position);
	};
	const reads = queries;
	now += 8_000;
	expect(await active.saves.retry(id)).toBe(true);
	await active.saves.idle();
	expect((await files())?.attempt).not.toBe(predecessor.attempt);
	expect(await layerFiles()).toContain(blocked);
	expect(await galleryStagingStore(installation).charged()).toMatchObject([
		{ job_id: id, bytes: 2 * standardProfile.bytes + layerMetadataBytes },
	]);
	expect(await active.gallery.get(id)).toMatchObject({ available: true, layerCount: 1 });
	expect((await active.jobs.list())[0]).toMatchObject({ library: "saved", retryable: false });
	if (action === "Remove") {
		await expect(active.gallery.remove(id)).rejects.toThrow("fixture unlink refusal");
		expect(await job(id)).toMatchObject({ save_hold: "removed" });
		expect(await active.gallery.get(id)).toBeNull();
		expect(await files()).toBeDefined();
		expect(await active.saves.retry(id)).toBe(false);
		expect(await layerFiles()).toContain(blocked);
		expect(await galleryStagingStore(installation).charged()).toHaveLength(1);
		refuse = false;
		await restart();
		await active.saves.idle();
		expect(await files()).toBeUndefined();
		expect(await layerFiles()).toEqual([]);
		expect(await galleryStagingStore(installation).charged()).toEqual([]);
		expect(queries).toBe(reads + 1);
		expect(posts).toHaveLength(1);
		return;
	}
	await restart();
	await active.saves.idle();
	expect(await layerFiles()).toContain(blocked);
	expect(await galleryStagingStore(installation).charged()).toHaveLength(1);
	refuse = false;
	now += 32_000;
	active.saves.recheck();
	await active.saves.idle();
	expect((await layerFiles()).filter((name) => old.includes(name))).toEqual([]);
	expect(await layerFiles()).toHaveLength(3);
	expect(await galleryStagingStore(installation).charged()).toEqual([]);
	expect(await active.gallery.exportOriginal(id, new AbortController().signal)).toBeNull();
	for (const position of [1, 2]) {
		const exported = await active.gallery.exportOriginal(
			id,
			new AbortController().signal,
			position,
		);
		if (!exported) throw new Error("Missing exported layer.");
		expect(exported.path).toContain(position === 1 ? "-base-" : "-layer-01-");
		expect(await fs.readFile(exported.path)).toEqual(bytes[position - 1]);
		const media = await active.gallery.openImage(id, new AbortController().signal, position);
		try {
			expect(media?.bytes).toEqual(bytes[position - 1]);
		} finally {
			media?.release();
		}
	}
	expect(queries).toBe(reads + 1);
	expect(posts).toHaveLength(1);
});

test.each(["1", "meta"])("Remove drains a pending Download again write for %s", async (part) => {
	const { id } = await queue();
	await refresh(id);
	const missing = (await layerFiles()).find((name) => name.endsWith("-2"));
	if (!missing) throw new Error("Expected a complete saved decomposition.");
	await fs.rm(join(directory, missing));
	expect(await active.gallery.get(id)).toMatchObject({ available: false });

	const opening = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const committed = Promise.withResolvers<void>();
	const order: string[] = [];
	const open = fs.open;
	using _delay = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
		const name = basename(String(path));
		if (flags !== "wx" || !name.startsWith("gallery-layer-")) return open(path, flags, mode);
		if (name.endsWith(`-${part}`)) {
			opening.resolve();
			await release.promise;
		}
		const file = await open(path, flags, mode);
		order.push(name.slice(name.lastIndexOf("-") + 1));
		return file;
	});
	now += 8_000;
	expect(await active.saves.retry(id)).toBe(true);
	await opening.promise;
	const removing = galleryStorage(installation).remove(id, async (id) => {
		committed.resolve();
		await active.saves.discard(id);
		order.push("drained");
	});
	try {
		await committed.promise;
		// The durable hold is visible and the database is free while the open is pending.
		expect(await job(id)).toMatchObject({ save_hold: "removed", save_attempt: null });
	} finally {
		release.resolve();
	}
	expect(await removing).toBe(true);
	expect(await layerFiles()).toEqual([]);
	await active.saves.idle();
	expect(order).toEqual(part === "1" ? ["1", "drained"] : ["1", "2", "meta", "drained"]);
	expect(await layerFiles()).toEqual([]);
	expect(await galleryStagingStore(installation).charged()).toEqual([]);
	expect(queries).toBe(2);
	expect(posts).toHaveLength(1);
});

test.each(["success", "unlink failure", "intent failure"] as const)(
	"Remove during a Download again status read handles %s",
	async (outcome) => {
		const { id } = await queue();
		await refresh(id);
		const files = await layerFiles();
		const missing = files.find((name) => name.endsWith("-2"));
		const metadata = files.find((name) => name.endsWith("-meta"));
		if (!missing || !metadata) throw new Error("Expected a complete saved decomposition.");
		await fs.rm(join(directory, missing));
		expect(await active.gallery.get(id)).toMatchObject({ available: false });
		await active.close();
		await installation.close();

		// Run the owner's removal wiring with the same fixture status and media endpoints.
		const open = openRuntimeInstallation;
		using _open = spyOn(runtimeInstallation, "openRuntimeInstallation").mockImplementation(
			async (...args) => (installation = await open(...args)),
		);
		const track = createJobTracking;
		using _track = spyOn(tracking, "createJobTracking").mockImplementation((db, store, options) =>
			track(db, store, { ...options, fetch: fixtureFetch, now: () => now }),
		);
		const save = createAutoSave;
		using _save = spyOn(autoSaveService, "createAutoSave").mockImplementation((db, options) =>
			save(db, { ...options, now: () => now, transport: fixtureTransport }),
		);
		const previousDirectory = process.env.SILUET_DATA_DIR;
		process.env.SILUET_DATA_DIR = directory;
		let runtime: StudioRuntime | undefined;
		const reading = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		try {
			runtime = await initializeOwner(true);
			let refuseUnlink = outcome === "unlink failure";
			const remove = fs.rm;
			using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (refuseUnlink && basename(String(path)) === metadata)
					throw new Error("fixture unlink refusal");
				return remove(path, options);
			});
			if (outcome === "intent failure")
				await installation.use((db) =>
					db.run(sql`CREATE TRIGGER refuse_remove BEFORE UPDATE OF state ON gallery_image
						WHEN NEW.state='deleting' BEGIN SELECT RAISE(ABORT,'fixture intent refusal'); END`),
				);
			status = async () => {
				reading.resolve();
				await release.promise;
				return finished();
			};
			now += 8_000;
			expect(await runtime.autoSave.retry(id)).toBe(true);
			await reading.promise;
			const claimed = await job(id);
			expect(claimed).toMatchObject({ save_attempt: expect.any(String) });
			expect(await galleryStagingStore(installation).charged()).toMatchObject([
				{
					job_id: id,
					attempt: claimed?.save_attempt,
					bytes: 2 * standardProfile.bytes + layerMetadataBytes,
				},
			]);
			if (outcome === "success") expect(await runtime.gallery.remove(id)).toBe(true);
			else if (outcome === "unlink failure")
				await expect(runtime.gallery.remove(id)).rejects.toThrow("fixture unlink refusal");
			else
				await expect(runtime.gallery.remove(id)).rejects.toHaveProperty(
					"cause.message",
					expect.stringContaining("fixture intent refusal"),
				);
			if (outcome === "intent failure") {
				expect(await job(id)).toEqual(claimed);
				expect(await layerFiles()).toContain(metadata);
				await installation.use((db) => db.run(sql`DROP TRIGGER refuse_remove`));
			} else {
				expect(await job(id)).toMatchObject({
					save_due: null,
					save_hold: "removed",
					save_attempt: null,
				});
				expect(await runtime.gallery.get(id)).toBeNull();
			}
			release.resolve();
			await runtime.autoSave.idle();
			expect(queries).toBe(2);
			expect(transfers).toEqual(outcome === "intent failure" ? [0, 1, 0, 1] : [0, 1]);
			expect(posts).toHaveLength(1);
			expect(await galleryStagingStore(installation).charged()).toEqual([]);
			if (outcome === "intent failure") {
				expect(await runtime.gallery.get(id)).toMatchObject({ available: true });
				return;
			}
			expect(await job(id)).toMatchObject({
				state: "completed",
				save_hold: "removed",
				save_tries: 0,
			});
			if (outcome === "unlink failure") {
				expect(await layerFiles()).toContain(metadata);
				expect(await runtime.autoSave.retry(id)).toBe(false);
				refuseUnlink = false;
				runtime = await initializeOwner(true);
				await runtime.autoSave.idle();
				expect(queries).toBe(2);
				expect(transfers).toEqual([0, 1]);
			}
			expect(await runtime.gallery.get(id)).toBeNull();
			expect(await layerFiles()).toEqual([]);
		} finally {
			release.resolve();
			try {
				await runtime?.close();
			} finally {
				if (previousDirectory === undefined) delete process.env.SILUET_DATA_DIR;
				else process.env.SILUET_DATA_DIR = previousDirectory;
			}
		}
	},
);

test("expiry during the base download prevents the next read and leaves no publication", async () => {
	const { id } = await queue();
	const deliver = download;
	download = (position) => {
		if (position === 0) now += 86_400_000;
		return deliver(position);
	};
	await refresh(id);
	expect(transfers).toEqual([0]);
	expect(await job(id)).toMatchObject({ state: "completed", save_due: null, save_tries: 0 });
	expect((await active.jobs.list())[0].message).toBe(
		"New layer links cannot restart the Gallery download.",
	);
	expect(await active.gallery.get(id)).toBeNull();
	expect(await layerFiles()).toEqual([]);
	expect(await galleryStagingStore(installation).charged()).toEqual([]);
});

test("expiry after the final download still lets the verified layers publish", async () => {
	const { id } = await queue();
	const realOpen = fs.open;
	using _expire = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
		if (flags === "wx" && /^gallery-layer-.*-2$/.test(basename(String(path)))) now += 86_400_000;
		return realOpen(path, flags, mode);
	});
	await refresh(id);
	expect(transfers).toEqual([0, 1]);
	expect(await active.gallery.get(id)).toMatchObject({ available: true, layerCount: 1 });
	expect(await job(id)).toMatchObject({ state: "completed", save_due: null, save_tries: 0 });
	expect(await layerFiles()).toHaveLength(3);
	expect(await galleryStagingStore(installation).charged()).toEqual([]);
});

test.each([
	["null placeholders", {}, "saved"],
	["wrong byte size", { file_size: 1 }, "unsupported"],
	["wrong width", { width: 31 }, "unsupported"],
	["wrong height", { height: 15 }, "unsupported"],
	["wrong content type", { content_type: "image/jpeg" }, "unsupported"],
	["wrong format", { format: "jpeg" }, "unsupported"],
] as const)("Gallery handles positioned metadata with %s", async (_label, fields, library) => {
	status = () =>
		response(
			"finished",
			15.6,
			finishedFiles({
				file_size: null,
				width: null,
				height: null,
				content_type: null,
				format: null,
				...fields,
			}),
		);
	const { id } = await queue();
	await refresh(id);
	expect((await active.jobs.list())[0]).toMatchObject({ library, retryable: false });
	expect(transfers).toEqual([0, 1]);
	expect(await layerFiles()).toHaveLength(library === "saved" ? 3 : 0);
});

test.each([
	["complete oversized image", "unsupported", [0, 1], 0],
	["missing PNG tail", "failed", [0, 1, 0, 1, 0, 1], 3],
	["short response body", "failed", [0, 1, 0, 1, 0, 1], 3],
] as const)(
	"Gallery handles a positioned layer with a %s",
	async (kind, library, requests, tries) => {
		const layer = await sharp({
			create: { width: 6_000, height: 4_500, channels: 4, background: "#12345680" },
		})
			.png()
			.toBuffer();
		const data = kind === "complete oversized image" ? layer : layer.subarray(0, -12);
		expect(layer.length).toBeLessThan(standardProfile.bytes);
		const deliver = download;
		download = (position) =>
			position === 1
				? new Response(data, {
						headers: {
							"content-type": "image/png",
							...(kind === "short response body" && { "content-length": String(layer.length) }),
						},
					})
				: deliver(position);
		const { id } = await queue();
		await refresh(id);
		await refresh(id);
		await refresh(id);
		expect(transfers).toEqual([...requests]);
		expect(posts).toHaveLength(1);
		expect((await active.jobs.list())[0]).toMatchObject({
			library,
			retryable: library === "failed",
		});
		expect(await job(id)).toMatchObject({ save_tries: tries, save_attempt: null });
		expect(await active.gallery.get(id)).toBeNull();
		expect(await layerFiles()).toEqual([]);
		expect(await galleryStagingStore(installation).charged()).toEqual([]);
	},
);

test("reported oversize or a malformed layer never publishes the staged base", async () => {
	const { id } = await queue();
	const deliver = download;
	download = (position) =>
		position === 1
			? new Response("too big", { headers: { "content-length": String(80 * 1024 * 1024 + 1) } })
			: deliver(position);
	await refresh(id);
	expect(await job(id)).toMatchObject({ state: "completed", save_hold: "unsupported" });
	expect(await active.gallery.get(id)).toBeNull();
	expect(await layerFiles()).toEqual([]);
});

const localBody = (stage: StageDescriptor) => ({
	...body,
	draft: {
		...body.draft,
		prompt: "Separate the foreground shapes.",
		references: [{ kind: "file", stage }],
		options: {
			...body.draft.options,
			output_format: "jpeg",
			max_images: 15,
			text_recognition: true,
		},
	},
});
const parsedLocal = (input: unknown, action: "review" | "submit") => {
	const parsed = parseFileRequest(input, action);
	if (!parsed || "error" in parsed || !("derived" in parsed))
		throw new Error("Invalid fixture file draft.");
	return parsed;
};

test.each(["success", "retry", "rejected", "unpaired"] as const)(
	"local Review and positioned upload: %s",
	async (scenario) => {
		if (scenario === "retry" || scenario === "rejected") uploadFailure = scenario;
		if (scenario === "unpaired") feeds = { poyo: feeds.poyo };
		const bytes = new Uint8Array(
			await sharp({ create: { width: 512, height: 512, channels: 3, background: "#072529" } })
				.png()
				.toBuffer(),
		);
		const file = {
			bytes,
			digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime: "image/png" as const,
			transform: "none" as const,
			revision: 0,
			rotated: false,
			width: 512,
			height: 512,
		};
		const first = await active.stages.put(scope, file);
		const input = localBody(first);
		const reviewed = await active.file.review(scope, parsedLocal(input, "review"));
		if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
		const draft = localBody(reviewed.files[0].stage).draft;
		const submitFile = (draft: typeof input.draft, acceptUnknown = false) =>
			active.file.submit(
				scope,
				parsedLocal({ ...input, draft, token: reviewed.token, acceptUnknown }, "submit"),
			);
		if (scenario === "unpaired") {
			expect(reviewed).toMatchObject({
				requiresConsent: true,
				quote: { status: "unknown", reason: "rate-unavailable" },
			});
			expect(await submitFile(draft)).toEqual({ error: "invalid" });
			expect(uploads).toBe(0);
			expect(posts).toEqual([]);
		} else {
			expect(reviewed).toMatchObject({
				requiresConsent: false,
				quote: {
					status: "maximum",
					perRequest: "106.6",
					images: { count: 15, each: "7", references: { count: 1, each: "1.6" } },
				},
			});
		}
		if (scenario === "success") {
			const priced = feeds;
			feeds = {};
			expect(await submitFile(draft, true)).toMatchObject({ error: "stale" });
			feeds = priced;
			const second = await active.stages.put({ ...scope, draft: crypto.randomUUID() }, file);
			for (const changed of [
				localBody(second).draft,
				{ ...input.draft, prompt: "Changed." },
				{ ...input.draft, options: { ...input.draft.options, text_recognition: false } },
			])
				expect(Object.keys(await submitFile(changed))).toContain("error");
			expect(uploads).toBe(0);
			expect(posts).toEqual([]);
		}
		const accepted = await submitFile(draft, scenario === "unpaired");
		if (!("jobId" in accepted)) throw new Error(JSON.stringify(accepted));
		if (scenario === "rejected") {
			for (
				let wait = 0;
				wait < 200 && (await job(accepted.jobId))?.file_phase !== "upload-rejected";
				wait++
			)
				await Bun.sleep(5);
			expect(await job(accepted.jobId)).toMatchObject({ file_phase: "upload-rejected" });
			expect(uploads).toBe(1);
			expect(posts).toEqual([]);
			return;
		}
		await active.sent;
		expect(uploads).toBe(scenario === "retry" ? 2 : 1);
		expect(posts).toEqual([
			{
				model: poyoLayerKey.model,
				input: {
					image_urls: [hosted],
					resolution: "2K",
					max_images: 15,
					output_format: "jpeg",
					text_recognition: true,
					enable_safety_checker: false,
					prompt: input.draft.prompt,
				},
			},
		]);
	},
);

async function waitingLayers() {
	const waiting = crypto.randomUUID();
	const contract = JSON.stringify(positioned.positionedContract(2, "image/png", false));
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,
		model,operation,created_at,save_due,contract,task_id,expires_at) VALUES
		(${waiting},'fixture','poyo',1,'{}','completed',${poyoLayerKey.model},${poyoLayerKey.operation},
		${now},${now},${contract},${taskId},${now + 50_000})`),
	);
	return waiting;
}

test("a failed layer unlink keeps the full reservation through restart until verified cleanup", async () => {
	const reserve = (count: number) => count * standardProfile.bytes + layerMetadataBytes;
	const full = reserve(15);
	stagingBytes = full + reserve(2) - 1;
	await restart();
	const capped = {
		...body,
		draft: { ...body.draft, options: { ...body.draft.options, max_images: 15 } },
	};
	const reviewed = await active.queue.review(scope.owner, parse(capped));
	if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
	const result = await claim(reviewed.token, false, capped);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const failed = result.jobId;
	const normal = download;
	download = (position) =>
		position === 1
			? new Response("too big", {
					headers: { "content-length": String(standardProfile.bytes + 1) },
				})
			: normal(position);
	const realRemove = fs.rm;
	let block = true;
	using _refusal = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (block && /^gallery-layer-.*-1$/.test(basename(String(path))))
			throw new Error("fixture unlink refusal");
		return realRemove(path, options);
	});
	await refresh(failed);
	const charge = () => galleryStagingStore(installation).charged();
	expect(await charge()).toMatchObject([{ job_id: failed, bytes: full }]);
	expect(await layerFiles()).toHaveLength(1);
	const waiting = await waitingLayers();
	await restart();
	await active.saves.idle();
	expect(await job(waiting)).toMatchObject({ save_tries: 0, save_attempt: null });
	expect(queries).toBe(1);
	expect(await charge()).toMatchObject([{ job_id: failed, bytes: full }]);
	block = false;
	download = normal;
	now += 32_000;
	active.saves.start();
	await active.saves.idle();
	expect(await active.gallery.get(waiting)).toMatchObject({ available: true, layerCount: 1 });
	expect(await charge()).toEqual([]);
});

test("corrupt private metadata with the original length makes the entire decomposition unavailable", async () => {
	const { id } = await queue();
	await refresh(id);
	const metadata = (await layerFiles()).find((name) => name.endsWith("-meta"));
	if (!metadata) throw new Error("Expected a private metadata sidecar.");
	const path = join(directory, metadata);
	const bytes = await fs.readFile(path);
	bytes[1] ^= 1;
	await fs.writeFile(path, bytes);
	expect(await active.gallery.get(id)).toMatchObject({ available: false, layerCount: 1 });
	expect(await active.gallery.openImage(id, new AbortController().signal, 1)).toBeNull();
	await active.gallery.remove(id);
	expect(await layerFiles()).toEqual([]);
});

test("unsafe redirect and out-of-canvas placement leave no partial Gallery item", async () => {
	const { id } = await queue();
	const deliver = download;
	download = (position) =>
		position === 1
			? new Response(null, { status: 302, headers: { location: "https://127.0.0.1/local.png" } })
			: deliver(position);
	await refresh(id);
	expect(transfers).toEqual([0, 1]);
	expect(await layerFiles()).toEqual([]);
	status = () =>
		response(
			"finished",
			15.6,
			[0, 1].map((index) => ({
				file_url: `https://93.184.216.34/${index}.png`,
				file_type: "image",
				layer: { z_index: index, ...(index && { bounding_box: { absolute: [15, 20, 241, 125] } }) },
			})),
		);
	await restart();
	await refresh(id);
	expect(transfers).toEqual([0, 1, 0]);
	expect(await job(id)).toMatchObject({ save_hold: "unsupported" });
	expect(await active.gallery.get(id)).toBeNull();
});

test("a sidecar disk-full error aborts publication and an interrupted Remove finishes on startup", async () => {
	const { id } = await queue();
	const realOpen = fs.open;
	let full = true;
	using _refuseWrite = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
		if (full && flags === "wx" && /^gallery-layer-.*-meta$/.test(basename(String(path))))
			throw Object.assign(new Error("fixture disk full"), { code: "ENOSPC" });
		return realOpen(path, flags, mode);
	});
	await refresh(id);
	expect(await layerFiles()).toEqual([]);
	expect(await active.gallery.get(id)).toBeNull();
	expect(await job(id)).toMatchObject({ save_tries: 1 });
	full = false;
	await refresh(id);
	expect(await active.gallery.get(id)).toMatchObject({ available: true });
	const realRemove = fs.rm;
	let interrupted = true;
	using _refuseRemove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (interrupted && /^gallery-layer-.*-2$/.test(basename(String(path))))
			throw new Error("fixture interruption");
		return realRemove(path, options);
	});
	await expect(active.gallery.remove(id)).rejects.toThrow("fixture interruption");
	expect(await active.gallery.get(id)).toBeNull();
	expect(await job(id)).toMatchObject({ save_hold: "removed" });
	interrupted = false;
	await restart();
	expect(await layerFiles()).toEqual([]);
	expect(await active.gallery.get(id)).toBeNull();
	expect(posts).toHaveLength(1);
});

test("publication interrupted after syncing private OCR clears orphan files on restart", async () => {
	const { id } = await queue();
	const attempt = crypto.randomUUID();
	const staging = galleryStagingStore(installation);
	await staging.enqueue(id);
	await installation.use(async (db) => {
		await db.run(sql`UPDATE image_job SET state='completed',save_due=${now},save_attempt=${attempt},
			save_claimed_at=${now},expires_at=${now + 50_000} WHERE id=${id}`);
		await db.run(sql`UPDATE gallery_staging SET bytes=${2 * standardProfile.bytes + layerMetadataBytes},
			attempt=${attempt} WHERE job_id=${id}`);
	});
	const storage = galleryStorage(installation);
	const save = storage.positionedAttempt(id, attempt, 2);
	const name = "private-layer-name-publication-break";
	const ocr = "private-layer-ocr-publication-break";
	await save.stage(bytes[0], { mime: "image/png", width: 240, height: 160 }, null, {});
	await save.stage(bytes[1], { mime: "image/png", width: 32, height: 16 }, [15, 20, 200, 125], {
		name,
		ocr: { text: ocr, lines: [] },
	});
	await expect(
		save.publish(() => {
			throw new Error("fixture interrupted commit");
		}),
	).rejects.toThrow("fixture interrupted commit");
	expect(await layerFiles()).toHaveLength(3);
	expect(await active.gallery.get(id)).toBeNull();
	await restart();
	await active.saves.idle();
	expect(await layerFiles()).toEqual([]);
	expect(await active.gallery.get(id)).toBeNull();
	for (const file of await fs.readdir(directory, { recursive: true, withFileTypes: true })) {
		if (!file.isFile()) continue;
		const data = await fs.readFile(join(file.parentPath, file.name));
		expect(data.includes(Buffer.from(name))).toBe(false);
		expect(data.includes(Buffer.from(ocr))).toBe(false);
	}
	expect(posts).toHaveLength(1);
	expect(queries).toBe(0);
});

test.each(["oversize", "damaged", "truncated", "metadata", "valid", "OCR"] as const)(
	"layer capture retains only complete files across restart and removal: %s",
	async (scenario) => {
		captureLimits = layerCaptureLimits;
		await restart();
		const ocr = scenario === "OCR" || scenario === "metadata";
		const valid = scenario === "valid" || scenario === "OCR";
		const { id } = await queue({
			...body,
			draft: { ...body.draft, options: { ...body.draft.options, text_recognition: ocr } },
		});
		if (scenario === "oversize")
			bytes[1] = await sharp({
				create: { width: 16385, height: 1, channels: 4, background: "#00000080" },
			})
				.png()
				.toBuffer();
		if (scenario === "damaged") bytes[1] = bytes[1].subarray(0, -8);
		if (scenario === "truncated") {
			const accepted = download;
			download = (position) =>
				position === 1
					? new Response(new Uint8Array(bytes[1]), {
							headers: { "content-length": String(bytes[1].length + 1) },
						})
					: accepted(position);
		}
		const files = finishedFiles(scenario === "metadata" ? { width: 333 } : {});
		status = () =>
			response(
				"finished",
				15.6,
				files.map((file) => ({
					...file,
					layer: {
						...file.layer,
						name: "private layer name",
						text_recognition: { text: "private OCR text" },
					},
				})),
			);
		await refresh(id);
		const retries = scenario === "damaged" || scenario === "truncated";
		if (retries) {
			for (let retry = 0; retry < 2; retry++) {
				now += 10;
				active.saves.recheck();
				await active.saves.idle();
			}
		}
		const rows = await originalStorage(installation).list(id);
		expect(rows.map((r) => r.position)).toEqual(scenario === "truncated" ? [1] : [1, 2]);
		expect(rows[0].classification).toBe("verified");
		if (scenario === "oversize") expect(rows[1].reason).toBe("dimensions");
		if (scenario !== "truncated")
			expect(rows[1].classification).toBe(
				valid ? "verified" : scenario === "damaged" ? "damaged" : "unsupported",
			);
		expect(transfers).toEqual(retries ? [0, 1, 0, 1, 0, 1] : [0, 1]);
		expect((await job(id))?.save_hold).toBe(retries ? "failed" : valid ? null : "unsupported");
		const reads = queries;
		await providerStore(installation).remove("poyo");
		await restart();
		await active.saves.idle();
		const stored = originalStorage(installation);
		expect(await stored.list(id)).toEqual(rows);
		for (const row of rows) expect(await fs.readFile(row.path)).toEqual(bytes[row.position - 1]);
		expect(await stored.pending()).toEqual([]);
		expect(await galleryStagingStore(installation).charged()).toEqual([]);
		expect(await readdir(directory)).not.toContainEqual(expect.stringMatching(/^capture-/));
		if (valid) {
			const saved = await active.gallery.get(id);
			expect(saved).toMatchObject({ available: true, layerCount: 1 });
			expect(JSON.stringify(saved)).toContain("private layer name");
			expect(JSON.stringify(saved).includes("private OCR text")).toBe(ocr);
		} else {
			expect(await active.gallery.get(id)).toBeNull();
			expect(await layerFiles()).toEqual([]);
		}
		expect(JSON.stringify(rows)).not.toMatch(/private layer|private OCR|https:/);
		for (const file of await readdir(directory))
			if (file.startsWith("studio.db")) {
				const data = await fs.readFile(join(directory, file));
				for (const secret of ["private layer name", "private OCR text", "https://93.184.216.34/"])
					expect(data.includes(Buffer.from(secret))).toBe(false);
			}
		expect(queries).toBe(reads);
		expect(posts).toHaveLength(1);
		expect(await active.gallery.remove(id)).toBe(true);
		await restart();
		expect(await originalStorage(installation).list(id)).toEqual([]);
		expect(
			(await readdir(directory)).filter(
				(name) => name.startsWith("original-") || name.startsWith("gallery-layer-"),
			),
		).toEqual([]);
		expect((await job(id))?.save_hold).toBe("removed");
	},
);

test.each(["layer", "handoff", "metadata", "metadata close"] as const)(
	"layer capture keeps complete originals and the disk hold through failed %s cleanup",
	async (failure) => {
		captureLimits = layerCaptureLimits;
		await restart();
		const { id } = await queue();
		const open = fs.open;
		const link = fs.link;
		const unlink = fs.rm;
		const metadata = failure === "metadata" || failure === "metadata close";
		let reserved = 0n;
		const charge = () => galleryStagingStore(installation).charged();
		const diskHold = {
			save_hold: "failed",
			save_outcome: '{"reason":"disk"}',
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		};
		{
			using _handoff = spyOn(fs, "link").mockImplementation(async (source, target) => {
				if (failure === "handoff" && transfers.length === 2)
					throw Object.assign(new Error("quota"), { code: "EDQUOT" });
				return link(source, target);
			});
			using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
				const file = await open(path, flags, mode);
				if (transfers.length === 2 && flags === "wx") {
					const name = basename(String(path));
					if (failure === "layer" && name.endsWith(".part"))
						spyOn(file, "writeFile").mockRejectedValueOnce(
							Object.assign(new Error("quota"), { code: "EDQUOT" }),
						);
					if (metadata && name.endsWith("-meta")) {
						reserved = runtimeInstallation.runtimeEntry(installation).pendingDisk;
						spyOn(file, "writeFile").mockRejectedValueOnce(
							failure === "metadata"
								? Object.assign(new Error("full"), { code: "ENOSPC" })
								: new Error("write failed"),
						);
						const close = file.close.bind(file);
						spyOn(file, "close").mockImplementationOnce(async () => {
							await close();
							if (failure === "metadata close")
								throw Object.assign(new Error("quota"), { code: "EDQUOT" });
							throw new Error("close failed too");
						});
					}
				}
				return file;
			});
			using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				const name = basename(String(path));
				if (transfers.length === 2 && (metadata ? name.endsWith("-meta") : name.endsWith(".part")))
					throw new Error("busy");
				return unlink(path, options);
			});
			await refresh(id);
			expect(await job(id)).toMatchObject(diskHold);
			if (metadata) expect(reserved).toBe(BigInt(layerMetadataBytes));
			expect(await charge()).toMatchObject([
				{ job_id: id, bytes: 2 * standardProfile.bytes + layerMetadataBytes },
			]);
			if (failure === "layer")
				expect(runtimeInstallation.runtimeEntry(installation).pendingDisk).toBeGreaterThan(0n);
		}
		now += 32_000;
		active.saves.recheck();
		await active.saves.idle();
		expect(await charge()).toEqual([]);
		expect(runtimeInstallation.runtimeEntry(installation).pendingDisk).toBe(0n);
		expect(await layerFiles()).toEqual([]);
		expect((await readdir(directory)).filter((name) => name.endsWith(".part"))).toEqual([]);
		await restart();
		await active.saves.idle();
		const rows = await originalStorage(installation).list(id);
		expect(rows.map((r) => r.position)).toEqual(metadata ? [1, 2] : [1]);
		for (const row of rows) {
			expect(row.classification).toBe("verified");
			expect(await fs.readFile(row.path)).toEqual(bytes[row.position - 1]);
		}
		expect(await active.gallery.get(id)).toBeNull();
		expect(await job(id)).toMatchObject(diskHold);
		expect(transfers).toEqual([0, 1]);
		expect(queries).toBe(1);
		expect(await active.saves.retry(id)).toBe(true);
		await active.saves.idle();
		expect(await active.gallery.get(id)).toMatchObject({ available: true, layerCount: 1 });
		expect(await charge()).toEqual([]);
		expect(transfers).toEqual([0, 1, 0, 1]);
		expect(queries).toBe(2);
		expect(posts).toHaveLength(1);
	},
);

function failSecondLayer(report: Record<string, unknown> = {}) {
	const [base, layer] = finishedFiles();
	status = () => response("finished", 15.6, [{ ...base, ...report }, layer]);
	const accepted = download;
	download = (position) =>
		position === 1 ? new Response(null, { status: 503 }) : accepted(position);
	return accepted;
}

async function waitForLayerRetry(id: string) {
	now += 8000;
	await active.jobs.refresh(id);
	for (let wait = 0; wait < 150 && !(await job(id))?.save_tries; wait++) await Bun.sleep(5);
	expect((await job(id))?.save_tries).toBe(1);
}

test.each(["width", "file_size"] as const)(
	"a failed second layer cannot replace the verified base with a mismatched %s",
	async (field) => {
		captureLimits = layerCaptureLimits;
		await restart();
		const { id } = await queue();
		failSecondLayer({ [field]: field === "width" ? 240 : bytes[0].length });
		await refresh(id);
		const originals = originalStorage(installation);
		const [base] = await originals.list(id);
		expect(base.classification).toBe("verified");
		bytes[0] = bytes[1];
		now += 10;
		active.saves.recheck();
		await active.saves.idle();
		expect(transfers).toEqual([0, 1, 0, 1]);
		expect(await originals.list(id)).toEqual([base]);
		expect(await originals.pending()).toEqual([]);
	},
);

test.each([
	{ height: 12 },
	{ format: "private-format" },
	{ content_type: "image/jpeg" },
	{ file_size: 1 },
])(
	"offline verification keeps a mismatched base unsupported after interruption (%o)",
	async (report) => {
		captureLimits = layerCaptureLimits;
		verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		try {
			await restart();
			const { id } = await queue();
			failSecondLayer(report);
			await waitForLayerRetry(id);
			const pending = await originalStorage(installation).pending();
			expect(pending).toHaveLength(1);
			expect(JSON.stringify(pending)).not.toContain("private-format");
			verification = undefined;
			await providerStore(installation).remove("poyo");
			await restart();
			await active.saves.idle();
			expect(await originalStorage(installation).list(id)).toMatchObject([
				{
					classification: "unsupported",
					reason: "profile",
					reported_width: null,
					reported_height: null,
					report_mismatch: 0,
				},
			]);
			expect(transfers).toEqual([0, 1]);
			expect(queries).toBe(1);
		} finally {
			release();
		}
	},
);

test.each(["missing once", "report mismatch", "removed"])(
	"offline layer verification binds the classification to the decoded file (%s)",
	async (mode) => {
		captureLimits = layerCaptureLimits;
		verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		try {
			await restart();
			const { id } = await queue();
			const accepted = failSecondLayer(mode === "report mismatch" ? { height: 12 } : {});
			await waitForLayerRetry(id);
			const originals = originalStorage(installation);
			const [base] = await originals.pending();
			if (mode === "removed") {
				await rm(base.path);
				release();
				await active.saves.idle();
				expect(await originals.get(id, 1)).toMatchObject({ available: 0 });
				download = accepted;
				now += 10;
				active.saves.recheck();
				await active.saves.idle();
				expect(await active.gallery.get(id)).toMatchObject({ available: true, layerCount: 1 });
				return;
			}
			await providerStore(installation).remove("poyo");
			{
				const missing = Object.assign(new Error("Fixture absent"), { code: "ENOENT" });
				using _open = spyOn(fs, "open").mockRejectedValueOnce(missing);
				using _stat = spyOn(fs, "lstat").mockRejectedValueOnce(missing);
				release();
				await active.saves.idle();
			}
			expect(await originals.list(id)).toEqual([base]);
			now += 30_000;
			active.saves.recheck();
			await active.saves.idle();
			expect(await originals.get(id, 1)).toMatchObject({
				revision: base.revision,
				classification: mode === "report mismatch" ? "unsupported" : "verified",
				reason: mode === "report mismatch" ? "profile" : null,
			});
			expect(transfers).toEqual([0, 1]);
		} finally {
			release();
		}
	},
);

test("key replacement after the first capture stops further layer requests", async () => {
	captureLimits = layerCaptureLimits;
	await restart();
	const { id } = await queue();
	await installation.use((db) =>
		db.run(sql`CREATE TRIGGER replace_key AFTER INSERT ON gallery_original
			BEGIN UPDATE provider_credential SET revision=revision+1 WHERE provider='poyo'; END`),
	);
	await refresh(id);
	expect(transfers).toEqual([0]);
	expect((await originalStorage(installation).list(id)).map((row) => row.position)).toEqual([1]);
	expect(await active.gallery.get(id)).toBeNull();
});

test("a due layer retry waiting for verification lets the next image start", async () => {
	captureLimits = layerCaptureLimits;
	verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	try {
		await restart();
		const { id } = await queue();
		const accepted = failSecondLayer();
		await waitForLayerRetry(id);
		now += 10;
		download = accepted;
		await installation.use((db) =>
			db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,created_at,save_due,task_id) VALUES
			('next','next','poyo',1,'{}','completed','z-image',${now},${now},'second-task')`),
		);
		active.saves.deliver("next", { url: "https://93.184.216.34/0.png", fallback: null });
		for (let wait = 0; wait < 150 && transfers.length < 3; wait++) await Bun.sleep(5);
		expect(transfers).toEqual([0, 1, 0]);
		expect((await job(id))?.save_attempt).toBeNull();
	} finally {
		release();
	}
	await active.saves.idle();
	expect(transfers).toEqual([0, 1, 0, 0, 1]);
	expect(await active.gallery.get("next")).toMatchObject({ available: true });
});

test.each(["restart", "Remove"])(
	"layer capture finishes before any decode and survives %s only when retained",
	async (action) => {
		captureLimits = layerCaptureLimits;
		verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		try {
			await restart();
			const { id } = await queue();
			now += 8000;
			await active.jobs.refresh(id);
			const originals = originalStorage(installation);
			for (let wait = 0; wait < 150 && (await originals.pending()).length < 2; wait++)
				await Bun.sleep(5);
			expect((await originals.pending()).map((item) => item.position)).toEqual([1, 2]);
			expect(await active.gallery.get(id)).toBeNull();
			if (action === "Remove") expect(await active.gallery.remove(id)).toBe(true);
			verification = undefined;
			await providerStore(installation).remove("poyo");
			const reads = queries;
			await restart();
			await active.saves.idle();
			const stored = originalStorage(installation);
			expect(await stored.pending()).toEqual([]);
			const rows = await stored.list(id);
			expect(rows.map((r) => r.classification)).toEqual(
				action === "Remove" ? [] : ["verified", "verified"],
			);
			for (const row of rows) expect(await fs.readFile(row.path)).toEqual(bytes[row.position - 1]);
			expect(await active.gallery.get(id)).toBeNull();
			expect(await layerFiles()).toEqual([]);
			expect(transfers).toEqual([0, 1]);
			expect(queries).toBe(reads);
			expect(posts).toHaveLength(1);
		} finally {
			release();
		}
	},
);

test("late legacy layers wait for the last metadata byte and stay charged through sidecar publication", async () => {
	const { id } = await queue();
	await refresh(id);
	const entry = runtimeInstallation.runtimeEntry(installation);
	const copy = BigInt(videoByteLimit + bytes[0].length);
	const full = BigInt(2 * standardProfile.bytes + layerMetadataBytes);
	using _space = spyOn(disk, "statfsSync").mockReturnValue({
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + copy + full,
	});
	using lastByte = reserveDisk(installation, directory, 1);
	await pausedExport(
		() => active.gallery.exportOriginal(id, new AbortController().signal, 1),
		async () => {
			const waiting = await waitingLayers();
			now += 8_000;
			active.saves.recheck();
			await active.saves.idle();
			expect(await job(waiting)).toMatchObject({ save_attempt: null, save_tries: 0 });
			expect(transfers).toEqual([0, 1]);
			expect(entry.pendingDisk).toBe(copy + 1n);
			const observed: bigint[] = [];
			const openFile = fs.open;
			using _writes = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
				if (args[0] === "wx" && basename(String(path)).startsWith("gallery-layer-"))
					observed.push(entry.pendingDisk);
				return openFile(path, ...args);
			});
			lastByte.release();
			await active.saves.idle();
			expect(observed).toEqual([copy + full, copy + full, copy + full]);
			expect(await active.gallery.get(waiting)).toMatchObject({ available: true, layerCount: 1 });
			expect(entry.pendingDisk).toBe(copy);
		},
	);
	expect(posts).toHaveLength(1);
	expect(entry.pendingDisk).toBe(0n);
});
