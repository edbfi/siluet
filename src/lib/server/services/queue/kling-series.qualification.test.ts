// D2 fixtures for Kling Image 4.0's completed image series (multi-output image sets spec, S9): N 2–10
// at every size and tier on the 8K profile, from a prompt or 1–10 references, starting at 8K 1:1
// and two panels. The published series rate prices 2K without references only, so the 8K start
// and every reference-driven series quote unknown and need consent. The shipped 2K pair is
// `kling-set.test.ts`; local references are `file-edit/kling-series-local.test.ts`.

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { seriesTypeStatement } from "../../../shared/image-studio/derived-review";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../../shared/media-catalog/queue-row";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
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
	klingSeriesThrottled,
	klingSeriesUnavailable,
	klingSeriesUncertain,
} from "../../providers/poyo/kling-series.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const owner = "fixture-owner";
const row = queueRowFor(klingSetKey) as ImageQueueRow;

type Draft = {
	readonly n?: number;
	readonly elementViews?: readonly number[];
	readonly options?: Readonly<Record<string, unknown>>;
	readonly references?: readonly string[];
};
const request = ({
	n = 4,
	options = klingSeriesStart,
	references = [],
	elementViews,
}: Draft = {}) => ({
	draft: {
		model: klingSetKey.model,
		operation: klingSetKey.operation,
		prompt: klingSeriesPrompt,
		...(elementViews && { elementViews }),
		options: { ...options, n },
		references: references.map((url) => ({ kind: "url", url })),
	},
	operationKey: klingSetKey,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const seriesSave = (count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: ["image/png"],
	profile: "8k",
});
const png = (bytes: Buffer) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": "image/png", "content-length": String(bytes.length) },
	});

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

beforeAll(async () => {
	pngs = await klingSeriesPngs();
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = klingSeriesAck;
	status = () => klingSeriesStatus();
	deliver = (position) => png(pngs[position]);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-kling-series-key", time, false, 0);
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
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${klingSeriesTask}`);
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
			const position = klingSeriesPaths.indexOf(target.pathname);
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
async function review(draft: Draft = {}) {
	const live = parseDerivedRequest(request(draft));
	if (!live) throw new Error(`The series should review ${JSON.stringify(draft)}.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error("Expected a reviewed series.");
	return result;
}
async function claim(token: string, draft: Draft = {}, acceptUnknown = true) {
	// Kling 4.0 is closed-absent: the claim carries the D4 acknowledgement.
	const live = parseDerivedRequest(
		{ ...request(draft), token, acknowledgeD4: true, acceptUnknown },
		"submit",
	);
	if (!live) return { error: "invalid" };
	return studio().queue.submit(owner, live);
}
async function queue(draft: Draft = {}) {
	const reviewed = await review(draft);
	const result = await claim(reviewed.token, draft);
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
function sentOnce(body: unknown = klingSeriesBody(4)) {
	expect(sent).toEqual([body]);
	expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
}

test("a new series starts at 8K 1:1 and two panels, with every size, every tier and 0–10 references", () => {
	expect(createDerivedDraft(row, klingSeriesPrompt)).toEqual({
		model: klingSetKey.model,
		operation: klingSetKey.operation,
		prompt: klingSeriesPrompt,
		options: { ...klingSeriesStart, n: 2 },
		references: [],
	});
	const field = (wire: string) => row.fields.find((item) => item.wire === wire);
	expect(field("resolution")).toMatchObject({ values: ["2K", "4K", "8K"], preselect: "8K" });
	expect(field("size")?.values).toEqual([
		"auto",
		"16:9",
		"9:16",
		"1:1",
		"4:3",
		"3:4",
		"3:2",
		"2:3",
		"21:9",
	]);
	expect(field("n")).toEqual({ wire: "n", kind: "integer", min: 2, max: 10, preselect: 2 });
	expect(row.fixed).toEqual({ enable_sequential: true });
	// `kling-4-0-image.md:49`: "up to 30 MB, at least 300 pixels wide and high, with an aspect ratio
	// (width / height) between 0.4 and 2.5".
	expect(row.references).toMatchObject({
		wire: "image_urls",
		min: 0,
		max: 10,
		file: { maxBytes: 30_000_000, minSide: 300, maxAspect: 2.5 },
	});
	// Element groups are media, never free-form options.
	expect(row.references?.elements).toBeTrue();
	expect(row.fields.map(({ wire }) => wire)).not.toContain("kling_elements");
});

test("Review builds the exact body at both ends of N, with none, one or ten references, and refuses the rest", () => {
	const body = (draft: Draft) => parseDerivedRequest(request(draft))?.request?.body;
	for (const n of [2, 10]) expect<unknown>(body({ n })).toEqual(klingSeriesBody(n));
	for (const references of [klingSeriesReferences.slice(0, 1), klingSeriesReferences])
		expect<unknown>(body({ n: 10, references })).toEqual(
			klingSeriesBody(10, klingSeriesStart, references),
		);
	for (const options of [
		{ resolution: "2K", size: "auto" },
		{ resolution: "4K", size: "16:9" },
		{ resolution: "8K", size: "21:9" },
	])
		expect<unknown>(body({ options })).toEqual(klingSeriesBody(4, options));
	for (const n of [1, 11, 0, 2.5, "3", null])
		expect([n, parseDerivedRequest(request({ n: n as number }))]).toEqual([n, null]);
	expect(
		parseDerivedRequest(
			request({ references: [...klingSeriesReferences, "https://93.184.216.34/eleven.png"] }),
		),
	).toBeNull();
	// No raw wire groups, guides or unknown option.
	for (const extra of [{ kling_elements: [] }, { guides: [] }])
		expect(
			parseDerivedRequest({ ...request(), draft: { ...request().draft, ...extra } }),
		).toBeNull();
	expect(
		parseDerivedRequest({
			...request(),
			draft: {
				...request().draft,
				options: { ...klingSeriesStart, n: 4, enable_sequential: false },
			},
		}),
	).toBeNull();
});

test("D2 acceptance: an 8K series quotes unknown, queues only with consent, saves N PNGs in order on the 8K profile and replays with one POST", async () => {
	const unused = await review();
	expect(unused.quote).toMatchObject({ status: "unknown", reason: "unsupported-input" });
	expect(unused.requiresConsent).toBe(true);
	expect(unused.wording.images).toEqual([
		"A series of 4 panels, in order. Gallery saves them as one set by position.",
		"Poyo.ai’s 8K example at 1:1 is 8192 × 8192.",
		"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 1028 MiB for the set: 4 × 257 MiB. Save may retry a failed download.",
		"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
	]);
	// One expected-type statement: PNG only, with the 8K profile's PNG limit, never JPEG or WebP.
	expect(unused.wording.gallery).toBe(seriesTypeStatement);
	expect(unused.wording.priceNotes).toEqual([
		"Poyo.ai publishes the series rate for 2K without references, so any other request has an unknown price.",
	]);
	expect(await claim(unused.token, {}, false)).toEqual({ error: "invalid" });
	// Another count is another request: the Review does not carry over.
	expect(await claim(unused.token, { n: 5 })).toEqual({ error: "invalid" });
	const { id, token } = await queue();
	expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
		operationKey: klingSetKey,
		save: seriesSave(4),
	});
	await refresh(id);
	expect(transfers).toEqual([0, 1, 2, 3]);
	expect(await studio().gallery.get(id)).toMatchObject({
		available: true,
		set: { requested: 4, delivered: 4, saved: 4 },
		members: [1, 2, 3, 4].map((position) => ({ position, state: "saved" })),
	});
	await restart();
	expect(await claim(token)).toEqual({ jobId: id });
	for (const [index, bytes] of pngs.slice(0, 4).entries()) {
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

test("ten panels, the most a series takes, save in order", async () => {
	status = () => klingSeriesStatus(klingSeriesFiles, "finished", klingSeriesTask, 320);
	const reviewed = await review({ n: 10 });
	expect(reviewed.wording.images?.[2]).toContain("2570 MiB for the set: 10 × 257 MiB");
	const result = await claim(reviewed.token, { n: 10 });
	if (!("jobId" in result)) throw new Error("Expected a job.");
	const id = result.jobId as string;
	expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(seriesSave(10));
	await refresh(id);
	expect(transfers).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 10, delivered: 10, saved: 10 },
	});
	sentOnce(klingSeriesBody(10));
});

test("the 2K series rate prices any size and count without references, and Review names it", async () => {
	const options = { resolution: "2K", size: "3:2" };
	const reviewed = await review({ n: 4, options });
	expect(reviewed.wording.samePath).toStartWith(
		"kling-4.0-image is verified on Poyo.ai for more than one output.",
	);
	expect(reviewed.quote).toMatchObject({
		status: "known",
		perRequest: "52",
		images: { count: 4, each: "13" },
	});
	expect(reviewed.requiresConsent).toBe(false);
	expect(reviewed.wording.images?.[1]).toBe("Each image uses 3:2 at the 2K tier.");
	for (const unknown of [
		{ options: { resolution: "4K", size: "16:9" } },
		{ options, references: klingSeriesReferences.slice(0, 1) },
	])
		expect((await review(unknown)).quote).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
});

describe("a reference-driven series", () => {
	test("sends 1–10 references in order, quotes unknown with consent, and saves the series", async () => {
		const references = klingSeriesReferences.slice(0, 3);
		const options = { ...klingSeriesStart, size: "auto" };
		const reviewed = await review({ options, references });
		expect(reviewed.wording.samePath).not.toContain("elements");
		expect(reviewed.wording.images?.[1]).toBe(
			"At 8K, Poyo.ai chooses the ratio automatically from the prompt and reference images.",
		);
		expect(reviewed.quote).toMatchObject({ status: "unknown" });
		expect(reviewed.requiresConsent).toBe(true);
		expect(reviewed.wording.edit).toMatchObject({
			order: "Poyo.ai uses the references in this order.",
			limit: expect.stringContaining("This model takes up to 10 references, or none."),
			// `kling-4-0-image.md:49`. Siluet never opens a link, so Review states the limits.
			fileLimits: [
				"Poyo.ai reference limits are up to 30 MB per image, at least 300 pixels per side, and a long-to-short side ratio up to 2.5:1.",
				"Siluet checks prepared local files. Check linked images against these limits before queuing.",
			],
		});
		const result = await claim(reviewed.token, { options, references });
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 4, delivered: 4, saved: 4 },
		});
		sentOnce(klingSeriesBody(4, options, references));
	});
});

test("the 8K profile saves a PNG panel over 20 megapixels and refuses a JPEG panel outside the series' type", async () => {
	// 5000 × 4100 is 20.5 MP: within the 8K profile's PNG limit.
	const large = sharp({ create: { width: 5000, height: 4100, channels: 3, background: "#234" } });
	const largePng = await large.clone().png({ compressionLevel: 9 }).toBuffer();
	const jpeg = await sharp(pngs[1]).jpeg().toBuffer();
	deliver = (position) =>
		position === 0
			? png(largePng)
			: position === 1
				? new Response(new Uint8Array(jpeg), {
						headers: { "content-type": "image/jpeg", "content-length": String(jpeg.length) },
					})
				: png(pngs[position]);
	const { id } = await queue();
	await refresh(id);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 4, delivered: 4, saved: 3 },
		members: [
			{ position: 1, state: "saved", width: 5000, height: 4100 },
			{ position: 2, state: "refused", reason: "mime" },
			{ position: 3, state: "saved" },
			{ position: 4, state: "saved" },
		],
	});
	sentOnce();
});

// Both examples in kling-4-0-image.md:85–129 are separate. The combination is inferred.
// Exercise the same provider outcomes through all 31 positions with a fresh 2K feed.
const links = Array.from({ length: 31 }, (_, i) => `https://example.org/ref-${i}.png`);
const elements = {
	options: { resolution: "2K", size: "1:1" },
	references: links,
	elementViews: [4, 4, 4, 4, 4, 4, 4],
};
const elementBody = (n: number) => ({
	model: klingSetKey.model,
	input: {
		prompt: klingSeriesPrompt,
		...elements.options,
		n,
		enable_sequential: true,
		image_urls: links.slice(0, 3),
		kling_elements: Array.from({ length: 7 }, (_, i) => ({
			element_input_urls: links.slice(3 + i * 4, 7 + i * 4),
		})),
	},
});
test("a direct or stale series claim sends nothing before renewed consent", async () => {
	expect(await claim("", elements)).toEqual({ error: "invalid" });
	const reviewed = await review(elements);
	feeds = {};
	expect(await claim(reviewed.token, elements)).toMatchObject({ error: "stale" });
	expect(requests).toEqual([]);
});
test.each([2, 10])(
	"D2 series with elements, %i panels: separate consents, one claim, automatic Save and offline replay",
	async (n) => {
		const draft = { ...elements, n };
		const reviewed = await review(draft);
		expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "unsupported-input" });
		expect(reviewed.requiresConsent).toBeTrue();
		expect(reviewed.wording.samePath).toMatch(/edits with elements.*inferred.*schema dated/);
		expect(reviewed.wording.priceNotes).toEqual([
			"Poyo.ai publishes the series rate for 2K without references, so any other request has an unknown price.",
		]);
		if (n === 2) {
			const submitWithoutD4 = parseDerivedRequest(
				{ ...request(draft), token: reviewed.token, acceptUnknown: true },
				"submit",
			);
			if (!submitWithoutD4) throw new Error("Missing submit");
			expect(await studio().queue.submit(owner, submitWithoutD4)).not.toHaveProperty("jobId");
			expect(await claim(reviewed.token, draft, false)).not.toHaveProperty("jobId");
			expect(await claim(reviewed.token, { ...draft, n: 3 })).not.toHaveProperty("jobId");
			expect(
				await claim(reviewed.token, { ...draft, references: links.toReversed() }),
			).not.toHaveProperty("jobId");
			expect(requests).toEqual([]);
		}
		status = () => klingSeriesStatus(klingSeriesFiles.slice(0, n));
		const result = await claim(reviewed.token, draft);
		if (!("jobId" in result)) throw new Error("Missing element claim");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: klingSetKey,
			references: 31,
			sources: { references: 3, elementViews: elements.elementViews },
			save: seriesSave(n),
		});
		await refresh(id);
		expect(transfers).toEqual(Array.from({ length: n }, (_, i) => i));
		await restart();
		expect(await claim(reviewed.token, draft)).toEqual({ jobId: id });
		for (const [i, bytes] of pngs.slice(0, n).entries()) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, i + 1);
			try {
				expect(opened?.bytes).toEqual(bytes);
			} finally {
				opened?.release();
			}
		}
		sentOnce(elementBody(n));
		expect(reads()).toHaveLength(1);
	},
);

describe.each([
	["plain", {}, klingSeriesBody(4)],
	["with elements", elements, elementBody(4)],
] as const)("series %s", (_label, draft, expectedBody) => {
	test.each([
		["confirmed rejection", klingSeriesRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", klingSeriesUncertain, { state: "unknown", task_id: null }],
		["throttling", klingSeriesThrottled, { throttle: 1, task_id: null }],
	] as const)(
		"D2 %s never sends a second POST on replay and restart",
		async (_label, reply, expected) => {
			submit = reply;
			const { id, token } = await queue(draft);
			expect(await dbJob(id)).toMatchObject(expected);
			await restart();
			expect(await claim(token, draft)).toEqual({ jobId: id });
			await refresh(id);
			expect(reads()).toEqual([]);
			sentOnce(expectedBody);
		},
	);

	test.each([
		["provider failure", () => klingSeriesStatus(undefined, "failed"), { state: "failed" }],
		[
			"mismatched task ID",
			() => klingSeriesStatus(undefined, "finished", "unrelated"),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		[
			"status unavailable",
			klingSeriesUnavailable,
			{ state: "waiting", pause_reason: "missing-task" },
		],
		[
			"more panels than requested",
			() => klingSeriesStatus(klingSeriesFiles.slice(0, 5)),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image entry",
			() =>
				klingSeriesStatus([
					klingSeriesFiles[0],
					{ ...klingSeriesFiles[1], file_type: "video" },
					klingSeriesFiles[2],
					klingSeriesFiles[3],
				]),
			{ state: "completed", save_hold: "unsupported" },
		],
	] as const)(
		"%s preserves the one-POST boundary and publishes nothing",
		async (_label, reply, expected) => {
			status = reply;
			const { id } = await queue(draft);
			await refresh(id);
			expect(await dbJob(id)).toMatchObject(expected);
			expect(transfers).toEqual([]);
			expect(await setFiles()).toEqual([]);
			sentOnce(expectedBody);
		},
	);

	test("a short delivery, 3 of 4, publishes three panels with position 4 undelivered", async () => {
		status = () => klingSeriesStatus(klingSeriesFiles.slice(0, 3));
		const { id } = await queue(draft);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 4, delivered: 3, saved: 3 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "saved" },
				{ position: 4, state: "undelivered", reason: "undelivered" },
			],
		});
		expect(transfers).toEqual([0, 1, 2]);
		sentOnce(expectedBody);
	});

	test("a failed download at the last panel retries only it, then publishes the rest after the last try", async () => {
		deliver = (position) =>
			position === 3 ? new Response(null, { status: 503 }) : png(pngs[position]);
		const { id } = await queue(draft);
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		await settle();
		expect(transfers).toEqual([0, 1, 2, 3, 3, 3]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 4, delivered: 4, saved: 3 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "saved" },
				{ position: 4, state: "unavailable", reason: "transfer" },
			],
		});
		expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: true }]);
		expect(reads()).toHaveLength(1);
		sentOnce(expectedBody);
	});

	test.each(["expired", "corrupt"])(
		"D2 %s member fences publication until retry of that position",
		async (failure) => {
			deliver = (position) =>
				position !== 1
					? png(pngs[position])
					: failure === "expired"
						? new Response(null, { status: 410 })
						: png(Buffer.from("invalid PNG"));
			const { id } = await queue(draft);
			await refresh(id);
			expect(await studio().gallery.get(id)).toBeNull();
			deliver = (position) => png(pngs[position]);
			await settle();
			expect(transfers).toEqual([0, 1, 2, 3, 1]);
			expect(await studio().gallery.get(id)).toMatchObject({ set: { saved: 4 } });
			sentOnce(expectedBody);
		},
	);
});
