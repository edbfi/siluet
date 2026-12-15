// D2 fixtures for T2's Images rows (multi-output image sets spec, T2): ToAPIs MiniMax H3 Image
// (1–10), GPT-Image-2.6 Flare and Sunburst Official (1–4) and Kling Image 4.0 (1–9), text and
// edit. More than one image stays unknown before output (G10c), so a set never quotes a total. Each row: exact bodies at one image
// and at both ends of its range, Review's set lines, a set saved by position and replayed across
// restart with one POST, and one image on the single-image contract. H3 text-to-image, the D2
// representative, and one Official row also cover the submission outcomes, structural holds, a
// short delivery, H3's `failed_images`, a refused and an unusable member, a transient last member,
// `expires_at` passing mid-set and a failed download. The general set mechanics are S1a's
// (`gallery/set-save.test.ts`); the evidence sits with the fixture.
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	type ToapisSetRow,
	toapisSetAck,
	toapisSetDelivery,
	toapisSetExpiry,
	toapisSetImages,
	toapisSetItem,
	toapisSetPaths,
	toapisSetPrompt,
	toapisSetRejected,
	toapisSetRows,
	toapisSetSource,
	toapisSetStatus,
	toapisSetTask,
	toapisSetThrottled,
	toapisSetUnavailable,
	toapisSetUncertain,
} from "../../providers/toapis/image-sets.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const epoch = Date.parse("2026-12-10T10:00:00Z");
const owner = "fixture-owner";
const submitUrl = "https://api.toapis.com/v1/images/generations";

/** The composer's starting options with Images set to `n`. */
const startOptions = (row: ToapisSetRow) =>
	createDerivedDraft(queueRowFor(row.key) as ImageQueueRow, toapisSetPrompt).options;
const request = (row: ToapisSetRow, n: unknown = 3, acceptUnknown = true) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: toapisSetPrompt,
		options: { ...startOptions(row), n },
		...(row.key.operation === "reference-image-edit" && {
			references: [{ kind: "url", url: toapisSetSource }],
		}),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown,
});
const setSave = (row: ToapisSetRow, count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: row.mimes ?? [row.mime],
	profile: "standard",
});
/** A status read on the simulated clock: the links expire 30 days after `epoch`. */
const statusOf = (result: unknown, options: Parameters<typeof toapisSetStatus>[1] = {}) =>
	toapisSetStatus(result, { expires_at: toapisSetExpiry(epoch), ...options });
/** The first `n` images as the row's result: H3 by request position, the rest in order. */
const delivered = (row: ToapisSetRow, n: number) => ({
	type: "image",
	data: Array.from({ length: n }, (_, index) =>
		toapisSetItem(index, row.indexed ? index : undefined),
	),
});

let time: number;
let directory: string;
let installation: RuntimeInstallation;
let active: Awaited<ReturnType<typeof start>> | undefined;
let submit: () => Response;
let status: () => Response;
let deliver: (position: number) => Response;
let requests: Array<{ url: string; method: string }>;
let sent: unknown[];
let transfers: number[];
let images: Record<ToapisSetRow["mime"], Awaited<ReturnType<typeof toapisSetImages>>>;
let row: ToapisSetRow;

beforeAll(async () => {
	images = {
		"image/jpeg": await toapisSetImages("image/jpeg"),
		"image/png": await toapisSetImages("image/png"),
	};
});
beforeEach(async () => {
	time = epoch;
	submit = toapisSetAck;
	status = () => statusOf(delivered(row, 3));
	deliver = (position) => {
		const image = images[row.mime][position];
		return toapisSetDelivery(image.bytes, image.mime);
	};
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("toapis", "fixture-toapis-set-key", time, false, 0);
	await installation.use((conn) =>
		recordSnapshot(conn, {
			origin: "https://api.toapis.com",
			scope: "image",
			revision: 1,
			generation: 1,
			checkedAt: time,
			result: { outcome: "succeeded", models: toapisSetRows.map(({ key }) => key.model) },
		}),
	);
	active = await start();
});
afterEach(async () => {
	await active?.close();
	active = undefined;
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
});

async function start() {
	const store = providerStore(installation);
	const fetch: CheckFetch = async (url, init) => {
		requests.push({ url, method: init.method ?? "GET" });
		if (init.method === "POST") {
			expect(url).toBe(submitUrl);
			sent.push(JSON.parse(String(init.body)));
			return submit();
		}
		expect(url).toBe(`${submitUrl}/${toapisSetTask}`);
		return status();
	};
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, result) => saves.deliver(id, result),
	});
	const transport: Transport = {
		resolve: async () => {
			throw new Error("The offline fixture uses a public IP literal.");
		},
		request: async (target, init) => {
			const position = toapisSetPaths.indexOf(target.pathname);
			expect(position).toBeGreaterThanOrEqual(0);
			expect(new Headers(init.headers).get("authorization")).toBeNull();
			expect(init.credentials).toBe("omit");
			transfers.push(position);
			return deliver(position);
		},
	};
	const saves = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => time,
		transport,
	});
	const gallery = createGallery(installation);
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => ({}),
		() => time,
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(time);
	await jobs.resume();
	saves.start();
	return {
		queue,
		gallery,
		jobs,
		saves,
		async close() {
			await jobs.close();
			await saves.close();
		},
	};
}

async function restart() {
	await active?.close();
	active = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	active = await start();
}
function studio() {
	if (!active) throw new Error("Expected the fixture studio to run.");
	return active;
}
async function review(n = 3) {
	const live = parseDerivedRequest(request(row, n));
	if (!live) throw new Error(`${row.label} should review ${n} images.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error(`Expected a reviewed ${row.label} request.`);
	return result;
}
async function claim(token: string, n = 3, acceptUnknown = true) {
	const live = parseDerivedRequest({ ...request(row, n, acceptUnknown), token }, "submit");
	if (!live) return { error: "invalid" };
	return studio().queue.submit(owner, live);
}
async function queue(n = 3) {
	const reviewed = await review(n);
	const result = await claim(reviewed.token, n);
	if (!("jobId" in result)) throw new Error(`Unexpected claim response ${JSON.stringify(result)}.`);
	return { id: result.jobId as string, token: reviewed.token };
}
const dbJob = (id: string) => imageJobStore(installation).get(id);
const setFiles = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-set-"));
const reads = () => requests.filter(({ method }) => method !== "POST");
async function refresh(id: string) {
	time += 20_000;
	await studio().jobs.refresh(id);
	await Bun.sleep(0);
	await studio().saves.idle();
}
async function settle() {
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
}
function sentOnce(n = 3) {
	expect(sent).toEqual([row.body(n)]);
	expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
}

describe.each(toapisSetRows.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test("Review builds the exact body at one image and at both ends of a set, and refuses any other count", () => {
		for (const n of [1, 2, each.max])
			expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
		// A draft without Images reviews one image, the default (owner decision, 2026-12-09).
		const { n: _n, ...none } = request(each, 1).draft.options;
		expect<unknown>(
			parseDerivedRequest({ ...request(each), draft: { ...request(each).draft, options: none } })
				?.request?.body,
		).toEqual(each.body(1));
		for (const n of [0, each.max + 1, 15, 2.5, "3", -1, null])
			expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
	});

	test("D2 acceptance: three images quote unknown, save by position and replay with one POST", async () => {
		const unused = await review();
		// G10c quotes no count: more than one image is unknown for the count reason, which is
		// `count-unestimated` where the page refunds undelivered images (Kling) and `count-unpriced` otherwise.
		expect(unused.quote).toEqual({
			status: "unknown",
			reason: each.refunded ? "count-unestimated" : "count-unpriced",
			maxAttempts: 1,
		});
		expect(unused.requiresConsent).toBe(true);
		expect(unused.wording.images).toEqual([
			each.indexed
				? "3 independent images, each at its request position. Gallery saves them as one set by position."
				: "3 independent images, in delivery order. Gallery saves them as one set by position.",
			each.key.model.startsWith("gpt-image-")
				? "Each image uses automatic sizing at the 4K tier."
				: "Each image uses an automatic ratio at the 4K tier.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			each.refunded
				? "ToAPIs may deliver fewer than 3 images, and refunds each image it does not deliver."
				: "ToAPIs may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
		]);
		// Without consent the claim is refused before any provider contact.
		expect(await claim(unused.token, 3, false)).toEqual({ error: "invalid" });
		// Another count is another request: the Review does not carry over.
		expect(await claim(unused.token, 2)).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);
		const { id, token } = await queue();
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: each.key,
			adapter: "toapis-image-v1",
			statusRoute: "GET /v1/images/generations/{task_id}",
			save: setSave(each, 3),
		});
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 3, saved: 3 },
			members: [1, 2, 3].map((position) => ({ position, state: "saved" })),
		});
		await restart();
		expect(await claim(token)).toEqual({ jobId: id });
		for (const [index, image] of images[each.mime].slice(0, 3).entries()) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, index + 1);
			try {
				expect<unknown>([opened?.bytes, opened?.mime]).toEqual([image.bytes, image.mime]);
			} finally {
				opened?.release();
			}
		}
		expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved" }]);
		sentOnce();
		expect(reads()).toHaveLength(1);
	});

	test("one image keeps the single-image contract", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject({ status: "unknown" });
		expect(reviewed.quote).not.toMatchObject({ reason: "count-unpriced" });
		expect(reviewed.quote).not.toMatchObject({ reason: "count-unestimated" });
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => statusOf({ type: "image", data: [{ url: toapisSetItem(0).url }] });
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("the most images it offers store a set contract of that size and save them all", async () => {
		status = () => statusOf(delivered(each, each.max));
		const { id } = await queue(each.max);
		expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(setSave(each, each.max));
		await refresh(id);
		expect(transfers).toEqual(Array.from({ length: each.max }, (_, index) => index));
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: each.max, delivered: each.max, saved: each.max },
		});
		sentOnce(each.max);
	});
});

// The D2 representative, H3 text-to-image, and Sunburst Official's edit.
const representatives = toapisSetRows.filter(({ label }) =>
	["minimax-h3-image", "gpt-image-2.6-sunburst-official edit"].includes(label),
);

describe.each(representatives.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test.each([
		["confirmed rejection", toapisSetRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", toapisSetUncertain, { state: "unknown", task_id: null }],
		["throttling", toapisSetThrottled, { throttle: 1, task_id: null }],
	] as const)(
		"D2 %s never sends a second POST on replay and restart",
		async (_outcome, reply, expected) => {
			submit = reply;
			const { id, token } = await queue();
			expect(await dbJob(id)).toMatchObject(expected);
			await restart();
			expect(await claim(token)).toEqual({ jobId: id });
			await refresh(id);
			expect(reads()).toEqual([]);
			sentOnce();
		},
	);

	test.each([
		["provider failure", () => statusOf(null, { status: "failed" }), { state: "failed" }],
		[
			"mismatched task ID",
			() => statusOf(delivered(each, 3), { id: "unrelated" }),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		[
			"status unavailable",
			toapisSetUnavailable,
			{ state: "waiting", pause_reason: "missing-task" },
		],
		[
			"more images than requested",
			() => statusOf(delivered(each, 4)),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image result",
			() => statusOf({ ...delivered(each, 3), type: "video" }),
			{ state: "completed", save_hold: "unsupported" },
		],
	] as const)(
		"%s preserves the one-POST boundary and publishes nothing",
		async (_outcome, reply, expected) => {
			status = reply;
			const { id } = await queue();
			await refresh(id);
			expect(await dbJob(id)).toMatchObject(expected);
			expect(transfers).toEqual([]);
			expect(await setFiles()).toEqual([]);
			sentOnce();
		},
	);

	test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
		status = () => statusOf(delivered(each, 2));
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 2, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "undelivered", reason: "undelivered" },
			],
		});
		expect(transfers).toEqual([0, 1]);
		expect(await setFiles()).toHaveLength(2);
		sentOnce();
	});

	test("a refused member and one whose link fails the URL policy stay apart beside a saved one", async () => {
		// Over Gallery's 20-megapixel standard profile: a deterministic D5 refusal.
		const large = await sharp({
			create: { width: 5000, height: 4100, channels: 3, background: "#123" },
		})
			[each.mime === "image/png" ? "png" : "jpeg"]()
			.toBuffer();
		deliver = (position) =>
			position === 1
				? toapisSetDelivery(large, each.mime)
				: toapisSetDelivery(images[each.mime][position].bytes, each.mime);
		const result = delivered(each, 3);
		result.data[2] = { ...result.data[2], url: "http://93.184.216.34/insecure" };
		status = () => statusOf(result);
		const { id } = await queue();
		await refresh(id);
		expect(transfers).toEqual([0, 1]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 1 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "refused", reason: "profile" },
				{ position: 3, state: "unavailable", reason: "link" },
			],
		});
		sentOnce();
	});

	test("a failed download at the last position retries only it, publishes the rest, and Retry missing positions fetches just that position", async () => {
		// Reversed in `result.data[]`: H3 still places each image by `image_index`, so a retry read
		// through the single-image parser or in delivery order would fetch the wrong position.
		const result = delivered(each, 3);
		if (each.indexed) result.data.reverse();
		status = () => statusOf(result);
		let failing = true;
		deliver = (position) =>
			position === 2 && failing
				? new Response(null, { status: 503 })
				: toapisSetDelivery(images[each.mime][position].bytes, each.mime);
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		await settle();
		expect(transfers.toSorted()).toEqual([0, 1, 2, 2, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "unavailable", reason: "transfer" },
			],
		});
		expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: true }]);
		expect(reads()).toHaveLength(1);

		// Retry missing positions reads the recorded task once and fetches only position 3.
		failing = false;
		transfers = [];
		time += 20_000;
		expect(await studio().saves.retryMissing(id)).toBe(true);
		await studio().saves.idle();
		expect(transfers).toEqual([2]);
		expect(reads()).toHaveLength(2);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 3 },
			members: [1, 2, 3].map((position) => ({ position, state: "saved" })),
		});
		for (const position of [1, 2, 3]) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
			try {
				expect(opened?.bytes).toEqual(images[each.mime][position - 1].bytes);
			} finally {
				opened?.release();
			}
		}
		expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: false }]);
		sentOnce();
	});

	test("D2 failed download: every member failing ends in Download failed with no tile and no POST", async () => {
		deliver = () => new Response(null, { status: 404 });
		const { id } = await queue();
		await refresh(id);
		await settle();
		expect(transfers).toEqual([0, 1, 2, 0, 1, 2, 0, 1, 2]);
		expect(await studio().gallery.get(id)).toBeNull();
		expect(await studio().jobs.list()).toMatchObject([
			{
				id,
				library: "failed",
				// Unavailable positions may still download: Retry download stays offered.
				retryable: true,
				set: {
					requested: 3,
					saved: 0,
					members: [1, 2, 3].map((position) => ({
						position,
						state: "unavailable",
						reason: "transfer",
					})),
				},
			},
		]);
		expect(await setFiles()).toEqual([]);
		expect(reads()).toHaveLength(1);
		sentOnce();
	});

	test("D2 expiry: expires_at passing during the backoff publishes the verified member and sends nothing more", async () => {
		// After the first try (at 20 s) and before the next one is due (at 50 s).
		const expiresAt = Math.floor((epoch + 40_000) / 1000);
		status = () => statusOf(delivered(each, 3), { expires_at: expiresAt });
		deliver = (position) =>
			position === 0
				? toapisSetDelivery(images[each.mime][0].bytes, each.mime)
				: new Response(null, { status: 503 });
		const { id } = await queue();
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toBeNull();
		const before = requests.length;
		await settle();
		expect(requests).toHaveLength(before);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 1 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "unavailable" },
				{ position: 3, state: "unavailable" },
			],
		});
		sentOnce();
	});
});

describe("H3 Image places images by image_index and records failed_images", () => {
	beforeEach(() => {
		row = toapisSetRows[0];
	});

	test("a failure between two successes saves both by request position and keeps the failure apart", async () => {
		// Out of order in `result.data[]`: `image_index` decides the position.
		status = () =>
			statusOf({
				type: "image",
				data: [toapisSetItem(2, 2), toapisSetItem(0, 0)],
				failed_images: [{ image_index: 1, error: "private provider diagnostic" }],
			});
		const { id } = await queue();
		await refresh(id);
		expect(transfers.toSorted()).toEqual([0, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 2, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "failed", reason: "provider" },
				{ position: 3, state: "saved" },
			],
		});
		for (const position of [1, 3]) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
			try {
				expect(opened?.bytes).toEqual(images["image/jpeg"][position - 1].bytes);
			} finally {
				opened?.release();
			}
		}
		const stored = JSON.stringify(await dbJob(id));
		expect(stored).not.toContain("private provider diagnostic");
		expect(stored).not.toContain("sig=");
		sentOnce();
	});

	test("an index absent from both arrays is undelivered at its own position", async () => {
		status = () => statusOf({ type: "image", data: [toapisSetItem(0, 0), toapisSetItem(2, 2)] });
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 2, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "undelivered" },
				{ position: 3, state: "saved" },
			],
		});
		sentOnce();
	});

	test("an empty result with every image failed records each failed position, shows Download failed after a restart and creates no tile", async () => {
		status = () =>
			statusOf({
				type: "image",
				data: [],
				failed_images: [0, 1, 2].map((image_index) => ({ image_index, error: "private" })),
			});
		const { id } = await queue();
		await refresh(id);
		await restart();
		expect(await studio().gallery.get(id)).toBeNull();
		// Every position is final, so Jobs offers no Retry download and the server refuses one
		// without touching the recorded positions.
		const recorded = (await dbJob(id))?.save_outcome;
		expect(recorded).toBeTruthy();
		time += 20_000;
		expect(await studio().saves.retry(id)).toBe(false);
		expect((await dbJob(id))?.save_outcome).toBe(recorded);
		expect(await studio().jobs.list()).toMatchObject([
			{
				id,
				state: "completed",
				library: "failed",
				retryable: false,
				set: {
					requested: 3,
					delivered: 0,
					saved: 0,
					members: [1, 2, 3].map((position) => ({
						position,
						state: "failed",
						reason: "provider",
					})),
				},
			},
		]);
		expect(transfers).toEqual([]);
		expect(await setFiles()).toEqual([]);
		sentOnce();
	});

	test("a completed set with neither an image nor a failure is held, with no Retry download", async () => {
		status = () => statusOf({ type: "image", data: [] });
		const { id } = await queue();
		await refresh(id);
		expect(await dbJob(id)).toMatchObject({ state: "completed", save_hold: "unsupported" });
		expect(await studio().jobs.list()).toMatchObject([
			{ id, library: "unsupported", unsupportedImageResult: true, retryable: false },
		]);
		time += 20_000;
		expect(await studio().saves.retry(id)).toBe(false);
		expect(transfers).toEqual([]);
		sentOnce();
	});

	test("a duplicated image_index holds the whole result, and Jobs says why", async () => {
		// The adapter test covers every other structural refusal of an indexed set.
		status = () => statusOf({ type: "image", data: [toapisSetItem(0, 1), toapisSetItem(1, 1)] });
		const { id } = await queue();
		await refresh(id);
		expect(await dbJob(id)).toMatchObject({ state: "completed", save_hold: "unsupported" });
		expect(await studio().jobs.list()).toMatchObject([
			{
				id,
				state: "completed",
				message:
					"The provider's result does not match the requested set: more images than requested, a file that is not an image, unexpected image positions or no images at all. Gallery saved nothing from it. Check provider history.",
			},
		]);
		expect(transfers).toEqual([]);
		expect(await setFiles()).toEqual([]);
		sentOnce();
	});
});
