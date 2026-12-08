// D2 fixtures for S5's Images rows (multi-output image sets spec, S5): Seedream 4, 4.5 and 5.0
// Lite, text-to-image and edit. Their rates are fixed per request and the billing for N is
// disputed, so one image quotes its fixed credits and more than one is unknown with consent,
// never an invented total. Each row: exact bodies at one image and at both ends of a set, the
// consent a set needs, a set saved in delivery order and replayed across restart with one POST,
// and one image on the single-image contract. Seedream 4's edit refuses references plus images
// above 15 before any provider contact. Seedream 5.0 Lite's edit states no combined rule, so 10
// references and 15 images queue, and the fixture covers both a confirmed rejection and a short
// delivery there. One row per page also covers the submission outcomes, structural holds, a
// refused and an unusable member, and a transient last member. The general set mechanics are
// S1a's (`gallery/set-save.test.ts`).
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	seedreamAck,
	seedreamDelivery,
	seedreamFiles,
	seedreamImages,
	seedreamPaths,
	seedreamPrompt,
	seedreamRejected,
	seedreamRows,
	seedreamSources,
	seedreamStatus,
	seedreamTask,
	seedreamThrottled,
	seedreamUnavailable,
	seedreamUncertain,
} from "../../providers/poyo/seedream-sets.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

type Row = (typeof seedreamRows)[number];
const epoch = Date.parse("2026-12-07T10:00:00Z");
const owner = "fixture-owner";
const allTypes = ["image/png", "image/jpeg", "image/webp"];

const request = (row: Row, n: unknown = 3, acceptUnknown = false, references = 1) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: seedreamPrompt,
		options: { ...row.options, n },
		...(row.key.operation === "reference-image-edit" && {
			references: seedreamSources.slice(0, references).map((url) => ({ kind: "url", url })),
		}),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown,
});
const setSave = (count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: allTypes,
	profile: "standard",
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
let images: Awaited<ReturnType<typeof seedreamImages>>;
let row: Row;

beforeAll(async () => {
	images = await seedreamImages();
});
beforeEach(async () => {
	time = epoch;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = seedreamAck;
	status = seedreamStatus;
	deliver = (position) => seedreamDelivery(images[position].bytes, images[position].mime);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-seedream-key", time, false, 0);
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
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${seedreamTask}`);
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
			const position = seedreamPaths.indexOf(target.pathname as (typeof seedreamPaths)[number]);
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
async function review(n = 3, references = 1) {
	const live = parseDerivedRequest(request(row, n, false, references));
	if (!live) throw new Error(`${row.label} should review ${n} images.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error(`Expected a reviewed ${row.label} request.`);
	return result;
}
/** A set's claim accepts the unknown price unless told otherwise; one image needs no consent. */
async function claim(token: string, n = 3, acceptUnknown = n > 1, references = 1) {
	const live = parseDerivedRequest(
		{ ...request(row, n, acceptUnknown, references), token },
		"submit",
	);
	if (!live) return { error: "invalid" };
	return studio().queue.submit(owner, live);
}
async function queue(n = 3, references = 1) {
	const reviewed = await review(n, references);
	const result = await claim(reviewed.token, n, n > 1, references);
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
function sentOnce(n = 3, references = 1) {
	expect(sent).toEqual([row.body(n, references)]);
	expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
}

describe.each(seedreamRows.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test("Review builds the exact body at one image and at both ends of a set, and refuses any other count", () => {
		// Seedream 4's edit sends at least one reference, so its most images is 14 (below).
		const most = each.label === "seedream-4-edit" ? 14 : each.max;
		for (const n of [1, 2, most])
			expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
		for (const n of [0, each.max + 1, 16, 2.5, "3", -1, null])
			expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
	});

	test("D2 acceptance: three images quote unknown, queue only with consent, save in delivery order and replay with one POST", async () => {
		const unused = await review();
		// A fixed per-request rate never reads `n`: no invented total, and consent is required.
		expect(unused.quote).toEqual({ status: "unknown", reason: "count-unpriced", maxAttempts: 1 });
		expect(unused.requiresConsent).toBe(true);
		expect(unused.wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			`Expected size of each image: ${each.options.resolution ? "1:1 at the 4K tier" : `the ${each.options.size} tier`}. Poyo.ai does not document its pixels.`,
			"Each image saves on its own within the Gallery limit below. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			// `seedream-4.md:189–191` documents a partial refund; the 4.5 and 5.0 Lite pages do not.
			each.options.resolution
				? "Poyo.ai may deliver fewer than 3 images. It documents a partial refund when it generates fewer, but not the amount."
				: "Poyo.ai may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
		]);
		expect(unused.wording.priceNotes).toBeUndefined();
		// Without consent the claim is refused before any provider contact.
		expect(await claim(unused.token, 3, false)).toEqual({ error: "invalid" });
		// Another count is another request: the Review does not carry over.
		expect(await claim(unused.token, 2)).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);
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
		expect(await claim(token)).toEqual({ jobId: id });
		for (const [index, image] of images.slice(0, 3).entries()) {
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

	test("one image keeps the single-image contract and its fixed per-request quote", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "5" });
		expect(reviewed.quote).not.toHaveProperty("images");
		expect(reviewed.requiresConsent).toBe(false);
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => seedreamStatus("finished", [seedreamFiles[0]]);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("the most images it offers store a set contract of that size", async () => {
		const most = each.label === "seedream-4-edit" ? 14 : each.max;
		const reviewed = await review(most);
		expect(reviewed.quote).toEqual({ status: "unknown", reason: "count-unpriced", maxAttempts: 1 });
		const result = await claim(reviewed.token, most);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		expect(JSON.parse((await dbJob(result.jobId as string))?.contract ?? "null").save).toEqual(
			setSave(most),
		);
		sentOnce(most);
	});
});

// One row per page: Seedream 4's edit, 4.5's text and 5.0 Lite's edit.
const representatives = seedreamRows.filter(({ label }) =>
	["seedream-4-edit", "seedream-4.5", "seedream-5.0-lite-edit"].includes(label),
);

describe.each(representatives.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test.each([
		["confirmed rejection", seedreamRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", seedreamUncertain, { state: "unknown", task_id: null }],
		["throttling", seedreamThrottled, { throttle: 1, task_id: null }],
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
		["provider failure", () => seedreamStatus("failed"), { state: "failed" }],
		[
			"mismatched task ID",
			() => seedreamStatus("finished", seedreamFiles.slice(0, 3), "unrelated"),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		["status unavailable", seedreamUnavailable, { state: "waiting", pause_reason: "missing-task" }],
		[
			"more images than requested",
			() => seedreamStatus("finished", seedreamFiles),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image entry",
			() =>
				seedreamStatus("finished", [
					seedreamFiles[0],
					{ ...seedreamFiles[1], file_type: "video" },
					seedreamFiles[2],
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

	test("the most images it offers save every one in delivery order", async () => {
		const most = each.label === "seedream-4-edit" ? 14 : each.max;
		status = () => seedreamStatus("finished", seedreamFiles.slice(0, most));
		const { id } = await queue(most);
		await refresh(id);
		expect(transfers).toEqual([...Array(most).keys()]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: most, delivered: most, saved: most },
		});
		for (const position of [1, most]) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
			try {
				expect(opened?.bytes).toEqual(images[position - 1].bytes);
			} finally {
				opened?.release();
			}
		}
		sentOnce(most);
	});

	test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
		status = () => seedreamStatus("finished", seedreamFiles.slice(0, 2));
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
			.png({ compressionLevel: 9 })
			.toBuffer();
		deliver = (position) =>
			position === 1
				? seedreamDelivery(large, "image/png")
				: seedreamDelivery(images[position].bytes, images[position].mime);
		status = () =>
			seedreamStatus("finished", [
				seedreamFiles[0],
				seedreamFiles[1],
				{ ...seedreamFiles[2], file_url: "http://93.184.216.34/insecure" },
			]);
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

	test("a failed download at the last position retries only it, then publishes the rest after the last try", async () => {
		deliver = (position) =>
			position === 2
				? new Response(null, { status: 503 })
				: seedreamDelivery(images[position].bytes, images[position].mime);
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

describe("seedream-4-edit: references plus images stay within 15 (`seedream-4.md:26`)", () => {
	beforeEach(() => {
		row = seedreamRows.find(({ label }) => label === "seedream-4-edit") as Row;
	});

	test("Review refuses a count above 15 less the references before any provider contact", async () => {
		for (const [references, n] of [
			[10, 6],
			[10, 15],
			[1, 15],
			[5, 11],
		])
			expect([references, n, parseDerivedRequest(request(row, n, false, references))]).toEqual([
				references,
				n,
				null,
			]);
		for (const [references, n] of [
			[10, 5],
			[5, 10],
			[1, 14],
		])
			expect<unknown>(
				parseDerivedRequest(request(row, n, false, references))?.request?.body,
			).toEqual(row.body(n, references));
		// A claim cannot carry a refused count past Review either.
		const reviewed = await review(5, 10);
		expect(await claim(reviewed.token, 6, true, 10)).toEqual({ error: "invalid" });
		expect(requests.filter(({ method }) => method === "POST")).toEqual([]);
	});

	test("10 references and 5 images queue, save all five, and replay with one POST", async () => {
		status = () => seedreamStatus("finished", seedreamFiles.slice(0, 5));
		const { id, token } = await queue(5, 10);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 5, delivered: 5, saved: 5 },
		});
		await restart();
		expect(await claim(token, 5, true, 10)).toEqual({ jobId: id });
		sentOnce(5, 10);
	});
});

describe("seedream-5.0-lite-edit at 10 references and 15 images, which its page does not refuse", () => {
	beforeEach(() => {
		row = seedreamRows.find(({ label }) => label === "seedream-5.0-lite-edit") as Row;
	});

	test("Review sends the exact body", () => {
		expect<unknown>(parseDerivedRequest(request(row, 15, false, 10))?.request?.body).toEqual(
			row.body(15, 10),
		);
	});

	test("a confirmed rejection is final: no status read, and no second POST on replay and restart", async () => {
		submit = seedreamRejected;
		const { id, token } = await queue(15, 10);
		expect(await dbJob(id)).toMatchObject({ state: "rejected", rejection: "validation" });
		await restart();
		expect(await claim(token, 15, true, 10)).toEqual({ jobId: id });
		await refresh(id);
		expect(reads()).toEqual([]);
		expect(transfers).toEqual([]);
		expect(await setFiles()).toEqual([]);
		sentOnce(15, 10);
	});

	test("a short delivery, 6 of 15, publishes six with positions 7–15 undelivered", async () => {
		status = () => seedreamStatus("finished", seedreamFiles.slice(0, 6));
		const { id, token } = await queue(15, 10);
		expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(setSave(15));
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2, 3, 4, 5]);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 15, delivered: 6, saved: 6 },
			members: Array.from({ length: 15 }, (_, index) =>
				index < 6
					? { position: index + 1, state: "saved" }
					: { position: index + 1, state: "undelivered", reason: "undelivered" },
			),
		});
		expect(await setFiles()).toHaveLength(6);
		await restart();
		expect(await claim(token, 15, true, 10)).toEqual({ jobId: id });
		expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved" }]);
		expect(reads()).toHaveLength(1);
		sentOnce(15, 10);
	});
});
