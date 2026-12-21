// D2 fixtures for Ideogram 4.6 text and localized edits (tier 2). Exact bodies at one
// image and at both ends of a set, the submission outcomes, structural holds, a short delivery,
// a refused and an unusable member beside saved ones, and replay across restart with no second
// POST. The general set mechanics are S1a's (`gallery/set-save.test.ts`, `kling-set.test.ts`).

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	ideogramAck,
	ideogramFiles,
	ideogramImages,
	ideogramMask,
	ideogramPaths,
	ideogramPrompt,
	ideogramRejected,
	ideogramStatus,
	ideogramSubmit,
	ideogramTask,
	ideogramThrottled,
	ideogramUnavailable,
	ideogramUncertain,
	imageDelivery,
} from "../../providers/poyo/ideogram-set.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { derivedImageContract, derivedRows, parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const textKey = {
	provider: "poyo",
	model: "ideogram-v4.6",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const satisfies QueueKey;
const textRequest = (n: unknown = 3) => ({
	draft: {
		model: textKey.model,
		operation: textKey.operation,
		prompt: ideogramPrompt,
		options: { quality: "medium", size: "auto", n },
	},
	operationKey: textKey,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const localizedRequest = (n: unknown = 3) => ({
	...textRequest(n),
	operationKey: ideogramMask.key,
	draft: {
		...ideogramMask.draft,
		options: { ...ideogramMask.draft.options, n },
		...(n !== 1 && { guides: ideogramMask.guides.map(ideogramMask.link) }),
	},
});
const setSave = (count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: ["image/png", "image/jpeg", "image/webp"],
	profile: "standard",
});

const owner = "fixture-owner";
let time: number;
let feeds: PricingFeeds;
let directory: string;
let installation: RuntimeInstallation;
let active: Awaited<ReturnType<typeof start>> | undefined;
let submit: () => Response;
let status: () => Response;
let deliver: (position: number) => Response;
let requests: Array<{ url: string; method: string }>;
let sent: string[];
let transfers: number[];
let images: Awaited<ReturnType<typeof ideogramImages>>;

beforeAll(async () => {
	images = await ideogramImages();
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(time, "/nonexistent/fixture");
	feeds = { poyo, poyoBasis };
	submit = ideogramAck;
	status = ideogramStatus;
	deliver = (position) => imageDelivery(images[position].bytes, images[position].mime);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-ideogram-key", time, false, 0);
	active = await start();
});
afterEach(async () => {
	await active?.close();
	active = undefined;
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
});

async function start(rows = derivedRows, contracts = derivedImageContract) {
	const store = providerStore(installation);
	const fetch: CheckFetch = async (url, init) => {
		requests.push({ url, method: init.method ?? "GET" });
		if (url.endsWith("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 100 } });
		if (init.method === "POST") {
			expect(url).toBe("https://api.poyo.ai/api/generate/submit");
			sent.push(String(init.body));
			return submit();
		}
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${ideogramTask}`);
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
			const position = ideogramPaths.indexOf(target.pathname as (typeof ideogramPaths)[number]);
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
		undefined,
		undefined,
		{ rows, contracts },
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

async function restart(rows = derivedRows, contracts = derivedImageContract) {
	await active?.close();
	active = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	active = await start(rows, contracts);
}
function studio() {
	if (!active) throw new Error("Expected the fixture studio to run.");
	return active;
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

test("an unclaimed Review from before Images asks for fresh consent, and its draft reviews again", async () => {
	// Before Images the row pinned `n: 1`, had no Images field and had another contract digest.
	const current = derivedRows.row(textKey);
	if (!current) throw new Error("Expected the Ideogram 4.6 row.");
	const same = (other: QueueKey) =>
		other.model === textKey.model && other.operation === textKey.operation;
	const before: typeof derivedRows = {
		...derivedRows,
		row: (other) =>
			same(other)
				? { ...current, count: 1, fields: current.fields.filter(({ wire }) => wire !== "n") }
				: derivedRows.row(other),
	};
	const priorContract: typeof derivedImageContract = (other) =>
		same(other)
			? "dd64c13f6e3ddb275b4efb3e1ed8f2d18700ac34d05aefbad3835440d378f800"
			: derivedImageContract(other);
	const old = {
		...textRequest(),
		draft: { ...textRequest().draft, options: { quality: "medium", size: "auto" } },
	};
	await restart(before, priorContract);
	const prior = parseDerivedRequest(old, "review", before);
	if (!prior) throw new Error("The prior row should review a draft without Images.");
	const reviewed = await studio().queue.review(owner, prior);
	if (!("token" in reviewed)) throw new Error("Expected the prior Review.");
	await restart();
	const tap = (token: string) => {
		const live = parseDerivedRequest({ ...old, token, acknowledgeD4: true }, "submit");
		if (!live) throw new Error("The prior submit shape should still parse.");
		return studio().queue.submit(owner, live);
	};
	const answer = await tap(reviewed.token);
	if (!("review" in answer))
		throw new Error(`Expected a fresh Review, not ${JSON.stringify(answer)}.`);
	const fresh = answer.review.token;
	expect(answer.error).toBe("stale");
	expect(fresh).not.toBe(reviewed.token);
	expect(sent).toEqual([]);
	// Reviewing the same open draft again works: an omitted count is one image.
	expect(parseDerivedRequest(old)?.request?.body).toEqual(ideogramSubmit(1));
	const result = await tap(fresh);
	if (!("jobId" in result)) throw new Error(`Unexpected claim response ${JSON.stringify(result)}.`);
	expect(JSON.parse((await dbJob(result.jobId as string))?.contract ?? "null")).not.toHaveProperty(
		"save",
	);
	expect(sent).toEqual([JSON.stringify(ideogramSubmit(1))]);
});

describe.each([
	["text", textKey, textRequest, ideogramSubmit],
	["localized edit", ideogramMask.key, localizedRequest, ideogramMask.submit],
] as const)("%s", (_label, key, request, expected) => {
	const localized = key.operation === "localized-mask-image-edit";
	// Keep the unknown-total case stable even after the first paired refresh with a mask rate.
	if (localized)
		beforeEach(() => {
			if (!feeds.poyoBasis) throw new Error("Missing bundled basis");
			const digests = { ...feeds.poyoBasis.digests };
			delete digests["ideogram-v4.6-edit:localized-mask-image-edit"];
			feeds.poyoBasis = { ...feeds.poyoBasis, digests };
		});

	test("Review builds the exact body at one image and at both ends of a set, and refuses any other count", () => {
		for (const n of [1, 2, 8])
			expect(JSON.stringify(parseDerivedRequest(request(n))?.request?.body)).toBe(
				JSON.stringify(expected(n)),
			);
		for (const n of [0, 9, 15, 2.5, "3", -1, null])
			expect(parseDerivedRequest(request(n))).toBeNull();
		// A count outside the draft's options is no Images choice.
		expect(parseDerivedRequest({ ...request(), draft: { ...request().draft, n: 3 } })).toBeNull();
	});

	async function review(n = 3) {
		const live = parseDerivedRequest(request(n));
		if (!live) throw new Error("The request should be reviewable.");
		const result = await studio().queue.review(owner, live);
		if (!("token" in result)) throw new Error("Expected a reviewed request.");
		return result;
	}
	async function claim(token: string, n = 3) {
		const live = parseDerivedRequest(
			{ ...request(n), token, acknowledgeD4: true, acceptUnknown: localized },
			"submit",
		);
		if (!live) return { error: "invalid" };
		return studio().queue.submit(owner, live);
	}
	async function queue(n = 3) {
		const reviewed = await review(n);
		const result = await claim(reviewed.token, n);
		if (!("jobId" in result))
			throw new Error(`Unexpected claim response ${JSON.stringify(result)}.`);
		return { id: result.jobId as string, token: reviewed.token };
	}
	function sentOnce(n = 3) {
		expect(sent).toEqual([JSON.stringify(expected(n))]);
		expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
	}

	test("D2 acceptance: three images save in delivery order and replay with one POST", async () => {
		const unused = await review();
		expect(unused.requiresConsent).toBe(localized);
		expect(unused.quote).toMatchObject(
			localized
				? { status: "unknown" }
				: {
						status: "maximum",
						perRequest: "36",
						images: { count: 3, each: "12" },
					},
		);
		expect(unused.wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			localized
				? "Expected size of each image: the source image's geometry, which Poyo.ai keeps at auto."
				: "Expected size of each image: about 2K, which the model picks at auto.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 3 images, and refunds each image it does not deliver.",
		]);
		expect(unused.requiresAcknowledgement).toBe(true);
		// Another count is another request: the Review does not carry over.
		expect(await claim(unused.token, 4)).toEqual({ error: "invalid" });
		const { id, token } = await queue();
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: key,
			save: setSave(3),
		});
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 3, saved: 3 },
			members: [1, 2, 3].map((position) => ({ position, state: "saved" })),
		});
		await restart({ ...derivedRows, row: () => undefined });
		expect(await claim(token)).toEqual({ jobId: id });
		expect(await claim(unused.token)).toEqual({ error: "stale" });
		for (const [index, image] of images.entries()) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, index + 1);
			try {
				expect([opened?.bytes, opened?.mime]).toEqual([image.bytes, image.mime]);
			} finally {
				opened?.release();
			}
		}
		expect(await studio().jobs.list()).toMatchObject([
			{
				id,
				library: "saved",
				...(localized && { references: ["Source image", "Mask", "Guide 1", "Guide 2", "Guide 3"] }),
			},
		]);
		sentOnce();
		expect(reads()).toHaveLength(1);
	});

	test("one image keeps the single-image contract and its own quote", async () => {
		const reviewed = await review(1);
		expect(reviewed.quote).toMatchObject(
			localized ? { status: "unknown" } : { status: "known", perRequest: "12" },
		);
		expect(reviewed.quote).not.toHaveProperty("images");
		expect(reviewed.wording.images).toBeUndefined();
		const result = await claim(reviewed.token, 1);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).not.toHaveProperty("save");
		status = () => ideogramStatus("finished", [ideogramFiles[0]], ideogramTask, 12);
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({ available: true });
		expect((await studio().gallery.get(id))?.members).toBeUndefined();
		expect(await setFiles()).toEqual([]);
		sentOnce(1);
	});

	test("a one-image request returning two images stays held as today", async () => {
		const { id } = await queue(1);
		status = () => ideogramStatus("finished", ideogramFiles.slice(0, 2));
		await refresh(id);
		expect(await dbJob(id)).toMatchObject({ state: "completed", save_hold: "unsupported" });
		expect(transfers).toEqual([]);
		sentOnce(1);
	});

	test("eight images, the most a set offers, store an eight-member contract", async () => {
		const { id } = await queue(8);
		expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(setSave(8));
		sentOnce(8);
	});

	test.each([
		["confirmed rejection", ideogramRejected, { state: "rejected", rejection: "validation" }],
		["lost acknowledgement", ideogramUncertain, { state: "unknown", task_id: null }],
		["throttling", ideogramThrottled, { throttle: 1, task_id: null }],
	] as const)(
		"D2 %s never sends a second POST on replay and restart",
		async (_label, reply, expected) => {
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
		["provider failure", () => ideogramStatus("failed"), { state: "failed" }],
		[
			"mismatched task ID",
			() => ideogramStatus("finished", ideogramFiles, "unrelated"),
			{ state: "waiting", pause_reason: "unknown-status" },
		],
		["status unavailable", ideogramUnavailable, { state: "waiting", pause_reason: "missing-task" }],
		[
			"more images than requested",
			() => ideogramStatus("finished", [...ideogramFiles, ideogramFiles[0]]),
			{
				state: "completed",
				save_hold: "unsupported",
				billing: '{"status":"reported","credits":"36"}',
			},
		],
		[
			"a non-image entry",
			() =>
				ideogramStatus("finished", [
					ideogramFiles[0],
					{ ...ideogramFiles[1], file_type: "video" },
					ideogramFiles[2],
				]),
			{ state: "completed", save_hold: "unsupported" },
		],
	] as const)(
		"%s preserves the one-POST boundary and publishes nothing",
		async (_label, reply, expected) => {
			status = reply;
			const { id } = await queue();
			await refresh(id);
			expect(await dbJob(id)).toMatchObject(expected);
			expect(transfers).toEqual([]);
			expect(await setFiles()).toEqual([]);
			sentOnce();
		},
	);

	test("D2 expiry: after three days, only a manual Refresh checks the same task", async () => {
		const { id } = await queue();
		time += 3 * 86_400_000;
		await restart();
		expect(await studio().jobs.list()).toMatchObject([
			{ id, tracking: "manual", trackingEnd: "retention", canRefresh: true },
		]);
		expect(reads()).toHaveLength(0);
		status = ideogramUnavailable;
		await refresh(id);
		expect(reads()).toHaveLength(1);
		expect(transfers).toEqual([]);
		sentOnce();
	});

	test("retry only an expired link without resubmitting", async () => {
		const available = deliver;
		deliver = (position) =>
			position === 1 ? new Response(null, { status: 410 }) : available(position);
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		deliver = available;
		await settle();
		expect(transfers).toEqual([0, 1, 2, 1]);
		expect(await studio().gallery.get(id)).toMatchObject({ set: { saved: 3 } });
		sentOnce();
	});

	test("a short delivery, 2 of 3, publishes both with position 3 undelivered and distinct counts", async () => {
		status = () => ideogramStatus("finished", ideogramFiles.slice(0, 2));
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
				? imageDelivery(large, "image/png")
				: imageDelivery(images[position].bytes, images[position].mime);
		status = () =>
			ideogramStatus("finished", [
				ideogramFiles[0],
				ideogramFiles[1],
				{ ...ideogramFiles[2], file_url: "http://93.184.216.34/insecure.webp" },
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

	test("a transient failure at the last position retries only it, then publishes the rest after the last try", async () => {
		deliver = (position) =>
			position === 2
				? new Response(null, { status: 503 })
				: imageDelivery(images[position].bytes, images[position].mime);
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

test("the edit queues a set with its source and guides before `n`, and binds its roles beside the set", async () => {
	const edit = {
		...textKey,
		model: "ideogram-v4.6-edit",
		operation: "reference-image-edit",
	} as const;
	const source = "https://93.184.216.34/source.png";
	const guide = "https://93.184.216.34/guide.png";
	const draft = {
		model: edit.model,
		operation: edit.operation,
		prompt: ideogramPrompt,
		options: {
			context_window: "none",
			edit_precision: "regular",
			quality: "medium",
			size: "auto",
			n: 2,
		},
		references: [{ kind: "url", url: source }],
		guides: [{ kind: "url", url: guide }],
	};
	const body = { ...textRequest(), operationKey: edit, draft };
	const live = parseDerivedRequest(body);
	expect(live?.request?.body).toEqual({
		model: edit.model,
		input: {
			prompt: ideogramPrompt,
			context_window: "none",
			edit_precision: "regular",
			quality: "medium",
			size: "auto",
			image_urls: [source],
			reference_image_urls: [guide],
			n: 2,
		},
	});
	if (!live) throw new Error("The edit should be reviewable.");
	const reviewed = await studio().queue.review(owner, live);
	if (!("token" in reviewed)) throw new Error("Expected a reviewed edit.");
	// auto on the edit is already priced at most its 4K cell: 2 × 40.
	expect(reviewed.quote).toMatchObject({
		status: "maximum",
		perRequest: "80",
		images: { count: 2 },
	});
	const submitted = parseDerivedRequest(
		{ ...body, token: reviewed.token, acknowledgeD4: true },
		"submit",
	);
	if (!submitted) throw new Error("Expected a submit.");
	const result = await studio().queue.submit(owner, submitted);
	if (!("jobId" in result)) throw new Error(`Unexpected claim ${JSON.stringify(result)}.`);
	expect(JSON.parse((await dbJob(result.jobId as string))?.contract ?? "null")).toMatchObject({
		operationKey: edit,
		save: setSave(2),
	});
	expect(sent).toHaveLength(1);
});
