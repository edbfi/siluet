// The D2 fixtures for Ideogram's second-role references (G6b, T8) on ideogram-v4.6-edit, the
// verified representative: a public source image, one local guide and three URL guides on the file
// path, and a URL-only twin on ideogram-v4.5-edit. Each case keeps the body's source image and its
// guides in their slots, never resends, and saves through the shipped tracking and Gallery. Every
// provider response is an offline fixture; no live call is made.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { derivedWording, samePathSentence } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "../../../shared/image-studio/derived";
import { fillTemplate } from "../../../shared/image-studio/derived-request";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { buildPoyoDerivedTemplate } from "../../../shared/image-studio/poyo-derived";
import { derivedVerifiedOperations } from "../../../shared/media-catalog/derived-verified";
import { qualifiedClasses, secondRoleClass } from "../../../shared/media-catalog/eligibility";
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

const credential = "fixture-ideogram-guides-key";
const taskId = "ideogram-guides-task-1";
const resultUrl = "https://cdn.example.net/ideogram-guides.png?sig=signed-result-sentinel";
const prompt = "Restyle the room in the palette of the reference images";
const keyOf = (model: string): QueueKey => ({
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "reference-image-edit",
});
const linkOf = (position: number) =>
	`https://media.example.com/room-${position}.png?sig=reference-sentinel-${position}`;
const hostedOf = (upload: number) => `https://files.poyo.ai/ideogram-guide-${upload}.png`;
const hour = 3_600_000;

/**
 * One shape: its model, the source image (always a public URL here), four guides after it, the
 * positions that hold local files, and Images where it asks for more than one.
 */
type Shape = {
	readonly name: string;
	readonly model: string;
	readonly files: readonly number[];
	readonly n?: number;
};
const shapes: readonly Shape[] = [
	{
		name: "v4.6-edit: a URL source, a local guide and three URL guides",
		model: "ideogram-v4.6-edit",
		files: [2],
	},
	{ name: "v4.5-edit: a URL source and four URL guides", model: "ideogram-v4.5-edit", files: [] },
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
const scope = { owner: "creator", session: "ideogram-guides-session", draft: crypto.randomUUID() };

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

async function open(rows: DerivedRows = derivedRows, advanceUploadWaits = false) {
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
			...(advanceUploadWaits && {
				sleep: async (ms: number) => {
					now += ms;
				},
			}),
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

/** The signed draft: the source image in `references`, the guides after it, files by position. */
const draftOf = (shape: Shape) => {
	const slot = (position: number) =>
		shape.files.includes(position) ? { kind: "file" } : { kind: "url", url: linkOf(position) };
	const draft = createDerivedDraft(queueRowFor(keyOf(shape.model)) as ImageQueueRow, prompt);
	return {
		...draft,
		...(shape.n && { options: { ...draft.options, n: shape.n } }),
		references: [slot(1)],
		guides: [2, 3, 4, 5].map(slot),
	};
};
/** The body Poyo.ai receives: the template with each upload's hosted URL in its slot. */
function expectedBody(shape: Shape) {
	const row = queueRowFor(keyOf(shape.model)) as ImageQueueRow;
	const valid = validateDerivedDraft(row, draftOf(shape));
	if (!valid.ok) throw new Error(JSON.stringify(valid.errors));
	const filled = fillTemplate(
		buildPoyoDerivedTemplate(row, valid.draft),
		Object.fromEntries(shape.files.map((position, index) => [position, hostedOf(index + 1)])),
	);
	if (!filled) throw new Error("The template has an unfilled slot.");
	return { model: shape.model, input: filled.body.input as Record<string, unknown> };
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
	const signed = draftOf(shape);
	const request = (
		draft: object,
		extra: Record<string, unknown> = {},
	): Record<string, unknown> => ({
		draft,
		operationKey: keyOf(shape.model),
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});
	const ack = { acceptUnknown: true, acknowledgeD4: true };
	if (!shape.files.length) {
		const live = parseDerivedRequest(request(signed), "review");
		if (!live) throw new Error("The URL draft does not review.");
		const review = await runtime.queue.review("owner", live);
		if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
		expect(review.wording.edit?.guides).toBe(
			"Poyo.ai does not say whether the order of reference images matters.",
		);
		return { kind: "url", value: request(signed, { token: review.token, ...ack }) };
	}
	const staged = await stagedFiles(shape);
	const withStages = (stages: ReadonlyMap<number, StageDescriptor>) => {
		const slot = (position: number) => {
			const stage = stages.get(position);
			return stage ? { kind: "file", stage } : { kind: "url", url: linkOf(position) };
		};
		return { ...signed, references: [slot(1)], guides: [2, 3, 4, 5].map(slot) };
	};
	const parse = (value: unknown, action: "review" | "submit") => {
		const live = parseFileRequest(value, action);
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived file request.");
		return live;
	};
	const review = await runtime.files.review(scope, parse(request(withStages(staged)), "review"));
	if (!("token" in review)) throw new Error(`No file Review: ${JSON.stringify(review)}`);
	expect(review.files.map(({ position }) => position)).toEqual([...shape.files]);
	const renewed = new Map(review.files.map(({ position, stage }) => [position, stage]));
	return { kind: "file", value: request(withStages(renewed), { token: review.token, ...ack }) };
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

test("ideogram-v4.6-edit is the representative for second-role references", () => {
	const key = keyOf("ideogram-v4.6-edit");
	const row = queueRowFor(key) as ImageQueueRow;
	expect(row.guides).toMatchObject({ wire: "reference_image_urls", min: 0, max: 4 });
	expect(derivedVerifiedOperations.find((entry) => sameQueueKey(entry.key, key))?.classes).toEqual([
		secondRoleClass,
	]);
	expect(qualifiedClasses()).toContain(secondRoleClass);
	expect(derivedWording(row).samePath).toStartWith(
		"ideogram-v4.6-edit is verified on Poyo.ai for second-role reference.",
	);
	// v4.5-edit is contract-covered on the same path.
	expect(derivedWording(queueRowFor(keyOf("ideogram-v4.5-edit")) as ImageQueueRow).samePath).toBe(
		samePathSentence,
	);
});

test("Images on the file path: a local guide's set posts its count once, stores the set contract and replays with no POST", async () => {
	const shape: Shape = { ...shapes[0], name: "v4.6-edit: three images", n: 3 };
	runtime = await open();
	const { id, click } = await queueOnce(shape);
	expect(posts).toEqual([expectedBody(shape)]);
	expect(posts[0].input.n).toBe(3);
	expect(uploads).toBe(1);
	expect(JSON.parse((await imageJobStore(installation).get(id))?.contract ?? "null").save).toEqual({
		version: 2,
		kind: "ordered-image-set",
		count: 3,
		mimes: ["image/png", "image/jpeg", "image/webp"],
		profile: "standard",
	});
	// Replay, before and after a restart, returns the same job and sends nothing more.
	expect(await send(click)).toEqual({ jobId: id });
	await restart();
	expect(await send(click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(uploads).toBe(1);
});

for (const shape of shapes) {
	const files = shape.files.length;
	describe(shape.name, () => {
		test("acceptance: the source image and its guides in their slots, one POST, and the image saves", async () => {
			runtime = await open();
			const { id } = await queueOnce(shape);
			expect(posts).toEqual([expectedBody(shape)]);
			expect(posts[0].input.image_urls).toEqual([linkOf(1)]);
			expect(posts[0].input.reference_image_urls).toHaveLength(4);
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
			const key = keyOf(shape.model);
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
			test("cooldown: the guide claims and waits for room in the upload window", async () => {
				runtime = await open(derivedRows, true);
				await installation.use((db) =>
					db.run(
						sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${11 - files})
							INSERT INTO poyo_upload_start SELECT ${now} FROM n`,
					),
				);
				const click = await reviewed(shape);
				const claimed = await send(click);
				if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
				await dispatched(claimed.jobId);
				expect(uploads).toBe(files);
				expect(posts).toEqual([expectedBody(shape)]);
			});

			test("expired link: a hosted guide past Poyo.ai's 72 hours stops the edit before any POST", async () => {
				receipt = (upload) => {
					const expiresAt = now + 72 * hour;
					now += 72 * hour + 1;
					return { kind: "ready", url: hostedOf(upload), ...(upload === 1 && { expiresAt }) };
				};
				runtime = await open();
				const { id, click } = await queueOnce(shape);
				expect(await imageJobStore(installation).get(id)).toMatchObject({
					state: "rejected",
					file_stop: "expired-link",
					file_stop_slot: shape.files[0],
				});
				// Jobs names the guide by its role.
				expect((await summary(id))?.message).toBe(
					"The hosted link for reference image 1 expired before the edit was sent.",
				);
				expect(posts).toEqual([]);
				await restart();
				expect(await send(click)).toEqual({ jobId: id });
				expect(posts).toEqual([]);
				expect(uploads).toBe(files);
			});
		}
	});
}
