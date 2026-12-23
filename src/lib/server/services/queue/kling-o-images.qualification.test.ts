// D2 fixtures for S6's Images rows (multi-output image sets spec, S6): Kling O1 Image Edit and
// Kling O3 Image, text and edit, offer Images 1–9. Their rates are per request by tier while the
// pages say "per image", so one image quotes its tier's credits and more than one is unknown with
// consent, never an invented total. Each row: exact bodies at one image and at both ends of a set,
// the consent a set needs, Review's set lines, a set saved in delivery order and replayed across
// restart with one POST, and one image on the single-image contract. The O3 text row adds the
// submission outcomes, structural holds, a short delivery, a member of another type than
// `output_format` asks for, an unusable link and a transient last member. The general set
// mechanics are S1a's (`gallery/set-save.test.ts`).

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	klingOAck,
	klingODelivery,
	klingOFiles,
	klingOImages,
	klingOPaths,
	klingOPrompt,
	klingORejected,
	klingORows,
	klingOSource,
	klingOStatus,
	klingOTask,
	klingOThrottled,
	klingOUnavailable,
	klingOUncertain,
} from "../../providers/poyo/kling-o-images.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

type Row = (typeof klingORows)[number];
const owner = "fixture-owner";

const request = (
	row: Row,
	n: unknown = 3,
	acceptUnknown = false,
	options: Readonly<Record<string, string>> = row.options,
) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: klingOPrompt,
		options: { ...options, n },
		...(row.key.operation === "reference-image-edit" && {
			references: [{ kind: "url", url: klingOSource }],
		}),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown,
});
/** A set's members are the type `output_format` asks for, on the standard profile. */
const setSave = (count: number, mime = "image/png") => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: [mime],
	profile: "standard",
});
/** Review's size line: each page names its ratios and tiers, never their pixels. `auto` is no ratio. */
const sizeLine = (options: Readonly<Record<string, string>>) =>
	options.size === "auto"
		? `Each image uses an automatic ratio at the ${options.resolution} tier.`
		: `Each image uses ${options.size} at the ${options.resolution} tier.`;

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
let images: Awaited<ReturnType<typeof klingOImages>>;
let row: Row;

beforeAll(async () => {
	images = await klingOImages();
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = klingOAck;
	status = klingOStatus;
	deliver = (position) => klingODelivery(images[position].bytes, images[position].mime);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-kling-o-key", time, false, 0);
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
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${klingOTask}`);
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
			const position = klingOPaths.indexOf(target.pathname as (typeof klingOPaths)[number]);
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
/** A set's claim accepts the unknown price unless told otherwise; one image needs no consent. */
async function claim(token: string, n = 3, acceptUnknown = n > 1) {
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

describe.each(klingORows.map((each) => [each.label, each] as const))("%s", (_label, each) => {
	beforeEach(() => {
		row = each;
	});

	test("Review builds the exact body at one image and at both ends of a set, and refuses any other count", () => {
		for (const n of [1, 2, 9])
			expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
		for (const n of [0, 10, 15, 2.5, "3", -1, null])
			expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
	});

	test("D2 acceptance: three images quote unknown, queue only with consent, save in delivery order and replay with one POST", async () => {
		const unused = await review();
		// A per-request tier rate never reads `n`, and the pages say "per image": no invented total.
		expect(unused.quote).toEqual({ status: "unknown", reason: "count-unpriced", maxAttempts: 1 });
		expect(unused.requiresConsent).toBe(true);
		expect(unused.wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			sizeLine(each.options),
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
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

	test("one image keeps the single-image contract and its tier's per-request quote", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: each.credits });
		expect(reviewed.quote).not.toHaveProperty("images");
		expect(reviewed.requiresConsent).toBe(false);
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => klingOStatus("finished", [klingOFiles[0]]);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("nine images, the most it offers, quote unknown and store a set contract of nine", async () => {
		const reviewed = await review(9);
		expect(reviewed.quote).toEqual({ status: "unknown", reason: "count-unpriced", maxAttempts: 1 });
		const result = await claim(reviewed.token, 9);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		expect(JSON.parse((await dbJob(result.jobId as string))?.contract ?? "null").save).toEqual(
			setSave(9),
		);
		sentOnce(9);
	});
});

test.each(klingORows)(
	"$label sends linked elements once and names each view in Jobs without its link",
	async (each) => {
		row = each;
		const links = ["front", "robot", "robot-side"].map(
			(name) => `https://93.184.216.34/${name}.png`,
		);
		const bases = each.key.operation === "text-to-image" ? [] : [klingOSource];
		const base = request(each, 1);
		const body = {
			...base,
			draft: {
				...base.draft,
				references: [...bases, ...links].map((url) => ({ kind: "url", url })),
				elementViews: [1, 2],
			},
		};
		const live = parseDerivedRequest(body);
		if (!live) throw new Error("Expected a request with elements.");
		const reviewed = await studio().queue.review(owner, live);
		if (!("token" in reviewed)) throw new Error("Expected a Review.");
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: each.credits });
		const click = parseDerivedRequest({ ...body, token: reviewed.token }, "submit");
		if (!click) throw new Error("Expected a click.");
		const accepted = await studio().queue.submit(owner, click);
		if (!("jobId" in accepted)) throw new Error("Expected a job.");
		expect(sent).toMatchObject([
			{
				input: {
					...(bases.length && { image_urls: bases }),
					elements: [
						{ frontal_image_url: links[0] },
						{ frontal_image_url: links[1], reference_image_urls: [links[2]] },
					],
				},
			},
		]);
		if (!bases.length) expect(sent).not.toHaveProperty("0.input.image_urls");
		await restart();
		expect(await studio().queue.submit(owner, click)).toEqual(accepted);
		expect(sent).toHaveLength(1);
		const [job] = await studio().jobs.list();
		expect(job.references).toEqual([
			...bases.map(() => "Reference image 1"),
			"@Element1 frontal view",
			"@Element2 frontal view",
			"@Element2 angle 1",
		]);
		expect(JSON.stringify(job)).not.toContain("93.184.216.34");
	},
);

// The O3 text row stands for all three: one page shape, one adapter path.
const representative = klingORows.find(({ label }) => label === "kling-o3-image");

describe.each([representative].map((each) => [each?.label, each as Row] as const))(
	"%s",
	(_label, each) => {
		beforeEach(() => {
			row = each;
		});

		test.each([
			["confirmed rejection", klingORejected, { state: "rejected", rejection: "validation" }],
			["lost acknowledgement", klingOUncertain, { state: "unknown", task_id: null }],
			["throttling", klingOThrottled, { throttle: 1, task_id: null }],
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
			["provider failure", () => klingOStatus("failed"), { state: "failed" }],
			[
				"mismatched task ID",
				() => klingOStatus("finished", klingOFiles.slice(0, 3), "unrelated"),
				{ state: "waiting", pause_reason: "unknown-status" },
			],
			["status unavailable", klingOUnavailable, { state: "waiting", pause_reason: "missing-task" }],
			[
				"more images than requested",
				() => klingOStatus("finished", klingOFiles.slice(0, 4)),
				{ state: "completed", save_hold: "unsupported" },
			],
			[
				"a non-image entry",
				() =>
					klingOStatus("finished", [
						klingOFiles[0],
						{ ...klingOFiles[1], file_type: "video" },
						klingOFiles[2],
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

		test("nine images save all nine in delivery order", async () => {
			status = () => klingOStatus("finished", klingOFiles);
			const { id } = await queue(9);
			await refresh(id);
			expect(transfers).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
			expect(await studio().gallery.get(id)).toMatchObject({
				set: { requested: 9, delivered: 9, saved: 9 },
			});
			sentOnce(9);
		});

		test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
			status = () => klingOStatus("finished", klingOFiles.slice(0, 2));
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

		test("JPEG output binds the set to JPEG: a PNG member is refused by type and an unusable link stays apart", async () => {
			const jpeg = { ...each.options, output_format: "jpeg" };
			const jpegs = await Promise.all(images.map(({ bytes }) => sharp(bytes).jpeg().toBuffer()));
			deliver = (position) =>
				position === 1
					? klingODelivery(images[position].bytes, "image/png")
					: klingODelivery(jpegs[position], "image/jpeg");
			status = () =>
				klingOStatus("finished", [
					klingOFiles[0],
					klingOFiles[1],
					{ ...klingOFiles[2], file_url: "http://93.184.216.34/insecure" },
				]);
			const live = parseDerivedRequest(request(each, 3, false, jpeg));
			if (!live) throw new Error("Expected a JPEG request.");
			expect<unknown>(live.request?.body).toEqual({
				model: each.key.model,
				input: { ...(each.body(3) as { input: object }).input, output_format: "jpeg" },
			});
			const reviewed = await studio().queue.review(owner, live);
			if (!("token" in reviewed)) throw new Error("Expected a reviewed JPEG request.");
			const claimed = parseDerivedRequest(
				{ ...request(each, 3, true, jpeg), token: reviewed.token },
				"submit",
			);
			if (!claimed) throw new Error("Expected a JPEG claim.");
			const result = await studio().queue.submit(owner, claimed);
			if (!("jobId" in result)) throw new Error("Expected a job.");
			const id = result.jobId as string;
			expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(
				setSave(3, "image/jpeg"),
			);
			await refresh(id);
			expect(transfers).toEqual([0, 1]);
			expect(await studio().gallery.get(id)).toMatchObject({
				set: { requested: 3, delivered: 3, saved: 1 },
				members: [
					{ position: 1, state: "saved", mime: "image/jpeg" },
					{ position: 2, state: "refused", reason: "mime" },
					{ position: 3, state: "unavailable", reason: "link" },
				],
			});
			expect(sent).toHaveLength(1);
		});

		test("a member over the standard profile is refused beside saved ones", async () => {
			// Over Gallery's 20-megapixel standard profile: a deterministic D5 refusal.
			const large = await sharp({
				create: { width: 5000, height: 4100, channels: 3, background: "#123" },
			})
				.png({ compressionLevel: 9 })
				.toBuffer();
			deliver = (position) =>
				klingODelivery(position === 1 ? large : images[position].bytes, "image/png");
			const { id } = await queue();
			await refresh(id);
			expect(await studio().gallery.get(id)).toMatchObject({
				set: { requested: 3, delivered: 3, saved: 2 },
				members: [
					{ position: 1, state: "saved" },
					{ position: 2, state: "refused", reason: "profile" },
					{ position: 3, state: "saved" },
				],
			});
			sentOnce();
		});

		test("a failed download at the last position retries only it, then publishes the rest after the last try", async () => {
			deliver = (position) =>
				position === 2
					? new Response(null, { status: 503 })
					: klingODelivery(images[position].bytes, images[position].mime);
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
	},
);
