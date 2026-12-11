// D2 fixtures for S2's Images rows (multi-output image sets spec, S2): Flux 3 Klein, Grok Imagine
// 2.0 and Ideogram 4.5, text and edit. Each row: exact bodies at one image and at both ends of a
// set, its quote, Review's set lines, a set saved in delivery order and replayed across restart
// with one POST, and one image on the single-image contract. One row per page also covers the
// submission outcomes, structural holds, a short delivery, a refused and an unusable member, and
// a transient last member. The general set mechanics are S1a's (`gallery/set-save.test.ts`).

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	perImageAck,
	perImageFiles,
	perImageImages,
	perImagePaths,
	perImagePrompt,
	perImageRejected,
	perImageRows,
	perImageSource,
	perImageStatus,
	perImageTask,
	perImageThrottled,
	perImageUnavailable,
	perImageUncertain,
} from "../../providers/poyo/per-image-sets.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

type Row = (typeof perImageRows)[number];
const owner = "fixture-owner";

const request = (row: Row, n: unknown = 3) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: perImagePrompt,
		options: { ...row.options, n },
		...(row.key.operation === "reference-image-edit" && {
			references: [{ kind: "url", url: perImageSource }],
		}),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const setSave = (row: Row, count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: row.mimes,
	profile: "standard",
});
const delivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
/** The request's total: N × each image, plus each reference once. */
const total = (row: Row, n: number) => {
	const cents = (credits: string) => Math.round(Number(credits) * 100);
	const sum =
		n * cents(row.each) + (row.references?.count ?? 0) * cents(row.references?.each ?? "0");
	return String(sum / 100);
};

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
let images: Record<string, Awaited<ReturnType<typeof perImageImages>>>;
let row: Row;

beforeAll(async () => {
	images = {};
	for (const each of perImageRows) images[each.label] = await perImageImages(each.mimes);
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = perImageAck;
	status = perImageStatus;
	deliver = (position) => {
		const member = images[row.label][position];
		return delivery(member.bytes, member.mime);
	};
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-per-image-key", time, false, 0);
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
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${perImageTask}`);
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
			const position = perImagePaths.indexOf(target.pathname as (typeof perImagePaths)[number]);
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
	if (!live) throw new Error(`${row.label} should review ${n} images.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error(`Expected a reviewed ${row.label} request.`);
	return result;
}
async function claim(token: string, n = 3) {
	// Only a closed-absent row (Ideogram 4.5) claims with the D4 acknowledgement.
	const closed = queueRowFor(row.key)?.d4.d4 === "closed-absent";
	const live = parseDerivedRequest(
		{ ...request(row, n), token, ...(closed && { acknowledgeD4: true }) },
		"submit",
	);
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

describe.each(perImageRows.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test("Review builds the exact body at one image and at both ends of a set, and refuses any other count", () => {
		for (const n of [1, 2, each.max])
			expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
		for (const n of [0, each.max + 1, 15, 2.5, "3", -1, null])
			expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
	});

	test("D2 acceptance: three images quote N × each with references once, save in delivery order and replay with one POST", async () => {
		const unused = await review();
		// Per image, and no page documents a refund: a known total, never "At most".
		expect(unused.quote).toMatchObject({
			status: "known",
			perRequest: total(each, 3),
			images: {
				count: 3,
				each: each.each,
				...(each.references && { references: each.references }),
			},
		});
		expect(unused.wording.images?.[0]).toBe(
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
		);
		expect(unused.wording.images?.[2]).toBe(
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
		);
		expect(unused.wording.images?.[3]).toBe(
			"Poyo.ai may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
		);
		expect(unused.wording.priceNotes).toContain("The estimate assumes all 3 images are delivered.");
		// Another count is another request: the Review does not carry over.
		expect(await claim(unused.token, 2)).toEqual({ error: "invalid" });
		const { id, token } = await queue();
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: each.key,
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
		for (const [index, image] of images[each.label].slice(0, 3).entries()) {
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

	test("one image keeps the single-image contract and its one-image quote", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: total(each, 1) });
		expect(reviewed.quote).not.toHaveProperty("images");
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => perImageStatus("finished", [perImageFiles[0]]);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("the most images it offers store a set contract of that size", async () => {
		const { id } = await queue(each.max);
		expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(setSave(each, each.max));
		sentOnce(each.max);
	});
});

// One row per page: Flux 3 Klein's text, Grok Imagine 2.0's edit and Ideogram 4.5's text.
const representatives = perImageRows.filter(({ label }) =>
	["flux-3-klein", "grok-imagine-image-2.0 edit", "ideogram-v4.5"].includes(label),
);

describe.each(representatives.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test.each([
		["confirmed rejection", perImageRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", perImageUncertain, { state: "unknown", task_id: null }],
		["throttling", perImageThrottled, { throttle: 1, task_id: null }],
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
		["provider failure", () => perImageStatus("failed"), { state: "failed" }],
		[
			"mismatched task ID",
			() => perImageStatus("finished", perImageFiles.slice(0, 3), "unrelated"),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		["status unavailable", perImageUnavailable, { state: "waiting", pause_reason: "missing-task" }],
		[
			"more images than requested",
			() => perImageStatus("finished", perImageFiles),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image entry",
			() =>
				perImageStatus("finished", [
					perImageFiles[0],
					{ ...perImageFiles[1], file_type: "video" },
					perImageFiles[2],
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

	test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
		status = () => perImageStatus("finished", perImageFiles.slice(0, 2));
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
		const members = images[each.label];
		deliver = (position) =>
			position === 1
				? delivery(large, "image/png")
				: delivery(members[position].bytes, members[position].mime);
		status = () =>
			perImageStatus("finished", [
				perImageFiles[0],
				perImageFiles[1],
				{ ...perImageFiles[2], file_url: "http://93.184.216.34/insecure" },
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
		const members = images[each.label];
		deliver = (position) =>
			position === 2
				? new Response(null, { status: 503 })
				: delivery(members[position].bytes, members[position].mime);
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

test("a PNG-only set refuses a JPEG member as a type outside its contract", async () => {
	row = perImageRows[0];
	const [png] = images[row.label];
	const jpeg = await sharp(png.bytes).jpeg().toBuffer();
	deliver = (position) =>
		position === 1 ? delivery(jpeg, "image/jpeg") : delivery(png.bytes, png.mime);
	const { id } = await queue();
	await refresh(id);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 3, delivered: 3, saved: 2 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "refused" },
			{ position: 3, state: "saved" },
		],
	});
	sentOnce();
});
