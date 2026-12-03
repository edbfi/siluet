// The closed-absent file-path D2 fixtures (G6, T8): a mixed URL-and-file minimax-h3-image edit,
// with ordered references, the D4 acknowledgement and no enable_safety_checker, through the derived
// file path, then the shipped tracking, automatic Save and Gallery. A confirmed failure, an
// uncertain submission and a failed download each keep one upload and one POST. Every provider
// response is an offline fixture; no live call is made.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow, QueueKey } from "../../../shared/media-catalog/queue-row";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createPoyoImage } from "../../providers/poyo/image";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { derivedRows } from "../queue/derived";
import { createSubmissionQueue } from "../queue/submission";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const credential = "fixture-minimax-key";
const taskId = "minimax-edit-task-1";
const resultUrl = "https://cdn.example.net/minimax-edit.png?sig=signed-result-sentinel";
const prompt = "Put the lamp from <Picture 2> on the desk in <Picture 1>";
const pond = "https://media.example.com/desk.png?sig=reference-sentinel";
const key: QueueKey = {
	provider: "poyo",
	model: "minimax-h3-image",
	route: "POST /api/generate/submit",
	operation: "reference-image-edit",
};
const row = queueRowFor(key) as ImageQueueRow;

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: { model: string; input: Record<string, unknown> }[];
let uploads: number;
let reads: number;
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const scope = { owner: "creator", session: "minimax-session", draft: crypto.randomUUID() };

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "image", file_url: resultUrl }],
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

beforeEach(async () => {
	now = Date.now();
	posts = [];
	uploads = 0;
	reads = 0;
	transfers = 0;
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = () => new Response(referencePng, { headers: { "content-type": "image/png" } });
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	// A balance-verified key without the Seedream check serves every derived row.
	await providerStore(installation).save("poyo", credential, now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedRows) {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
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
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => ({}),
		() => now,
		undefined,
		undefined,
		{ rows },
	);
	const edited = Promise.withResolvers<void>();
	const files = await createFileQueue(
		installation,
		"runtime",
		stages,
		store.credential,
		fileDispatcher(installation, "runtime", jobs.schedule, {
			now: () => now,
			pin: async () => fetch,
			balance: async () => "10",
			async upload() {
				uploads++;
				return { kind: "ready", url: `https://files.poyo.ai/minimax-upload-${uploads}.png` };
			},
			async edit(_provider, saved, request) {
				try {
					return await createPoyoImage(fetch).submit(saved, request);
				} finally {
					edited.resolve();
				}
			},
		}),
		{ loadFeeds: async () => ({}), now: () => now, rows },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		queue,
		files,
		stages,
		edited: edited.promise,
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
const draft = (references: unknown[]) => ({
	...createDerivedDraft(row, prompt),
	references,
});

/** The file path, mixed: a public URL in slot 1 and a staged PNG in slot 2. */
async function queueMixed() {
	if (!runtime) throw new Error("No runtime.");
	const bytes = new Uint8Array(referencePng);
	const stage = await runtime.stages.put(scope, {
		bytes,
		digest: createHash("sha256").update(bytes).digest("hex"),
		size: bytes.length,
		mime: "image/png",
		transform: "none",
		revision: 0,
		rotated: false,
		width: 1,
		height: 1,
	});
	const body = (slot: StageDescriptor, extra: Record<string, unknown> = {}) => ({
		draft: draft([
			{ kind: "url", url: pond },
			{ kind: "file", stage: slot },
		]),
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});
	const parse = (value: unknown, action: "review" | "submit" = "review") => {
		const live = parseFileRequest(value, action);
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived request.");
		return live;
	};
	const review = await runtime.files.review(scope, parse(body(stage)));
	if (!("token" in review)) throw new Error(`No file Review: ${JSON.stringify(review)}`);
	expect("requiresAcknowledgement" in review && review.requiresAcknowledgement).toBe(true);
	const click = parse(
		body(review.files[0].stage, { token: review.token, acceptUnknown: true, acknowledgeD4: true }),
		"submit",
	);
	const claimed = await runtime.files.submit(scope, click);
	if (!("jobId" in claimed)) throw new Error(`No file claim: ${JSON.stringify(claimed)}`);
	await runtime.edited;
	// The dispatcher records the edit's answer after the POST returns.
	for (let wait = 0; wait < 200 && (await summary(claimed.jobId))?.filePhase === "editing"; wait++)
		await Bun.sleep(5);
	return { id: claimed.jobId, click };
}

const minimaxBody = {
	model: key.model,
	input: {
		prompt,
		output_format: "png",
		// The largest tier (G16).
		resolution: "4K",
		size: "auto",
		image_urls: [pond, "https://files.poyo.ai/minimax-upload-1.png"],
	},
};

test("acceptance: the references keep their order, one upload, one acknowledged POST, and the image saves", async () => {
	runtime = await open();
	const { id } = await queueMixed();
	expect(posts).toEqual([minimaxBody]);
	expect(uploads).toBe(1);
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
});

test("confirmed failure: one POST, the job is rejected, never resent and never re-uploaded", async () => {
	submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
	runtime = await open();
	const { id } = await queueMixed();
	expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
	expect(posts).toEqual([minimaxBody]);
	expect(uploads).toBe(1);
});

test("uncertain submission: the job is unknown, with no re-upload and no resend", async () => {
	submit = () => new Response("upstream", { status: 502 });
	runtime = await open();
	const { id } = await queueMixed();
	expect(await summary(id)).toMatchObject({ state: "unknown" });
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
	now += 60_000;
	await runtime.jobs.refresh(id);
	expect(posts).toHaveLength(1);
	expect(uploads).toBe(1);
	expect(reads).toBe(0);
});

test("failed download: three CDN failures end in Retry download, which saves with no POST or upload", async () => {
	media = () => new Response(null, { status: 404 });
	runtime = await open();
	const { id } = await queueMixed();
	status = finished;
	now += 10_000;
	await runtime.jobs.refresh(id);
	await settle();
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(transfers).toBe(3);
	expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
	media = () => new Response(referencePng, { headers: { "content-type": "image/png" } });
	expect(await runtime.autoSave.retry(id)).toBe(true);
	await settle();
	expect(await summary(id)).toMatchObject({ library: "saved" });
	expect(posts).toHaveLength(1);
	expect(uploads).toBe(1);
});
