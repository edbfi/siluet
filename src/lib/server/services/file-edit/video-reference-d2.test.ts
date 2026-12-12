import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac, setField } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import {
	h3LocalReferenceRisk,
	h3LocalReferenceKey as key,
} from "../../../shared/video-studio/h3-local-references";
import { fileAttemptStore } from "../../db/file-attempt";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import type { UploadOutcome } from "../../providers/file-upload";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { interpretPoyoUpload } from "../../providers/poyo/upload";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { derivedVideoRows } from "../queue/derived-video";
import { fileDispatcher } from "./dispatch";
import { fileAction } from "./http";
import { createFileQueue, type FileQueueOptions } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";
import { sendFileVideo } from "./transfer";
import { referenceFileDisclosure } from "./video-references";

const credential = "fixture-h3-reference-key";
const taskId = "h3-local-reference-task";
const resultUrl = "https://cdn.example.net/h3-reference.mp4?sig=signed-result-sentinel";
const prompt = "A lantern from Image 1 drifts above the field";
const scope = { owner: "creator", session: "local-references-session" };
const hosted = (upload: number) => `https://files.poyo.ai/h3-reference-${upload}.jpg`;
const signedLink = "https://images.example.com/photo.png?sig=Keep%2BCase";
type Reference = string | { kind: "file"; stage: StageDescriptor };

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: { model: string; input: Record<string, unknown> }[];
let uploads: number;
let reads: number;
let transfers: number;
let pins: string[];
let beforeUpload: () => Promise<void>;
let afterClaim: () => Promise<void>;
let upload: (count: number) => Promise<UploadOutcome>;
let submit: () => Response;
let status: () => Response;
let media: () => Response;

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "video", file_url: resultUrl }],
		},
	});
const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	reads++;
	return status();
};
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async () => {
		transfers++;
		return media();
	},
};
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });

beforeEach(async () => {
	now = Date.now();
	posts = [];
	uploads = 0;
	reads = 0;
	transfers = 0;
	pins = [];
	beforeUpload = async () => {};
	afterClaim = async () => {};
	upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now + 60_000 });
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = clip;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", credential, now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(owner = "runtime", options: FileQueueOptions = {}, buffers?: number) {
	const store = providerStore(installation);
	const stages = await openTestStages(installation, { buffers });
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
	});
	const gallery = createGallery(installation);
	const dispatch = fileDispatcher(installation, owner, jobs.schedule, {
		now: () => now,
		random: () => 0,
		// Each wait passes at once on the fixture clock.
		sleep: async (ms) => {
			now += Math.max(0, ms);
		},
		pin: async (target) => {
			pins.push(target);
			await beforeUpload();
			return fetch;
		},
		balance: async () => "10",
		async upload() {
			uploads++;
			return upload(uploads);
		},
		video: (key, request) => sendFileVideo(key, request, fetch),
	});
	const files = await createFileQueue(
		installation,
		owner,
		stages,
		store.credential,
		async (...args) => {
			await afterClaim();
			return dispatch(...args);
		},
		{ loadFeeds: async () => ({}), now: () => now, ...options },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await fileAttemptStore(installation, owner).recover(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		files,
		stages,
		gallery,
		async close() {
			await files.close();
			jobs.close();
			await autoSave.close();
		},
	};
}
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);
const job = (id: string) =>
	installation.use((db) =>
		db.get<Record<string, unknown>>(sql`SELECT * FROM image_job WHERE id=${id}`),
	);

/** Store a prepared local copy with a distinct handle. */
async function staged(fill: number, mime: StageDescriptor["mime"] = "image/png", size = 64) {
	if (!runtime) throw new Error("No runtime.");
	const bytes = new Uint8Array(size).fill(fill);
	const setting = await mediaCleaning(installation).read();
	return (await runtime.stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			bytes,
			digest: createHash("sha256").update(bytes).digest("hex"),
			size: bytes.length,
			mime,
			transform: setting.enabled ? "none" : "original",
			revision: setting.revision,
			rotated: false,
			width: 768,
			height: 1024,
		},
	)) as StageDescriptor;
}
const file = (stage: StageDescriptor): Reference => ({ kind: "file", stage });
const settings = { duration: 5, resolution: "768p", aspect_ratio: "3:4" };
const request = (references: readonly Reference[], extra: Record<string, unknown> = {}) => ({
	draft: { model: key.model, operation: key.operation, prompt, options: settings, references },
	operationKey: key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	...extra,
});
const parsed = (body: unknown, action: "review" | "submit") => {
	const live = parseFileRequest(body, action);
	if (!live || !("derivedVideoFile" in live) || !live.referenceFiles)
		throw new Error("Invalid fixture.");
	return live;
};

function endpoint(value: unknown, action: "review" | "submit", media: "image" | "video" = "video") {
	const route = action === "submit" ? "file-queue" : "file-review";
	return fileAction(
		{
			request: new Request(`https://studio.test/${media}/${route}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(value),
			}),
			locals: { session: { username: scope.owner, digest: scope.session }, studio: runtime },
		} as unknown as RequestEvent,
		action,
		media,
	);
}

async function current(references: Reference[]) {
	if (!runtime) throw new Error("No runtime.");
	const answer = await runtime.files.references.review(
		scope,
		parsed(request(references), "review"),
	);
	if (!("token" in answer)) throw new Error(`No Review: ${JSON.stringify(answer)}`);
	for (const { position, stage } of answer.files) references[position - 1] = file(stage);
	return {
		answer,
		click: request(references, { token: answer.token, acceptUnknown: true, acceptTerms: true }),
	};
}

async function waitForDispatch(id: string) {
	for (let wait = 0; wait < 400; wait++) {
		const phase = (await job(id))?.file_phase;
		if (!["claimed", "uploading", "uploaded", "editing"].includes(String(phase))) return;
		await Bun.sleep(5);
	}
	throw new Error("Dispatch did not settle.");
}

async function queue(references: Reference[], wait = true) {
	const { answer, click } = await current(references);
	const response = await endpoint(click, "submit");
	expect(response.status).toBe(200);
	const { jobId: id } = (await response.json()) as { jobId: string };
	if (wait) await waitForDispatch(id);
	return { id, click, answer };
}

async function reopen(options: FileQueueOptions = {}) {
	await runtime?.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open("second-runtime", options);
}

test("1. Acceptance: one or nine local files and mixed slots keep order, validate both consent controls and save", async () => {
	runtime = await open();
	const reference = file(await staged(1, "image/jpeg"));
	const refs = [signedLink, reference, signedLink];
	const { click, answer } = await current(refs);
	expect(answer).toMatchObject({
		chargeRisk: h3LocalReferenceRisk,
		quote: { status: "unknown" },
		uploads: 1,
		references: [
			"Reference image 1 · images.example.com",
			"Reference image 2 · Cleaned",
			"Reference image 3 · images.example.com",
		],
	});
	expect(answer.preview.input.reference_image_urls).toEqual([
		"[Reference image 1 URL hidden]",
		"[Reference image 2 upload]",
		"[Reference image 3 URL hidden]",
	]);
	expect(JSON.stringify(answer)).not.toContain("Keep%2BCase");
	for (const draft of [
		{ ...click, acceptTerms: undefined },
		{ ...click, acceptUnknown: false },
		{ ...click, token: undefined },
		{ ...click, count: 2 },
		request([signedLink.replace("Case", "case"), refs[1], signedLink], {
			token: answer.token,
			acceptTerms: true,
			acceptUnknown: true,
		}),
		request([refs[1], signedLink, signedLink], {
			token: answer.token,
			acceptTerms: true,
			acceptUnknown: true,
		}),
	])
		expect((await endpoint(draft, "submit")).status).toBe(400);
	expect((await endpoint(click, "submit", "image")).status).toBe(400);
	expect([uploads, posts.length, (await runtime.jobs.list()).length]).toEqual([0, 0, 0]);
	const response = await endpoint(click, "submit");
	expect(response.status).toBe(200);
	const { jobId } = await response.json();
	await waitForDispatch(jobId);
	expect(posts).toEqual([
		{
			model: "h3-max",
			input: {
				prompt,
				...settings,
				reference_image_urls: [signedLink, hosted(1), signedLink],
				enable_safety_checker: false,
			},
		},
	]);
	expect(pins.every((url) => new URL(url).hostname === "api.poyo.ai")).toBe(true);
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(jobId);
	await settle();
	expect(await summary(jobId)).toMatchObject({ state: "completed", library: "saved" });

	now += 60_000;
	const refs9: Reference[] = [];
	for (let i = 0; i < 9; i++)
		refs9.push(file(await staged(10 + i, i % 2 ? "image/jpeg" : "image/png", 64 + i)));
	await queue(refs9);
	expect(uploads).toBe(10);
	expect(posts[1].input.reference_image_urls).toEqual(
		Array.from({ length: 9 }, (_, i) => hosted(i + 2)),
	);
});

test("2. Confirmed rejection: credits, collisions, and mixed versus all-local advice", async () => {
	runtime = await open();
	upload = async () => ({ kind: "rejected", reason: "quota" });
	const refused = await queue([file(await staged(1))]);
	expect(await summary(refused.id)).toMatchObject({
		message:
			"Poyo.ai refused the upload because the account has insufficient credits. 0 acknowledged uploads. No video request was sent.",
	});
	upload = async () => ({ kind: "ready", url: signedLink, expiresAt: now + 60_000 });
	const collision = await queue([signedLink, signedLink, file(await staged(2))]);
	expect(await job(collision.id)).toMatchObject({ file_stop: "duplicate", file_other_slot: 1 });
	expect(posts).toHaveLength(0);

	upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now + 60_000 });
	submit = () =>
		Response.json({ code: 400, error: { type: "file_format_error" } }, { status: 400 });
	const mixed = await queue([signedLink, file(await staged(4))]);
	expect((await summary(mixed.id))?.message).toContain(
		"Check that each public link points to a readable still image.",
	);
	const allLocal = await queue([file(await staged(5)), file(await staged(5))]);
	expect((await summary(allLocal.id))?.message).toBe(
		"Poyo.ai could not use a reference image and created no task. Use still JPEG or PNG files.",
	);
	expect(posts).toHaveLength(2);
});

test("3. Uncertain submission: a lost receipt is retried to its last attempt, leaves no generation, and withholds only overlapping wallets", async () => {
	runtime = await open();
	upload = async (count) =>
		count === 1
			? { kind: "ready", url: hosted(count), expiresAt: now + 60 * 60_000 }
			: { kind: "unknown", row: 5, retry: true, reason: "acknowledgement" };
	const lost = await queue([file(await staged(1)), file(await staged(2)), file(await staged(3))]);
	for (let wait = 0; wait < 200 && (await job(lost.id))?.state === "submitting"; wait++)
		await Bun.sleep(5);
	expect(await summary(lost.id)).toMatchObject({
		state: "unknown",
		message: "1 acknowledged upload and 1 unconfirmed. No video request was sent.",
		wallet: { status: "unavailable", reason: "uncertain" },
	});
	// The second file's lost receipt was retried until its six sent attempts ran out.
	expect([uploads, posts.length]).toEqual([7, 0]);
	await reopen();
	await providerStore(installation).save("poyo", "replacement-fixture-key", now, false, 1);
	const uncertain = await job(lost.id);
	// The job's own wallet closed with no after-read; its bounded window withholds overlaps.
	expect(uncertain).toMatchObject({ wallet_open: 0, wallet_after: null });
	expect(uncertain?.uncertain_until).toBeGreaterThan(now);
	expect((await endpoint(lost.click, "submit")).status).toBe(200);
	expect([uploads, posts.length]).toEqual([7, 0]);

	// A later job inside the uncertain window is withheld, across the key change.
	upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now + 60 * 60_000 });
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	const inside = await queue([file(await staged(4))]);
	expect(await job(inside.id)).toMatchObject({ wallet_overlap: 1 });
	// Its interval ends, so it no longer overlaps what follows.
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET wallet_open=0 WHERE id=${inside.id}`),
	);
	// One that starts after the window compares.
	now = Number(uncertain?.uncertain_until ?? now) + 1;
	const after = await queue([file(await staged(5))]);
	expect(await job(after.id)).toMatchObject({ wallet_overlap: 0 });
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET wallet_open=0 WHERE id=${after.id}`),
	);

	// An uncertain generation submission still withholds indefinitely.
	submit = () => {
		throw new Error("lost acknowledgement");
	};
	const unknown = await queue([file(await staged(6))]);
	expect(await job(unknown.id)).toMatchObject({ file_phase: "edit-unknown", wallet_open: 1 });
	now += 24 * 60 * 60_000;
	submit = () => Response.json({ code: 200, data: { task_id: `${taskId}-later` } });
	const later = await queue([file(await staged(7))]);
	expect(await job(later.id)).toMatchObject({ wallet_overlap: 1 });
});

test("3. Uncertain submission: a restart during the second upload reports both uploads and no video request", async () => {
	runtime = await open();
	const hanging = Promise.withResolvers<UploadOutcome>();
	upload = (count) =>
		count === 1
			? Promise.resolve({ kind: "ready", url: hosted(count), expiresAt: now + 60_000 })
			: hanging.promise;
	const first = runtime;
	const { id } = await queue([file(await staged(1)), file(await staged(2))], false);
	for (let wait = 0; wait < 200 && uploads < 2; wait++) await Bun.sleep(5);
	// A second runtime recovers the job while the first one's upload is still in flight.
	runtime = await open("runtime-2");
	expect(await job(id)).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
	expect(await summary(id)).toMatchObject({
		state: "unknown",
		message: "1 acknowledged upload and 1 unconfirmed. No video request was sent.",
	});
	hanging.resolve({ kind: "unknown" });
	await first.close();
	expect([uploads, posts.length]).toEqual([2, 0]);
});

test("4. Throttling: nine uploads fit with one prior start, refuse with two, and reserve the sequence", async () => {
	runtime = await open();
	const first: Reference[] = [];
	const second: Reference[] = [];
	for (let i = 0; i < 9; i++) {
		first.push(file(await staged(i + 1)));
		second.push(file(await staged(i + 20)));
	}
	await installation.use((db) =>
		db.run(sql`INSERT INTO poyo_upload_start(started) VALUES(${now}),(${now - 1000})`),
	);
	const firstReview = await current(first);
	const secondReview = await current(second);
	expect(await (await endpoint(firstReview.click, "submit")).json()).toMatchObject({
		error: "cooldown",
	});
	expect([uploads, posts.length]).toEqual([0, 0]);
	await installation.use((db) =>
		db.run(sql`DELETE FROM poyo_upload_start WHERE started=${now - 1000}`),
	);

	const release = Promise.withResolvers<void>();
	afterClaim = () => release.promise;
	const response = await endpoint(firstReview.click, "submit");
	expect(response.status).toBe(200);
	const { jobId } = await response.json();
	try {
		expect(await (await endpoint(secondReview.click, "submit")).json()).toEqual({ error: "busy" });
		expect(uploads).toBe(0);
	} finally {
		release.resolve();
	}
	await waitForDispatch(jobId);
	expect(await (await endpoint(secondReview.click, "submit")).json()).toMatchObject({
		error: "cooldown",
	});
	expect([uploads, posts.length]).toEqual([9, 1]);
});

test("5. Expiry: documented zone-less receipt expires at the second transport handoff", async () => {
	runtime = await open();
	upload = async () =>
		interpretPoyoUpload(
			200,
			{
				success: true,
				code: 200,
				data: {
					file_id: "one",
					file_url: hosted(1),
					mime_type: "image/png",
					file_size: 64,
					expires_at: new Date(now + 1000).toISOString().slice(0, -1),
				},
			},
			{ mime: "image/png", size: 64 },
		);
	beforeUpload = async () => {
		if (uploads === 1) now += 1000;
	};
	const stopped = await queue([
		file(await staged(1)),
		file(await staged(2)),
		file(await staged(1)),
	]);
	expect(await job(stopped.id)).toMatchObject({ file_stop: "expired-link", file_stop_slot: 1 });
	expect((await summary(stopped.id))?.message).toContain("reference images 1 and 3 expired");
	expect([uploads, posts.length]).toEqual([1, 0]);
});

test("6. Failed download: Retry downloads the same completed task with no new generation", async () => {
	media = () => new Response(null, { status: 404 });
	runtime = await open();
	const result = await queue([file(await staged(1))]);
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(result.id);
	await settle();
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(await summary(result.id)).toMatchObject({ library: "failed", retryable: true });
	expect(transfers).toBe(3);
	media = clip;
	expect(await runtime.autoSave.retry(result.id)).toBe(true);
	await settle();
	expect(await summary(result.id)).toMatchObject({ library: "saved" });
	expect([uploads, posts.length]).toEqual([1, 1]);
});

test("7. Replay across restart: three positions share slot 2 after its row and key disappear", async () => {
	runtime = await open();
	const refs: Reference[] = Array.from({ length: 9 }, () => signedLink);
	for (const position of [2, 5, 9]) refs[position - 1] = file(await staged(1));
	const accepted = await queue(refs);
	expect(await job(accepted.id)).toMatchObject({ accepted_unknown: 1, save_seconds: 15 });
	await reopen({ videoRows: { ...derivedVideoRows, row: () => undefined } });
	await providerStore(installation).remove("poyo");
	const replay = await endpoint(accepted.click, "submit");
	expect(await replay.json()).toEqual({ jobId: accepted.id });
	expect((await endpoint({ ...accepted.click, acceptTerms: undefined }, "submit")).status).toBe(
		400,
	);
	expect((await endpoint({ ...accepted.click, acceptUnknown: false }, "submit")).status).toBe(400);
	expect([uploads, posts.length]).toEqual([1, 1]);
	const stored = await job(accepted.id);
	expect(JSON.parse(String(stored?.contract))).toMatchObject({
		references: 9,
		shared: { 5: 2, 9: 2 },
	});
	expect(JSON.stringify(stored)).not.toMatch(
		/Keep%2BCase|images\.example\.com|files\.poyo\.ai|h3-local-reference-key/,
	);
	expect((await summary(accepted.id))?.file?.slots).toEqual([
		{ position: 2, label: "reference images 2, 5 and 9", outcome: "stored" },
	]);
});

test("an H3 Max local-reference Review follows its own manual re-pin and a claimed Review still replays", async () => {
	const manualPins: Record<string, string> = {};
	runtime = await open("runtime", { manualPins });
	const claimed = await queue([file(await staged(1))]);
	const pending = await current([file(await staged(2)), signedLink]);
	manualPins["h3-max"] = currentManualPins["h3-max"];
	const stale = await endpoint(pending.click, "submit");
	expect(stale.status).toBe(409);
	expect(await stale.json()).toEqual({ error: "stale" });
	await reopen();
	expect(await (await endpoint(claimed.click, "submit")).json()).toEqual({ jobId: claimed.id });
	expect([uploads, posts.length]).toEqual([1, 1]);
});

test("1. Acceptance: an unused Review issued before the retry statement answers stale", async () => {
	const retry = "If an upload fails in a way that is safe to repeat, Siluet repeats the upload";
	// The disclosure as it read before upload retries had no retry statement.
	let disclose: typeof referenceFileDisclosure = (...args) =>
		referenceFileDisclosure(...args).filter((line) => !line.startsWith("If an upload fails"));
	runtime = await open("runtime", { referenceDisclosure: (...args) => disclose(...args) });
	const refs = [file(await staged(1, "image/jpeg")), signedLink];
	const before = await current(refs);
	expect(JSON.stringify(before.answer)).not.toContain(retry);
	disclose = referenceFileDisclosure;
	expect(await (await endpoint(before.click, "submit")).json()).toMatchObject({ error: "stale" });
	expect([uploads, posts.length]).toEqual([0, 0]);
	const fresh = await current(refs);
	expect(fresh.answer.uploadDisclosure).toContain(
		"If an upload fails in a way that is safe to repeat, Siluet repeats the upload up to 5 times. A repeated upload can leave an extra copy on Poyo.ai, kept for up to 72 hours. The H3 Max request is sent once.",
	);
	// Only the disclosure changed: the current Review queues.
	expect((await endpoint(fresh.click, "submit")).status).toBe(200);
});

test("1. Acceptance: stage and capacity refusal, then use a claimed original after cleaning changes", async () => {
	runtime = await open("enabled", {}, 100);
	const a = await staged(2, "image/png", 80);
	const b = await staged(3, "image/jpeg", 90);
	const overLimit = { ...a, size: 10_000_001 };
	const over = await endpoint(request([signedLink, file(overLimit)]), "review");
	expect(over.status).toBe(413);
	expect(await over.json()).toMatchObject({ position: 2, limit: 10_000_000 });
	const missing = await endpoint(
		request([file(a), file({ ...b, handle: crypto.randomUUID() })]),
		"review",
	);
	expect(await missing.json()).toEqual({ error: "stale", positions: [2] });
	const blocked = await current([file(await staged(4, "image/png", 101))]);
	expect(await (await endpoint(blocked.click, "submit")).json()).toEqual({ error: "busy" });
	expect([uploads, posts.length, (await runtime.jobs.list()).length]).toEqual([0, 0, 0]);
	const fitting = await queue([file(a), file(b)]);
	expect(await job(fitting.id)).toMatchObject({ save_seconds: 15 });
	expect([uploads, posts.length]).toEqual([2, 1]);

	const cleaning = mediaCleaning(installation);
	expect(await cleaning.set(false, 0)).toMatchObject({ enabled: false, revision: 1 });
	const original = file(await staged(5, "image/jpeg"));
	const staleReview = await current([original]);
	expect(staleReview.answer.references).toEqual(["Reference image 1 · Not cleaned"]);
	await cleaning.set(true, 1);
	expect(await (await endpoint(staleReview.click, "submit")).json()).toEqual({
		error: "stale",
		positions: [1],
	});

	await cleaning.set(false, 2);
	const reviewed = await current([file(await staged(6, "image/jpeg"))]);
	afterClaim = async () => {
		await cleaning.set(true, 3);
	};
	const claim = await endpoint(reviewed.click, "submit");
	expect(claim.status).toBe(200);
	const { jobId } = await claim.json();
	await waitForDispatch(jobId);
	expect(await (await endpoint(reviewed.click, "submit")).json()).toEqual({ jobId });
	expect([uploads, posts.length]).toEqual([3, 2]);
});

test.each(["known", "maximum"] as const)(
	"1. Acceptance: %s quote needs charge-risk consent and binds the current price",
	async (status) => {
		const old = derivedVideoRows.row(key);
		if (!old) throw new Error("H3 Max reference row missing.");
		const maximum = status === "maximum";
		const rateKey = "h3-max:reference-to-video";
		const basis = "a".repeat(64);
		const row = {
			...old,
			rateKey,
			basis,
			price: maximum ? { dims: ["resolution"], maximum: "reserve" as const } : undefined,
		};
		const revision = "a".repeat(40);
		const evidenceAt = new Date(now - 30 * 24 * 60 * 60 * 1000 + 3000).toISOString();
		let credits = "11";
		const feeds = async (): Promise<PricingFeeds> => ({
			poyo: {
				provider: "poyo",
				revision,
				sourceDate: evidenceAt,
				confirmedAt: evidenceAt,
				rates: {
					[rateKey]: maximum
						? { kind: "per-request-maximum-table", table: { "768p": credits } }
						: { kind: "per-request", credits },
				},
			},
			poyoBasis: { revision, feedSha256: "b".repeat(64), digests: { [rateKey]: basis } },
		});
		runtime = await open("priced", {
			videoRows: { ...derivedVideoRows, row: () => row },
			loadFeeds: feeds,
		});
		const refs = [file(await staged(1))];
		const { click, answer } = await current(refs);
		expect(answer).toMatchObject({ quote: { status, perRequest: "11" }, requiresConsent: false });
		expect(
			(await endpoint({ ...click, acceptUnknown: false, acceptTerms: undefined }, "submit")).status,
		).toBe(400);
		credits = "12";
		expect(await (await endpoint({ ...click, acceptUnknown: false }, "submit")).json()).toEqual({
			error: "stale",
		});
		credits = "11";
		now += 3000;
		expect(await (await endpoint({ ...click, acceptUnknown: false }, "submit")).json()).toEqual({
			error: "stale",
		});
		now -= 3000;
		expect([uploads, posts.length, (await runtime.jobs.list()).length]).toEqual([0, 0, 0]);
		const queued = await endpoint({ ...click, acceptUnknown: false }, "submit");
		expect(queued.status).toBe(200);
		const { jobId } = await queued.json();
		await waitForDispatch(jobId);
		expect(await job(jobId)).toMatchObject({ accepted_unknown: 0 });
	},
);

test("1. Acceptance: lost custody of a later distinct stage after the atomic claim stops before the first transfer", async () => {
	runtime = await open();
	const a = file(await staged(1));
	const b = file(await staged(2));
	afterClaim = async () => {
		const [remaining] = await readdir(runtime?.stages.directory ?? "", { withFileTypes: true });
		if (!remaining?.isFile()) throw new Error("No detached stage.");
		await rm(`${remaining.parentPath}/${remaining.name}`);
	};
	const { id } = await queue([a, b]);
	expect(await job(id)).toMatchObject({ file_stop: "stage-changed", file_stop_slot: 2 });
	expect([uploads, posts.length, pins.length]).toEqual([0, 0, 0]);
});

test("1. Acceptance: forged local drafts on the other 24 Poyo video reference keys send nothing", async () => {
	runtime = await open();
	const references = [file(await staged(1))];
	const models = [
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
		"grok-imagine-video-1.5",
		"happy-horse",
		"happy-horse-1.1",
		"kling-4.0-flash",
		"seedance-2-fast",
		"seedance-2.5-flash",
		"wan2.7-reference-to-video",
		"hailuo-03",
		"kling-4.0",
		"kling-o3/4K",
		"omni-flash",
		"seedance-2",
		"seedance-2-mini",
		"seedance-2.5",
		"veo3.1-fast",
		"veo3.1-fast-official",
		"veo3.1-quality-official",
		"vidu-q4",
		"wan3.0-prime-reference-to-video",
		"wan3.0-reference-to-video",
		"kling-o3/pro",
		"kling-o3/standard",
	];
	const base = request(references);
	const edits = models.map((model) => ({
		...key,
		model,
		operation: /^kling-o3\/(?:pro|standard)$/.test(model)
			? "image-reference-to-video"
			: key.operation,
	}));
	for (const operationKey of [
		...edits,
		{ ...key, operation: "text-to-video" },
		{ ...key, operation: "first-frame-to-video" },
		{ ...key, operation: "reference-image-edit" },
		{ ...key, route: "POST /v1/videos/generations", provider: "toapis" },
	]) {
		const value = {
			...base,
			operationKey,
			draft: { ...base.draft, operation: operationKey.operation, model: operationKey.model },
		};
		expect((await endpoint(value, "review")).status).toBe(400);
		expect((await endpoint(value, "submit")).status).toBe(400);
	}
	expect([uploads, posts.length, (await runtime.jobs.list()).length]).toEqual([0, 0, 0]);
});

test("1. Acceptance: an acknowledged over-limit result stays in Jobs with its reported charge", async () => {
	runtime = await open();
	media = () =>
		new Response(setField(h264Aac(), "moov/trak/mdia/minf/stbl/stsd/avc1", 24, 1921, 2));
	const { id } = await queue([file(await staged(1))]);
	const finishedBody = await finished().json();
	status = () =>
		Response.json({
			...finishedBody,
			data: { ...finishedBody.data, credits_amount: 7 },
		});
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "reported", credits: "7" },
	});
	expect(await runtime.gallery.list()).toEqual([]);
	expect([posts.length, transfers]).toEqual([1, 1]);
});

test("2. Confirmed rejection: missing expiry, invalid hosted link and later task failure are distinct", async () => {
	runtime = await open();
	upload = async () => ({ kind: "ready", url: hosted(1) });
	const missing = await queue([file(await staged(1))]);
	expect(await job(missing.id)).toMatchObject({ file_stop: "unusable" });
	upload = async () =>
		interpretPoyoUpload(
			200,
			{
				code: 200,
				success: true,
				data: {
					file_id: "one",
					file_url: "http://127.0.0.1/image.jpg",
					mime_type: "image/png",
					file_size: 64,
					expires_at: "2099-01-01T00:00:00",
				},
			},
			{ mime: "image/png", size: 64 },
		);
	const invalid = await queue([file(await staged(2))]);
	expect(await job(invalid.id)).toMatchObject({ file_stop: "unusable" });
	expect(posts).toHaveLength(0);

	upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now + 60_000 });
	const { id } = await queue([file(await staged(3))]);
	status = () =>
		Response.json({
			code: 200,
			data: { task_id: taskId, status: "failed", error_message: "raw reference message" },
		});
	now += 10_000;
	await runtime.jobs.refresh(id);
	expect(await summary(id)).toMatchObject({
		state: "failed",
		message: "The provider reported that the job failed.",
	});
	expect(JSON.stringify(await job(id))).not.toContain("raw reference message");
});

test("4. Throttling: upload 429 is retried to the sixth attempt, submit 429 is uncertain, and status honors Retry-After", async () => {
	runtime = await open();
	upload = async () => interpretPoyoUpload(429, { code: 429 }, { mime: "image/png", size: 64 });
	const throttledUpload = await queue([file(await staged(1)), file(await staged(2))]);
	for (let wait = 0; wait < 200 && (await job(throttledUpload.id))?.state === "submitting"; wait++)
		await Bun.sleep(5);
	expect(await job(throttledUpload.id)).toMatchObject({ file_phase: "upload-unknown" });
	// Six sent attempts on the first file, none on the second, and no model request.
	expect([uploads, posts.length]).toEqual([6, 0]);
	expect(
		await installation.use((db) =>
			db.all(
				sql`SELECT position,outcome,attempts,uncertain FROM file_slot WHERE job_id=${throttledUpload.id} ORDER BY position`,
			),
		),
	).toEqual([
		{ position: 1, outcome: "unknown", attempts: 6, uncertain: 6 },
		{ position: 2, outcome: "unsent", attempts: 0, uncertain: 0 },
	]);
	upload = async (count) => ({ kind: "ready", url: hosted(count), expiresAt: now + 60_000 });
	submit = () =>
		Response.json(
			{ code: 429, error: { type: "rate_limit_error" } },
			{ status: 429, headers: { "retry-after": "30" } },
		);
	const throttledSubmit = await queue([file(await staged(3))]);
	expect(await summary(throttledSubmit.id)).toMatchObject({ state: "unknown", throttled: true });
	expect((await job(throttledSubmit.id))?.retry_at).toBeGreaterThanOrEqual(now + 30_000);
	now += 60_000;

	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	const accepted = await queue([file(await staged(4))]);
	status = () =>
		Response.json(
			{ code: 429, error: { type: "rate_limit_error" } },
			{ status: 429, headers: { "retry-after": "30" } },
		);
	now += 10_000;
	await runtime.jobs.refresh(accepted.id);
	expect((await job(accepted.id))?.next_read_at).toBeGreaterThanOrEqual(now + 30_000);
	const before = reads;
	await runtime.jobs.refresh(accepted.id);
	expect(reads).toBe(before);
	expect(posts).toHaveLength(2);
});

test("5. Expiry: stored result expiry stops Save without media transfer", async () => {
	runtime = await open();
	const { id } = await queue([file(await staged(1))]);
	await installation.use((db) =>
		db.run(sql`UPDATE image_job
		SET state='completed', expires_at=${now - 1}, save_due=0, next_read_at=0 WHERE id=${id}`),
	);
	runtime.autoSave.start();
	await settle();
	expect(await summary(id)).toMatchObject({
		state: "completed",
		library: "expired",
		retryable: false,
	});
	expect(await runtime.autoSave.retry(id)).toBe(false);
	expect([uploads, posts.length, reads, transfers]).toEqual([1, 1, 0, 0]);
});
