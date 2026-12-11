// The D2 fixtures for more than 10 Poyo.ai references (G6b, T5) on minimax-h3-image's edit, its
// verified representative: 11 references with a file at position 11, and 16 with 10 files at
// 7–16, each mixed on the file path and all-URL on the URL path. Every case keeps the ordered
// body, never resends, and saves through the shipped tracking and Gallery. Every provider response
// is an offline fixture; no live call is made.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { derivedVerifiedOperations } from "../../../shared/media-catalog/derived-verified";
import { manyReferencesClass, qualifiedClasses } from "../../../shared/media-catalog/eligibility";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import {
	type ImageQueueRow,
	type QueueKey,
	sameQueueKey,
} from "../../../shared/media-catalog/queue-row";
import { imageJobStore } from "../../db/image-job-store";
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
import { type DerivedRows, derivedRows, parseDerivedRequest } from "../queue/derived";
import { createSubmissionQueue } from "../queue/submission";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const credential = "fixture-minimax-many-key";
const taskId = "minimax-many-task-1";
const resultUrl = "https://cdn.example.net/minimax-many.png?sig=signed-result-sentinel";
const prompt = "Arrange <Picture 1> to <Picture 16> as one contact sheet";
const key: QueueKey = {
	provider: "poyo",
	model: "minimax-h3-image",
	route: "POST /api/generate/submit",
	operation: "reference-image-edit",
};
const row = queueRowFor(key) as ImageQueueRow;
const linkOf = (position: number) =>
	`https://media.example.com/sheet-${position}.png?sig=reference-sentinel-${position}`;
const hostedOf = (upload: number) => `https://files.poyo.ai/minimax-many-${upload}.png`;
const hour = 3_600_000;

/** One shape: its reference count and the positions that hold local files. */
type Shape = { readonly name: string; readonly total: number; readonly files: readonly number[] };
const shapes: readonly Shape[] = [
	{ name: "11 references with a file at 11", total: 11, files: [11] },
	{ name: "11 public URLs", total: 11, files: [] },
	{
		name: "16 references with 10 files at 7–16",
		total: 16,
		files: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
	},
	{ name: "16 public URLs", total: 16, files: [] },
];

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
let receipt: (upload: number) => { kind: "ready"; url: string; expiresAt?: number };
const scope = { owner: "creator", session: "minimax-many-session", draft: crypto.randomUUID() };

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
	receipt = (upload) => ({ kind: "ready", url: hostedOf(upload) });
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

async function open(rows: DerivedRows = derivedRows) {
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
				// The transfer, and any time a receipt spends, follows the handoff.
				await Promise.resolve();
				return receipt(uploads);
			},
			edit: (_provider, saved, request) => createPoyoImage(fetch).submit(saved, request),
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
		async close() {
			await files.close();
			jobs.close();
			await autoSave.close();
		},
	};
}
const restart = async (rows?: DerivedRows) => {
	await runtime?.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open(rows);
};
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);
const inFlight = new Set(["claimed", "uploading", "uploaded", "editing"]);
/** The job once its file dispatch has stopped or sent. */
async function dispatched(id: string) {
	for (let wait = 0; wait < 400; wait++) {
		const job = await imageJobStore(installation).get(id);
		if (job && !inFlight.has(job.file_phase ?? "")) return job;
		await Bun.sleep(5);
	}
	throw new Error("The file dispatch did not settle.");
}

/** The body Poyo.ai receives: each URL in its slot, and the uploads in slot order. */
function expectedBody(shape: Shape) {
	let upload = 0;
	return {
		model: key.model,
		input: {
			prompt,
			output_format: "png",
			// The largest tier (G16).
			resolution: "4K",
			size: "auto",
			image_urls: Array.from({ length: shape.total }, (_, index) =>
				shape.files.includes(index + 1) ? hostedOf(++upload) : linkOf(index + 1),
			),
		},
	};
}

/** Each file slot staged in its own draft, as the composer stages them. */
async function stagedFiles(shape: Shape) {
	if (!runtime) throw new Error("No runtime.");
	const staged = new Map<number, StageDescriptor>();
	for (const position of shape.files) {
		const bytes = new Uint8Array([...referencePng.subarray(0, 64), position]);
		staged.set(
			position,
			await runtime.stages.put(
				{ ...scope, draft: crypto.randomUUID() },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: bytes.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					width: 1,
					height: 1,
				},
			),
		);
	}
	return staged;
}

type Click = { kind: "file" | "url"; value: unknown };
/** Review, acknowledge D4, accept the unknown price: the click Queue sends, not yet sent. */
async function reviewed(shape: Shape): Promise<Click> {
	if (!runtime) throw new Error("No runtime.");
	const request = (
		references: unknown[],
		extra: Record<string, unknown> = {},
	): Record<string, unknown> => ({
		draft: { ...createDerivedDraft(row, prompt), references },
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});
	if (!shape.files.length) {
		const urls = Array.from({ length: shape.total }, (_, index) => ({
			kind: "url",
			url: linkOf(index + 1),
		}));
		const live = parseDerivedRequest(request(urls), "review");
		if (!live) throw new Error("The URL draft does not review.");
		const review = await runtime.queue.review("owner", live);
		if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
		// The MiniMax edit states the tier its size is billed at.
		expect(review.wording).toEqual(derivedWording(row, live.draft.options));
		const click = request(urls, { token: review.token, acceptUnknown: true, acknowledgeD4: true });
		return { kind: "url", value: click };
	}
	const staged = await stagedFiles(shape);
	const slots = (stages: ReadonlyMap<number, StageDescriptor>) =>
		Array.from({ length: shape.total }, (_, index) => {
			const stage = stages.get(index + 1);
			return stage ? { kind: "file", stage } : { kind: "url", url: linkOf(index + 1) };
		});
	const parse = (value: unknown, action: "review" | "submit") => {
		const live = parseFileRequest(value, action);
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived file request.");
		return live;
	};
	const review = await runtime.files.review(scope, parse(request(slots(staged)), "review"));
	if (!("token" in review)) throw new Error(`No file Review: ${JSON.stringify(review)}`);
	expect(review.files.map(({ position }) => position)).toEqual([...shape.files]);
	const renewed = new Map(review.files.map(({ position, stage }) => [position, stage]));
	return {
		kind: "file",
		value: request(slots(renewed), {
			token: review.token,
			acceptUnknown: true,
			acknowledgeD4: true,
		}),
	};
}
/** Sends a click as Queue does, on its own path. */
async function send(click: Click) {
	if (!runtime) throw new Error("No runtime.");
	if (click.kind === "url") {
		const live = parseDerivedRequest(click.value, "submit");
		if (!live) throw new Error("The click does not parse.");
		return runtime.queue.submit("owner", live);
	}
	const live = parseFileRequest(click.value, "submit");
	if (!live || "error" in live || !("derived" in live)) throw new Error("Expected a click.");
	return runtime.files.submit(scope, live);
}
/** One claim, its dispatch awaited. */
async function queueOnce(shape: Shape) {
	const click = await reviewed(shape);
	const claimed = await send(click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	if (click.kind === "file") await dispatched(claimed.jobId);
	return { id: claimed.jobId, click };
}

test("minimax-h3-image's edit is the representative for more than 10 references", () => {
	expect(row.references).toMatchObject({ min: 1, max: 16, documentedMax: 16 });
	expect(row.references?.order).toEqual({ promised: true });
	expect(derivedVerifiedOperations.find((entry) => sameQueueKey(entry.key, key))?.classes).toEqual([
		manyReferencesClass,
	]);
	expect(qualifiedClasses()).toContain(manyReferencesClass);
	expect(derivedWording(row).samePath).toStartWith(
		"minimax-h3-image is verified on Poyo.ai for more than 10 references.",
	);
});

for (const shape of shapes) {
	const files = shape.files.length;
	describe(shape.name, () => {
		test("acceptance: one ordered POST after each upload, and the image saves", async () => {
			runtime = await open();
			const { id } = await queueOnce(shape);
			expect(posts).toEqual([expectedBody(shape)]);
			expect(uploads).toBe(files);
			expect(await summary(id)).toMatchObject({ state: "waiting", taskId });
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
			expect(transfers).toBe(1);
		});

		test("confirmed failure: one POST, rejected, never resent or re-uploaded", async () => {
			submit = () => Response.json({ code: 400, error: { type: "validation_error" } });
			runtime = await open();
			const { id, click } = await queueOnce(shape);
			expect(await summary(id)).toMatchObject({ state: "rejected", retryable: false });
			await restart();
			expect(await send(click)).toEqual({ jobId: id });
			expect(posts).toEqual([expectedBody(shape)]);
			expect(uploads).toBe(files);
		});

		test("uncertain submission: unknown, with no re-upload, resend or status read", async () => {
			submit = () => new Response("upstream", { status: 502 });
			runtime = await open();
			const { id, click } = await queueOnce(shape);
			expect(await summary(id)).toMatchObject({ state: "unknown" });
			await restart();
			now += 60_000;
			await runtime.jobs.refresh(id);
			expect(await send(click)).toEqual({ jobId: id });
			expect(posts).toHaveLength(1);
			expect(uploads).toBe(files);
			expect(reads).toBe(0);
		});

		test("failed download: three CDN failures, then Retry download saves with no POST or upload", async () => {
			media = () => new Response(null, { status: 404 });
			runtime = await open();
			const { id } = await queueOnce(shape);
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
			expect(uploads).toBe(files);
		});

		test("throttling: a 429 closes the submit gate and the edit is not sent again", async () => {
			submit = () =>
				Response.json(
					{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
					{ status: 429, headers: { "retry-after": "30" } },
				);
			runtime = await open();
			const { id, click } = await queueOnce(shape);
			expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
			const gate = await installation.use((db) =>
				db.get<{ submit_after: number }>(
					sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
				),
			);
			expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
			expect(await send(click)).toEqual({ jobId: id });
			expect(posts).toEqual([expectedBody(shape)]);
			expect(uploads).toBe(files);
		});

		test("replay after a re-pin removes the row: the same click returns the job, which still saves", async () => {
			runtime = await open();
			const { id, click } = await queueOnce(shape);
			const removed: DerivedRows = {
				row: (asked) => (sameQueueKey(asked, key) ? undefined : derivedRows.row(asked)),
				schemas: derivedRows.schemas,
			};
			await restart(removed);
			expect(await send(click)).toEqual({ jobId: id });
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
			expect(posts).toEqual([expectedBody(shape)]);
			expect(uploads).toBe(files);
		});

		if (!files)
			test("expiry: automatic reads stop at the polling window, and Refresh reads the same task", async () => {
				runtime = await open();
				const { id } = await queueOnce(shape);
				now += 301_000;
				await runtime.jobs.resume();
				expect(await summary(id)).toMatchObject({ state: "waiting", canRefresh: true });
				expect(reads).toBe(0);
				status = finished;
				await runtime.jobs.refresh(id);
				await settle();
				expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
				expect(posts).toHaveLength(1);
			});
		else {
			test(`cooldown: ${files} ${files === 1 ? "file waits" : "files wait"} for room in the upload window, then claim`, async () => {
				runtime = await open();
				// Other uploads on the account leave room for fewer files than this request holds.
				await installation.use((db) =>
					db.run(
						sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${11 - files})
							INSERT INTO poyo_upload_start SELECT ${now} FROM n`,
					),
				);
				const click = await reviewed(shape);
				expect(await send(click)).toEqual({ error: "cooldown", until: now + 60_000 });
				expect(await imageJobStore(installation).list()).toEqual([]);
				expect(uploads).toBe(0);
				now += 60_001;
				const claimed = await send(click);
				if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
				await dispatched(claimed.jobId);
				expect(uploads).toBe(files);
				expect(posts).toEqual([expectedBody(shape)]);
			});

			test("expired link: an upload that outlives Poyo.ai's 72 hours stops the edit before any POST", async () => {
				// The first hosted copy expires after 72 hours; the last upload finishes after that.
				receipt = (upload) => {
					const expiresAt = now + 72 * hour;
					if (upload === files) now += 72 * hour + 1;
					return { kind: "ready", url: hostedOf(upload), ...(upload === 1 && { expiresAt }) };
				};
				runtime = await open();
				const { id, click } = await queueOnce(shape);
				expect(await imageJobStore(installation).get(id)).toMatchObject({
					state: "rejected",
					file_stop: "expired-link",
					file_stop_slot: shape.files[0],
				});
				expect(posts).toEqual([]);
				await restart();
				expect(await send(click)).toEqual({ jobId: id });
				expect(posts).toEqual([]);
				expect(uploads).toBe(files);
			});
		}
	});
}
