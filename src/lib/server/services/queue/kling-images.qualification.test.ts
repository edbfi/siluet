// D2 fixtures for Kling Image 4.0's independent images (multi-output image sets spec, S3): text
// and edit offer Images 1–9 and save on the 8K profile; n = 10 belongs to the series. Each row:
// exact bodies at one image and at both ends of a set, its quote with references once, Review's
// set lines, a set saved in delivery order and replayed across restart with one POST, and one
// image on the single-image contract. Text and the elements edit add the submission outcomes, structural holds,
// a short delivery, the 8K profile's refusal by type, an unusable link and a transient last
// member. The general set mechanics are S1a's (`gallery/set-save.test.ts`).

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { largeGalleryStatement } from "../../../shared/image-studio/derived-review";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	klingImagesAck,
	klingImagesFiles,
	klingImagesPaths,
	klingImagesPngs,
	klingImagesPrompt,
	klingImagesRejected,
	klingImagesRows,
	klingImagesSource,
	klingImagesStatus,
	klingImagesTask,
	klingImagesThrottled,
	klingImagesUnavailable,
	klingImagesUncertain,
} from "../../providers/poyo/kling-images.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

type Row = (typeof klingImagesRows)[number];
const owner = "fixture-owner";

const request = (row: Row, n: unknown = 3) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: klingImagesPrompt,
		options: { resolution: "8K", size: "1:1", n },
		...(row.key.operation === "reference-image-edit" && {
			references: (row.links ?? [klingImagesSource]).map((url) => ({
				kind: "url",
				url,
			})),
			...(row.elementViews && { elementViews: row.elementViews }),
		}),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const setSave = (count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: ["image/png", "image/jpeg", "image/webp"],
	profile: "8k",
});
const png = (bytes: Buffer) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": "image/png", "content-length": String(bytes.length) },
	});
/** The request's total: N × each image, plus each reference once. */
const total = (row: Row, n: number) =>
	String(n * Number(row.each) + (row.references?.count ?? 0) * Number(row.references?.each ?? 0));

let time: number;
let feeds: PricingFeeds;
let directory: string;
let installation: RuntimeInstallation;
let active: Awaited<ReturnType<typeof start>> | undefined;
let submit: () => Response;
let status: () => Response;
let deliver: (position: number) => Response;
let requests: Array<{ url: string; method: string }>;
let sent: unknown[];
let transfers: number[];
let pngs: Buffer[];
let row: Row;

beforeAll(async () => {
	pngs = await klingImagesPngs();
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = klingImagesAck;
	status = klingImagesStatus;
	deliver = (position) => png(pngs[position]);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-kling-images-key", time, false, 0);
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
		if (url.endsWith("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 500 } });
		if (init.method === "POST") {
			expect(url).toBe("https://api.poyo.ai/api/generate/submit");
			sent.push(JSON.parse(String(init.body)));
			return submit();
		}
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${klingImagesTask}`);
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
			const position = klingImagesPaths.indexOf(
				target.pathname as (typeof klingImagesPaths)[number],
			);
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
		async () => feeds,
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
	if (!live) throw new Error(`Kling ${row.label} should review ${n} images.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error(`Expected a reviewed Kling ${row.label} request.`);
	return result;
}
async function claim(token: string, n = 3) {
	// Kling 4.0 is closed-absent: the claim carries the D4 acknowledgement.
	const live = parseDerivedRequest({ ...request(row, n), token, acknowledgeD4: true }, "submit");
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
const reads = () => requests.filter(({ url }) => url.includes("/status/"));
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

test.each([1, 3])(
	"Kling Auto binds the edit reference at Review and claim for n = %i",
	async (n) => {
		const edit = klingImagesRows.find(({ label }) => label === "edit");
		if (!edit) throw new Error("Missing the Kling edit row.");
		const input = request(edit, n);
		input.draft.options.size = "auto";
		const live = parseDerivedRequest(input);
		if (!live) throw new Error("Expected an Auto edit.");
		const reviewed = await studio().queue.review(owner, live);
		if (!("token" in reviewed)) throw new Error("Expected a signed Review.");
		const line = n === 1 ? reviewed.wording.gallery : reviewed.wording.images?.[1];
		expect(line).toStartWith(
			"At 8K, Poyo.ai chooses the ratio automatically from the prompt and reference images.",
		);
		const click = parseDerivedRequest(
			{ ...input, token: reviewed.token, acknowledgeD4: true },
			"submit",
		);
		if (!click) throw new Error("Expected a claim.");
		expect(await studio().queue.submit(owner, click)).toHaveProperty("jobId");
		expect(sent).toMatchObject([{ input: { size: "auto", n, image_urls: [klingImagesSource] } }]);
	},
);

describe.each(klingImagesRows.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test("Review builds the exact body at one image and at both ends of a set, and leaves 10 to the series", () => {
		for (const n of [1, 2, 9])
			expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
		for (const n of [0, 10, 15, 2.5, "3", -1, null])
			expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
	});

	test("D2 acceptance: three 8K images quote N × each with references once, save in delivery order on the 8K profile and replay with one POST", async () => {
		const unused = await review();
		// Per image, and the page documents no refund: a known total, never "At most".
		expect(unused.quote).toMatchObject({
			status: "known",
			perRequest: total(each, 3),
			images: {
				count: 3,
				each: each.each,
				...(each.references && { references: each.references }),
			},
		});
		expect(unused.wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			"Poyo.ai’s 8K example at 1:1 is 8192 × 8192.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 771 MiB for the set: 3 × 257 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
		]);
		expect(unused.wording.gallery).toBe(largeGalleryStatement);
		expect(unused.wording.priceNotes).toContain("The estimate assumes all 3 images are delivered.");
		// Another count is another request: the Review does not carry over.
		expect(await claim(unused.token, 2)).toEqual({ error: "invalid" });
		const { id, token } = await queue();
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: each.key,
			save: setSave(3),
		});
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 3, saved: 3 },
			members: [1, 2, 3].map((position) => ({ position, state: "saved" })),
		});
		await restart();
		if (each.elementViews && each.links) {
			const ordinary = each.links.length - each.elementViews.reduce((sum, n) => sum + n, 0);
			const job = await dbJob(id);
			expect(job?.file_references).toBeNull();
			expect(job?.contract).not.toContain("https");
			expect(JSON.parse(job?.contract ?? "null")).toMatchObject({
				references: each.links.length,
				sources: { references: ordinary, elementViews: each.elementViews },
			});
			expect((await studio().jobs.list())[0].references).toEqual([
				...Array.from({ length: ordinary }, (_, i) => `@Image${i + 1}`),
				...each.elementViews.flatMap((count, i) =>
					["frontal view", "angle 1", "angle 2", "angle 3"]
						.slice(0, count)
						.map((label) => `@Element${i + 1} ${label}`),
				),
			]);
		}
		expect(await claim(token)).toEqual({ jobId: id });
		for (const [index, bytes] of pngs.slice(0, 3).entries()) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, index + 1);
			try {
				expect<unknown>([opened?.bytes, opened?.mime]).toEqual([bytes, "image/png"]);
			} finally {
				opened?.release();
			}
		}
		expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved" }]);
		sentOnce();
		expect(reads()).toHaveLength(1);
	});

	test("one image keeps the single-image contract and its one-image quote", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: total(each, 1) });
		expect(reviewed.quote).not.toHaveProperty("images");
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => klingImagesStatus("finished", [klingImagesFiles[0]], klingImagesTask, 32);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("nine images, the most it offers, store a set contract of nine on the 8K profile", async () => {
		const reviewed = await review(9);
		expect(reviewed.quote).toMatchObject({ perRequest: total(each, 9) });
		expect(reviewed.wording.images?.[2]).toContain("2313 MiB for the set: 9 × 257 MiB");
		const result = await claim(reviewed.token, 9);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		expect(JSON.parse((await dbJob(result.jobId as string))?.contract ?? "null").save).toEqual(
			setSave(9),
		);
		sentOnce(9);
	});
});

const d2Rows = klingImagesRows.filter((row) => row.label !== "edit");
describe.each(d2Rows)("D2 $label", (fixture) => {
	beforeEach(() => {
		row = fixture;
	});

	test.each([
		["confirmed rejection", klingImagesRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", klingImagesUncertain, { state: "unknown", task_id: null }],
		["throttling", klingImagesThrottled, { throttle: 1, task_id: null }],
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
		["provider failure", () => klingImagesStatus("failed"), { state: "failed" }],
		[
			"mismatched task ID",
			() => klingImagesStatus("finished", klingImagesFiles.slice(0, 3), "unrelated"),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		[
			"status unavailable",
			klingImagesUnavailable,
			{ state: "waiting", pause_reason: "missing-task" },
		],
		[
			"more images than requested",
			() => klingImagesStatus("finished", klingImagesFiles),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image entry",
			() =>
				klingImagesStatus("finished", [
					klingImagesFiles[0],
					{ ...klingImagesFiles[1], file_type: "video" },
					klingImagesFiles[2],
				]),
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

	test("an expired download retries only the missing image and never resubmits", async () => {
		deliver = (position) =>
			position === 1 ? new Response(null, { status: 410 }) : png(pngs[position]);
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		deliver = (position) => png(pngs[position]);
		await settle();
		expect(transfers).toEqual([0, 1, 2, 1]);
		expect(await studio().gallery.get(id)).toMatchObject({ set: { saved: 3 } });
		sentOnce();
	});
	test("a failed download at the last position retries only it, then publishes the rest after the last try", async () => {
		deliver = (position) =>
			position === 2 ? new Response(null, { status: 503 }) : png(pngs[position]);
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		await settle();
		expect(transfers).toEqual([0, 1, 2, 2, 2]);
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
		sentOnce();
	});
});
describe("independent image sets", () => {
	beforeEach(() => {
		row = klingImagesRows[0];
	});
	test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
		status = () => klingImagesStatus("finished", klingImagesFiles.slice(0, 2));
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

	test("the 8K profile saves a PNG over 20 megapixels, refuses a JPEG of that size, and keeps an unusable link apart", async () => {
		// 5000 × 4100 is 20.5 MP: within the 8K profile's PNG limit, over its JPEG and WebP limit.
		const large = sharp({ create: { width: 5000, height: 4100, channels: 3, background: "#123" } });
		const largePng = await large.clone().png({ compressionLevel: 9 }).toBuffer();
		const largeJpeg = await large.clone().jpeg().toBuffer();
		deliver = (position) =>
			position === 0
				? png(largePng)
				: new Response(new Uint8Array(largeJpeg), {
						headers: {
							"content-type": "image/jpeg",
							"content-length": String(largeJpeg.length),
						},
					});
		status = () =>
			klingImagesStatus("finished", [
				klingImagesFiles[0],
				klingImagesFiles[1],
				{ ...klingImagesFiles[2], file_url: "http://93.184.216.34/insecure" },
			]);
		const { id } = await queue();
		await refresh(id);
		expect(transfers).toEqual([0, 1]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 1 },
			members: [
				{ position: 1, state: "saved", width: 5000, height: 4100 },
				{ position: 2, state: "refused", reason: "profile" },
				{ position: 3, state: "unavailable", reason: "link" },
			],
		});
		sentOnce();
	});
});

test("elements bind the grouping, D4 and unknown price independently before a single claim", async () => {
	row = klingImagesRows[2];
	const start = time;
	time += 31 * 86400000;
	expect((await review(1)).quote.status).toBe("unknown");
	time = start;
	feeds = { poyo: feeds.poyo };
	expect((await review(1)).quote.status).toBe("unknown");
	feeds = {};
	const reviewed = await review(1);
	expect(reviewed.wording.samePath).toContain("elements");
	expect(reviewed.quote.status).toBe("unknown");
	const input = request(row, 1);
	async function send(elementViews: number[], acceptUnknown: boolean, d4: boolean) {
		const click = parseDerivedRequest(
			{
				...input,
				draft: { ...input.draft, elementViews },
				token: reviewed.token,
				acceptUnknown,
				...(d4 && { acknowledgeD4: true }),
			},
			"submit",
		);
		if (!click) throw new Error("Expected click");
		return studio().queue.submit(owner, click);
	}
	for (const rejected of [
		await send([3, 2], true, true),
		await send([2, 3], false, true),
		await send([2, 3], true, false),
	])
		expect(rejected).not.toHaveProperty("jobId");
	expect(sent).toHaveLength(0);
	expect(await send([2, 3], true, true)).toHaveProperty("jobId");
	sentOnce(1);
});
