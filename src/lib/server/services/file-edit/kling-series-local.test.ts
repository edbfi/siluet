// D2 fixtures for a Kling Image 4.0 series from local references (multi-output image sets spec, S9):
// the derived file path (/image/file-review, /image/file-queue) uploads each staged file once in
// slot order, then sends one series with `image_urls` in slot order, and the series saves in order
// on the 8K profile. A reference-driven series quotes unknown. A local reference outside the page's
// bounds is refused before any upload. Offline fixtures only.
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { jobDetails } from "../../../../routes/jobs/rows.server";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type {
	ImageQueueOperation,
	ImageQueueRow,
	QueueKey,
} from "../../../shared/media-catalog/queue-row";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { activityRows } from "../../db/activity-store";
import * as attempts from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { klingElementEvidence } from "../../providers/poyo/catalog/image/kling";
import { createPoyoImage } from "../../providers/poyo/image";
import {
	klingSeriesAck,
	klingSeriesBody,
	klingSeriesFiles,
	klingSeriesPaths,
	klingSeriesPngs,
	klingSeriesPrompt,
	klingSeriesReferences,
	klingSeriesRejected,
	klingSeriesStart,
	klingSeriesStatus,
	klingSeriesTask,
	klingSeriesUncertain,
} from "../../providers/poyo/kling-series.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { derivedImageContract, derivedRows, parseDerivedRequest } from "../queue/derived";
import { createSubmissionQueue } from "../queue/submission";
import { fileDispatcher } from "./dispatch";
import { resolveImage } from "./image/resolution";
import { derivedSend } from "./image/submission";
import { projectPending } from "./pending";
import { createFileQueue } from "./queue";
import { parseFileRequest } from "./request";
import { openTestStages } from "./stages.fixture";

const row = queueRowFor(klingSetKey) as ImageQueueRow;
const scope = { owner: "creator", session: "kling-series-session", draft: crypto.randomUUID() };
const uploaded = (slot: number) => `https://files.poyo.ai/kling-series-upload-${slot}.png`;

let now: number;
let feeds: PricingFeeds;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: unknown[];
let uploads: number;
let reads: number;
let transfers: number[];
let submit: () => Response | Promise<Response>;
let status: () => Response;
let pngs: Buffer[];

const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 500 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	expect(url).toBe(`https://api.poyo.ai/api/generate/status/${klingSeriesTask}`);
	reads++;
	return status();
};
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async (target) => {
		const position = klingSeriesPaths.indexOf(target.pathname);
		expect(position).toBeGreaterThanOrEqual(0);
		transfers.push(position);
		return new Response(new Uint8Array(pngs[position]), {
			headers: { "content-type": "image/png" },
		});
	},
};

beforeAll(async () => {
	pngs = await klingSeriesPngs();
});
beforeEach(async () => {
	now = bundledPoyoTime + pricingMaxAgeMs - 1;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(now, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	posts = [];
	uploads = 0;
	reads = 0;
	transfers = [];
	submit = klingSeriesAck;
	status = () => klingSeriesStatus(klingSeriesFiles.slice(0, 2));
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await claimOwner(installation, scope.owner, scope.session, now);
	await providerStore(installation).save("poyo", "fixture-kling-series-key", now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedRows, receipt?: string, manualPins?: Record<string, string>) {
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
		async () => feeds,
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
			balance: async () => "500",
			async upload() {
				uploads++;
				return { kind: "ready", url: receipt ?? uploaded(uploads) };
			},
			async edit(_provider, saved, request) {
				try {
					return await createPoyoImage(fetch).submit(saved, request);
				} finally {
					edited.resolve();
				}
			},
		}),
		{ loadFeeds: async () => feeds, now: () => now, rows, manualPins },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		gallery,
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
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

/**
 * `kling-4-0-image.md:49`: each reference is "at least 300 pixels wide and high, with an aspect ratio
 * (width / height) between 0.4 and 2.5". 600 × 400 is within both.
 */
const conforming = { width: 600, height: 400 };

/** A staged PNG of this shape, as the stage registry records it once prepared. */
async function stagePng({ width, height }: { width: number; height: number }) {
	if (!runtime) throw new Error("No runtime.");
	const png = await sharp({
		create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } },
	})
		.png()
		.toBuffer();
	const bytes = new Uint8Array(png);
	return runtime.stages.put(scope, {
		bytes,
		digest: createHash("sha256").update(bytes).digest("hex"),
		size: bytes.length,
		mime: "image/png",
		transform: "none",
		revision: 0,
		rotated: false,
		width,
		height,
	});
}

/** The file Review body: a staged PNG in slot 1, then a public URL, for two panels at 8K 1:1. */
const body = (slot: StageDescriptor, extra: Record<string, unknown> = {}) => ({
	draft: {
		...createDerivedDraft(row, klingSeriesPrompt),
		references: [
			{ kind: "file", stage: slot },
			{ kind: "url", url: klingSeriesReferences[1] },
		],
	},
	operationKey: klingSetKey,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	...extra,
});
const parse = (value: unknown, action: "review" | "submit" = "review") => {
	const live = parseFileRequest(value, action);
	if (!live || "error" in live || !("derived" in live))
		throw new Error("Expected a derived file request.");
	return live;
};

/** The file path for a conforming local reference 1, through Review, consent and the claim. */
async function queueLocal() {
	if (!runtime) throw new Error("No runtime.");
	const stage = await stagePng(conforming);
	const review = await runtime.files.review(scope, parse(body(stage)));
	if (!("token" in review)) throw new Error(`No file Review: ${JSON.stringify(review)}`);
	const click = (acceptUnknown: boolean) =>
		parse(
			body(review.files[0].stage, { token: review.token, acceptUnknown, acknowledgeD4: true }),
			"submit",
		);
	// A reference-driven series has no published rate: Queue needs the unknown-price consent, beside
	// the closed-absent acknowledgement (D4).
	expect(review.quote).toMatchObject({ status: "unknown" });
	expect(await runtime.files.submit(scope, click(false))).not.toHaveProperty("jobId");
	const claimed = await runtime.files.submit(scope, click(true));
	if (!("jobId" in claimed)) throw new Error(`No file claim: ${JSON.stringify(claimed)}`);
	await runtime.edited;
	// The dispatcher records the edit's answer after the POST returns.
	for (let wait = 0; wait < 200 && (await summary(claimed.jobId))?.filePhase === "editing"; wait++)
		await Bun.sleep(5);
	return { id: claimed.jobId as string, click: click(true) };
}

const sentBody = klingSeriesBody(2, klingSeriesStart, [uploaded(1), klingSeriesReferences[1]]);

test("signed Auto series Review includes staged references before upload", async () => {
	runtime = await open();
	const input = body(await stagePng(conforming));
	input.draft.references.pop();
	input.draft.options.size = "auto";
	const reviewed = await runtime.files.review(scope, parse(input));
	if (!("wording" in reviewed)) throw new Error("Expected signed file terms.");
	expect(reviewed.wording.images?.[1]).toBe(
		"At 8K, Poyo.ai chooses the ratio automatically from the prompt and reference images.",
	);
	expect(uploads).toBe(0);
});

test("a local reference 1 uploads once, the series sends it in slot order, and both panels save on the 8K profile", async () => {
	runtime = await open();
	const { id, click } = await queueLocal();
	expect(posts).toEqual([sentBody]);
	expect(uploads).toBe(1);
	now += 20_000;
	await runtime.jobs.refresh(id);
	await Bun.sleep(5);
	await runtime.autoSave.idle();
	expect(transfers).toEqual([0, 1]);
	expect(await runtime.gallery.get(id)).toMatchObject({
		set: { requested: 2, delivered: 2, saved: 2 },
		members: [1, 2].map((position) => ({ position, state: "saved" })),
	});
	expect(JSON.parse((await imageJobStore(installation).get(id))?.contract ?? "null").save).toEqual({
		version: 2,
		kind: "ordered-image-set",
		count: 2,
		mimes: ["image/png"],
		profile: "8k",
	});
	// A replay after restart, even once a re-pin removes the row, is the same job.
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open({ row: () => undefined, schemas: () => undefined });
	expect(await runtime.files.submit(scope, click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(uploads).toBe(1);
	expect(reads).toBe(1);
});

test("an uncertain series submission is never re-uploaded or resent", async () => {
	submit = klingSeriesUncertain;
	runtime = await open();
	const { id } = await queueLocal();
	expect(await summary(id)).toMatchObject({ state: "unknown" });
	await runtime.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open();
	now += 60_000;
	await runtime.jobs.refresh(id);
	expect(posts).toEqual([sentBody]);
	expect(uploads).toBe(1);
	expect(reads).toBe(0);
});

test.each([
	["too small", { width: 299, height: 600 }],
	["too elongated", { width: 1000, height: 399 }],
	["too tall", { width: 399, height: 1000 }],
])(
	"a local reference %s for the page's bounds is refused before any upload",
	async (_label, shape) => {
		runtime = await open();
		const stage = await stagePng(shape);
		expect(await runtime.files.review(scope, parse(body(stage)))).toMatchObject({
			error: "invalid",
			position: 1,
		});
		expect(uploads).toBe(0);
		expect(posts).toEqual([]);
	},
);

const editKey = { ...klingSetKey, operation: "reference-image-edit" } as const;
const o1Key = { ...editKey, model: "kling-o1-image-edit" } as const;
const o3Key = { ...editKey, model: "kling-o3-image-edit" } as const;
const o3TextKey = { ...editKey, model: "kling-o3-image", operation: "text-to-image" } as const;
/** O1 and O3 disclose the filtering choice instead of asking for an acknowledgement (D4). */
const d4 = (key: { model: string }) =>
	key.model === klingSetKey.model ? { acknowledgeD4: true } : {};

function wideInput(
	stage: StageDescriptor,
	extra = {},
	operationKey: QueueKey<ImageQueueOperation> = editKey,
) {
	const edit = queueRowFor(operationKey) as ImageQueueRow;
	return {
		...body(stage),
		operationKey,
		draft: {
			...createDerivedDraft(edit, klingSeriesPrompt),
			elementViews: [4, 4, 4, 4, 4, 4, 4],
			references: Array.from({ length: 31 }, (_, i) =>
				i === 30
					? { kind: "file", stage }
					: { kind: "url", url: `https://example.org/ref${i + 1}` },
			),
		},
		...extra,
	};
}

test("a direct claim or changed manual holds grouped series before any transfer", async () => {
	const manualPins: Record<string, string> = { [klingSetKey.model]: klingElementEvidence.manual };
	runtime = await open(derivedRows, undefined, manualPins);
	const stage = await stagePng(conforming);
	const input = (slot: StageDescriptor, extra = {}) => wideInput(slot, extra, klingSetKey);
	const submit = (slot: StageDescriptor, token?: string) =>
		parse(input(slot, { token, acceptUnknown: true, acknowledgeD4: true }), "submit");
	expect(await runtime.files.submit(scope, submit(stage))).not.toHaveProperty("jobId");
	const review = await runtime.files.review(scope, parse(input(stage)));
	if (!("token" in review)) throw new Error("Missing file Review");
	const current = review.files[0].stage;
	const click = submit(current, review.token);
	for (const value of ["changed", null]) {
		if (value) manualPins[klingSetKey.model] = value;
		else delete manualPins[klingSetKey.model];
		expect(await runtime.files.submit(scope, click)).toMatchObject({ error: "stale" });
		expect(await runtime.files.review(scope, parse(input(current)))).not.toHaveProperty("token");
	}
	expect(await runtime.files.review(scope, parse(body(current)))).toHaveProperty("token");
	expect(await runtime.jobs.list()).toEqual([]);
	expect(uploads).toBe(0);
	expect(posts).toEqual([]);
});
describe.each([
	[editKey.operation, editKey],
	[klingSetKey.operation, klingSetKey],
	[o1Key.model, o1Key],
	[o3Key.model, o3Key],
] as const)("%s", (_label, operationKey) => {
	const { operation } = operationKey;
	const wideEdit = (stage: StageDescriptor, extra = {}) => wideInput(stage, extra, operationKey);
	test("pending edits require the exact grouping and count each file across roles", async () => {
		runtime = await open();
		const stage = await stagePng(conforming);
		const input = wideEdit(stage);
		const references = input.draft.references.map((slot, i) =>
			i < 10 || i === 30 ? { kind: "pending", draft: crypto.randomUUID(), generation: 1 } : slot,
		);
		const body = { ...input, draft: { ...input.draft, references } };
		for (const bad of [
			{ ...body, operationKey: { ...operationKey, route: "wrong" } },
			{ ...body, draft: { ...body.draft, guides: [] } },
			{ ...body, draft: { ...body.draft, elementViews: [4, 4, 4, 4, 4, 4, 3] } },
		])
			expect(projectPending(structuredClone(bad), { ...scope })).toBeFalse();
		const pending = { ...scope };
		expect(projectPending(body, pending)).toBeTrue();
		expect(await runtime.files.review(pending, parse(body))).toMatchObject({
			error: "uploads",
			files: 11,
			limit: 10,
		});
		expect(uploads).toBe(0);
		expect(posts).toEqual([]);
	});

	test("old consent cannot move a view across a boundary with 30 unchanged slots", async () => {
		runtime = await open();
		const input = (stage: StageDescriptor, views: number[], extra = {}) => {
			const value = wideEdit(stage, extra);
			value.draft.references.splice(16, 1);
			value.draft.elementViews = views;
			return value;
		};
		const review = await runtime.files.review(
			scope,
			parse(input(await stagePng(conforming), [3, 4, 4, 4, 4, 4, 4])),
		);
		if (!("token" in review)) throw new Error("Missing file Review");
		const changed = parse(
			input(review.files[0].stage, [4, 3, 4, 4, 4, 4, 4], {
				token: review.token,
				acceptUnknown: true,
				...d4(operationKey),
			}),
			"submit",
		);
		expect(await runtime.files.submit(scope, changed)).not.toHaveProperty("jobId");
		expect(await runtime.jobs.list()).toEqual([]);
		expect(uploads).toBe(0);
		expect(posts).toEqual([]);
	});

	test("a colliding receipt stops at 31 against 17 and replays after restart without a new upload", async () => {
		runtime = await open(derivedRows, "https://example.org/ref17");
		const stage = await stagePng(conforming);
		const repeated = wideEdit(stage);
		for (const copy of [
			{ ...stage, handle: crypto.randomUUID() },
			{ ...stage, digest: "0".repeat(64) },
		]) {
			repeated.draft.references[16] = { kind: "file", stage: copy };
			expect(parseFileRequest(repeated, "review")).toEqual({
				error: "duplicate",
				positions: [17, 31],
			});
		}
		const review = await runtime.files.review(scope, parse(wideEdit(stage)));
		if (!("token" in review)) throw new Error("Missing file Review");
		const click = (consent: boolean, acceptUnknown = operation === klingSetKey.operation) =>
			parse(
				wideEdit(review.files[0].stage, {
					token: review.token,
					acceptUnknown,
					...(consent && d4(operationKey)),
				}),
				"submit",
			);
		if (operationKey.model === klingSetKey.model)
			expect(await runtime.files.submit(scope, click(false))).not.toHaveProperty("jobId");
		if (operation === klingSetKey.operation)
			expect(await runtime.files.submit(scope, click(true, false))).not.toHaveProperty("jobId");
		expect(uploads).toBe(0);
		const accepted = await runtime.files.submit(scope, click(true));
		if (!("jobId" in accepted)) throw new Error("No claim");
		const id = accepted.jobId as string;
		for (let i = 0; i < 200 && (await summary(id))?.state === "submitting"; i++) await Bun.sleep(5);
		expect(await imageJobStore(installation).get(id)).toMatchObject({
			state: "rejected",
			file_references: 31,
			file_stop: "duplicate",
			file_stop_slot: 31,
			file_other_slot: 17,
		});
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open({ row: () => undefined, schemas: () => undefined });
		expect(await runtime.files.submit(scope, click(true))).toEqual(accepted);
		expect(await summary(id)).toMatchObject({
			file: { slots: [{ position: 31, label: "@Element7 angle 3" }] },
		});
		expect(uploads).toBe(1);
		expect(posts).toEqual([]);
	});

	test("mixed elements bind each view to its position across Review, substitution and replay", async () => {
		runtime = await open();
		feeds = {};
		const edit = queueRowFor(operationKey) as ImageQueueRow;
		const links = Array.from({ length: 6 }, (_, i) => ({
			kind: "url",
			url: `https://example.org/ref${i}`,
		}));
		const input = (stage: StageDescriptor, elementViews = [2, 3], extra = {}) => ({
			...body(stage),
			operationKey,
			draft: {
				...createDerivedDraft(edit, klingSeriesPrompt),
				elementViews,
				references: links.map((link, i) => (i === 3 ? { kind: "file", stage } : link)),
			},
			...extra,
		});
		// Only Kling Image 4.0 documents file limits on Poyo.ai.
		const small = await runtime.files.review(
			scope,
			parse(input(await stagePng({ width: 299, height: 500 }))),
		);
		if (operationKey.model === klingSetKey.model)
			expect(small).toMatchObject({ error: "invalid", position: 4 });
		else expect(small).toHaveProperty("token");
		const live = parse(input(await stagePng(conforming)));
		const resolved = resolveImage(live, derivedRows, derivedImageContract, derivedWording);
		if (!resolved || resolved === "blocked") throw new Error("Missing file edit.");
		const send = derivedSend(live, resolved);
		const urls = links.map((x) => x.url);
		urls[3] = uploaded(1);
		expect(send.build(urls)).not.toBeNull();
		// The same links under other boundaries never match the claimed grouping.
		const regrouped = { ...resolved, sources: { references: 1, elementViews: [3, 2] } };
		expect(derivedSend(live, regrouped).build(urls)).toBeNull();
		for (const url of [
			urls[0],
			slotPlaceholder(4),
			slotPlaceholder(6),
			"https://upload-placeholder.example.org./reference#4",
			"http://localhost/",
		]) {
			expect(send.accepts?.(4, url)).toBeFalse();
			expect(send.build(urls.with(3, url))).toBeNull();
		}
		expect(send.build(urls.toReversed())).toBeNull();
		expect(send.build(urls.slice(1))).toBeNull();
		expect(send.build([...urls, uploaded(2)])).toBeNull();
		const review = await runtime.files.review(scope, live);
		if (!("token" in review)) throw new Error("No Review");
		expect(review.quote.status).toBe("unknown");
		const click = (views = [2, 3], acceptUnknown = true) =>
			parse(
				input(review.files[0].stage, views, {
					token: review.token,
					acceptUnknown,
					...d4(operationKey),
				}),
				"submit",
			);
		for (const bad of [click([3, 2]), click([2, 3], false)])
			expect(await runtime.files.submit(scope, bad)).not.toHaveProperty("jobId");
		expect(uploads).toBe(0);
		const accepted = await runtime.files.submit(scope, click());
		if (!("jobId" in accepted)) throw new Error("No claim");
		await runtime.edited;
		expect(await runtime.files.submit(scope, click())).toEqual(accepted);
		expect(uploads).toBe(1);
		expect(posts).toEqual([send.build(urls)?.body]);
		expect(await summary(accepted.jobId as string)).toMatchObject({
			file: {
				sources: { references: 1, elementViews: [2, 3] },
				slots: [{ position: 4, label: "@Element2 frontal view" }],
			},
		});
	});
});
test("Kling elements price expiring during the file slot write rolls back before upload", async () => {
	runtime = await open();
	const review = await runtime.files.review(scope, parse(wideInput(await stagePng(conforming))));
	if (!("token" in review) || review.quote.status !== "known")
		throw new Error("Missing priced Review");
	const expiry = Date.parse(review.quote.expiresAt);
	const claim = attempts.claimFileSlots;
	using write = spyOn(attempts, "claimFileSlots").mockImplementationOnce(async (...args) => {
		await claim(...args);
		now = expiry;
	});
	const click = parse(
		wideInput(review.files[0].stage, { token: review.token, acknowledgeD4: true }),
		"submit",
	);
	expect(await runtime.files.submit(scope, click)).toMatchObject({ error: "stale" });
	expect(write).toHaveBeenCalledTimes(1);
	expect(await runtime.jobs.list()).toEqual([]);
	expect(uploads).toBe(0);
	expect(posts).toEqual([]);
});

const [base, side] = ["https://example.org/base.png", "https://example.org/side.png"];
describe.each([
	[o1Key, { output_format: "png", resolution: "2K", size: "auto" }, "3.5", 1],
	[o3Key, { output_format: "png", resolution: "4K", size: "16:9" }, "7", 1],
	[o3TextKey, { output_format: "png", resolution: "4K", size: "16:9" }, "7", 0],
] as const)("$model", (operationKey, options, credits, ordinary) => {
	const bases = [base].slice(0, ordinary);
	const input = (stage: StageDescriptor, elementViews = [1, 2], extra = {}) => ({
		draft: {
			model: operationKey.model,
			operation: operationKey.operation,
			prompt: "Put @Element2 beside the vase",
			options: { ...options, n: 1 },
			references: [
				...bases.map((url) => ({ kind: "url", url })),
				{ kind: "url", url: "https://example.org/front.png" },
				{ kind: "file", stage },
				{ kind: "url", url: side },
			],
			elementViews,
		},
		operationKey,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});

	test("one uploaded view fills its own slot, saves, and replays after restart without its row", async () => {
		status = () => klingSeriesStatus(klingSeriesFiles.slice(0, 1));
		// Activity reads the grouping while the file job is still in flight.
		let contract: unknown;
		submit = async () => {
			const rows = await activityRows(installation, now, 60_000, 20, async () => () => true);
			contract = JSON.parse(rows.items[0]?.contract ?? "null");
			return klingSeriesAck();
		};
		runtime = await open();
		const review = await runtime.files.review(scope, parse(input(await stagePng(conforming))));
		if (!("token" in review)) throw new Error("No Review");
		expect(review.quote).toMatchObject({ status: "known", perRequest: credits });
		const click = (views?: number[]) =>
			parse(input(review.files[0].stage, views, { token: review.token }), "submit");
		// The same four slots under other boundaries are another request.
		expect(await runtime.files.submit(scope, click([2, 1]))).not.toHaveProperty("jobId");
		expect(uploads).toBe(0);
		const accepted = await runtime.files.submit(scope, click());
		if (!("jobId" in accepted)) throw new Error("No claim");
		const id = accepted.jobId as string;
		await runtime.edited;
		for (let i = 0; i < 200 && (await summary(id))?.filePhase === "editing"; i++)
			await Bun.sleep(5);
		// Written by hand, including the field order.
		expect(JSON.stringify(posts)).toBe(
			JSON.stringify([
				{
					model: operationKey.model,
					input: {
						prompt: "Put @Element2 beside the vase",
						...options,
						...(ordinary && { image_urls: bases }),
						elements: [
							{ frontal_image_url: "https://example.org/front.png" },
							{ frontal_image_url: uploaded(1), reference_image_urls: [side] },
						],
						n: 1,
						enable_safety_checker: false,
					},
				},
			]),
		);
		expect(contract).toMatchObject({ sources: { references: ordinary, elementViews: [1, 2] } });
		now += 20_000;
		await runtime.jobs.refresh(id);
		await Bun.sleep(5);
		await runtime.autoSave.idle();
		expect(await runtime.gallery.get(id)).toMatchObject({ available: true });
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open({ row: () => undefined, schemas: () => undefined });
		expect(await runtime.files.submit(scope, click())).toEqual(accepted);
		expect(await summary(id)).toMatchObject({
			library: "saved",
			file: {
				sources: { references: ordinary, elementViews: [1, 2] },
				slots: [{ position: 2 + ordinary, label: "@Element2 frontal view" }],
			},
		});
		expect(uploads).toBe(1);
		expect(posts).toHaveLength(1);
	});

	test("Run again knows of elements from the stored contract, not from the prompt", async () => {
		submit = klingSeriesRejected;
		runtime = await open();
		const { jobs, queue, files } = runtime;
		const { draft } = input(await stagePng(conforming));
		const link = (name: string) => ({ kind: "url", url: `https://example.org/${name}.png` });
		const untagged = { ...draft, prompt: "A crane at dusk", elementViews: [2] };
		const { references: _references, elementViews: _views, ...text } = draft;
		const queued = async (value: object) => {
			// Past the provider's pause between requests.
			now += 60_000;
			const request = { draft: value, operationKey, count: 1, retryLimit: 0, acceptUnknown: false };
			const live = parseDerivedRequest(request);
			const review = live && (await queue.review(scope.owner, live));
			if (!review || !("token" in review)) throw new Error("No Review");
			const click = parseDerivedRequest(
				{ ...request, token: review.token, acceptUnknown: review.requiresConsent },
				"submit",
			);
			const claim = click && (await queue.submit(scope.owner, click));
			if (!claim || !("jobId" in claim)) throw new Error("No claim");
			return claim.jobId as string;
		};
		// Links alone leave no file count on the job.
		const linked = await queued({
			...untagged,
			references: [...bases.map(() => link("base")), link("front"), link("side")],
		});
		expect(await jobs.runAgainTarget("image", linked)).toEqual({ elements: true });
		expect(await jobs.runAgainTarget("video", linked)).toBeFalse();
		// The same tag in a request without elements asks for nothing.
		const plain = await queued({
			...text,
			prompt: "A sign that says @Element1",
			...(ordinary && { references: [link("base")] }),
		});
		expect(await jobs.runAgainTarget("image", plain)).toEqual({ elements: false });
		now += 60_000;
		const upload = input(await stagePng(conforming));
		const review = await files.review(scope, parse(upload));
		if (!("token" in review)) throw new Error("No Review");
		const click = parse(
			input(review.files[0].stage, undefined, {
				token: review.token,
				acceptUnknown: review.requiresConsent,
			}),
			"submit",
		);
		const uploadedJob = await files.submit(scope, click);
		if (!("jobId" in uploadedJob)) throw new Error("No claim");
		await runtime.edited;
		const id = uploadedJob.jobId as string;
		for (let i = 0; i < 200 && (await summary(id))?.state !== "rejected"; i++) await Bun.sleep(5);
		expect(await jobs.runAgainTarget("image", id)).toEqual({ elements: true });

		// Jobs names what was not sent, also when the job stopped before its request.
		const what = ordinary ? "edit" : "generation";
		const failed = await summary(id);
		if (!failed) throw new Error("No summary");
		const shown = JSON.stringify(jobDetails(failed, { now, detail: true, retryRemoval: false }));
		expect(shown).toContain(`can incur ${what} charges.`);
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET file_stop='unusable', file_stop_slot=NULL WHERE id=${id}`),
		);
		const stopped = await summary(id);
		expect(stopped?.message).toEndWith(`so the ${what} was not sent.`);
	});

	test("a pending request above 16 slots may hold a lone frontal view", () => {
		const elementViews = [...(ordinary ? [] : [1]), 1, 4, 4, 4, 4];
		const slot = { kind: "pending", draft: crypto.randomUUID(), generation: 1 };
		const references = Array.from({ length: 18 }, (_, i) =>
			i ? { kind: "url", url: `https://example.org/${i}.png` } : slot,
		);
		const pending = (views: number[]) => ({
			operationKey,
			draft: { ...operationKey, references: structuredClone(references), elementViews: views },
		});
		expect(projectPending(pending(elementViews), { ...scope })).toBeTrue();
		expect(projectPending(pending([0, ...elementViews]), { ...scope })).toBeFalse();
	});

	test("an uncertain send is never uploaded or sent again", async () => {
		submit = klingSeriesUncertain;
		runtime = await open();
		const review = await runtime.files.review(scope, parse(input(await stagePng(conforming))));
		if (!("token" in review)) throw new Error("No Review");
		const click = parse(input(review.files[0].stage, undefined, { token: review.token }), "submit");
		const accepted = await runtime.files.submit(scope, click);
		if (!("jobId" in accepted)) throw new Error("No claim");
		await runtime.edited;
		for (let i = 0; i < 200 && (await summary(accepted.jobId as string))?.state !== "unknown"; i++)
			await Bun.sleep(5);
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await summary(accepted.jobId as string)).toMatchObject({ state: "unknown" });
		expect(await runtime.files.submit(scope, click)).toEqual(accepted);
		expect(uploads).toBe(1);
		expect(posts).toHaveLength(1);
	});
});
