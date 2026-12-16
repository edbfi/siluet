import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { bundledPoyoTime } from "../../../../../tests/fixtures/derived-pricing";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { klingSeriesSave, klingSetKey } from "../../../shared/gallery/kling-image-set";
import { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { zImageDisclosure } from "../../../shared/image-studio/z-image";

const setPositions = [1, 2] as const;

import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	expiredDownload,
	panelDelivery,
	seriesAck,
	seriesFiles,
	seriesPanels,
	seriesPaths,
	seriesRejected,
	seriesStatus,
	seriesSubmit,
	seriesTask,
	seriesThrottled,
	seriesUnavailable,
	seriesUncertain,
} from "../../providers/poyo/kling-set.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { acceptedBinding } from "./acknowledgement";
import { klingPairSave } from "./contract";
import { derivedRows, parseDerivedRequest } from "./derived";
import { reviewBinding } from "./review-binding";
import { reviewSigner } from "./review-signature";
import { createSubmissionQueue } from "./submission";

// The shipped two-panel 2K square series, the one cell the published series rate prices. The rest
// of the series (S9) is `kling-series.qualification.test.ts`.
const prompt = "A paper boat leaves a rainy street and reaches a calm lake, in two panels.";
const input = { prompt, enable_sequential: true, n: 2, resolution: "2K", size: "1:1" };
const options = { resolution: "2K", size: "1:1", n: 2 };
const request = {
	draft: {
		model: klingSetKey.model,
		operation: klingSetKey.operation,
		prompt,
		options,
		references: [],
	},
	operationKey: klingSetKey,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};

test("Review builds the pair's exact body, and refuses elements, other fields and counts", () => {
	expect(parseDerivedRequest(request)?.request?.body).toEqual({ model: klingSetKey.model, input });
	// A draft from before S9 has no references list.
	const { references: _none, ...legacy } = request.draft;
	expect(parseDerivedRequest({ ...request, draft: legacy })?.request?.body).toEqual({
		model: klingSetKey.model,
		input,
	});
	for (const changed of [
		{ n: 1 },
		{ n: 11 },
		{ resolution: "16K" },
		{ enable_sequential: false },
		{ enable_safety_checker: false },
	])
		expect(
			parseDerivedRequest({
				...request,
				draft: { ...request.draft, options: { ...options, ...changed } },
			}),
		).toBeNull();
	for (const key of ["kling_elements", "guides", "callback", "output_format"])
		expect(parseDerivedRequest({ ...request, draft: { ...request.draft, [key]: [] } })).toBeNull();
	expect(parseDerivedRequest({ ...request, count: 2 })).toBeNull();
	expect(parseDerivedRequest({ ...request, retryLimit: 1 })).toBeNull();
});

test("a series prices two requested images with the operation rate and its matching basis only", () => {
	const row = queueRowFor(klingSetKey);
	if (!row?.rateKey) throw new Error("Missing series rate key.");
	const at = Date.parse("2026-12-10T10:00:00Z");
	const rate = { kind: "per-image-by-resolution", resolutions: { "2K": "13" } } as const;
	const poyo = {
		provider: "poyo" as const,
		sourceDate: new Date(at).toISOString(),
		confirmedAt: new Date(at).toISOString(),
		revision: "a".repeat(40),
		rates: { [row.rateKey]: rate, [row.key.model]: rate },
	};
	const poyoBasis = {
		revision: poyo.revision,
		feedSha256: "b".repeat(64),
		digests: { [row.rateKey]: row.basis, [row.key.model]: row.basis },
	};
	expect(estimateDerivedPrice({ poyo, poyoBasis }, row, input, at)).toMatchObject({
		status: "known",
		perRequest: "26",
		batch: "26",
		maxAttempts: 1,
	});
	expect(
		estimateDerivedPrice(
			{ poyo: { ...poyo, rates: { [row.key.model]: rate } }, poyoBasis },
			row,
			input,
			at,
		),
	).toMatchObject({ status: "unknown" });
	expect(
		estimateDerivedPrice(
			{ poyo, poyoBasis: { ...poyoBasis, digests: { [row.key.model]: row.basis } } },
			row,
			input,
			at,
		),
	).toMatchObject({ status: "unknown" });
	// Per image at 2K: three panels are three times the rate, at any size.
	expect(
		estimateDerivedPrice({ poyo, poyoBasis }, row, { ...input, n: 3, size: "16:9" }, at),
	).toMatchObject({ status: "known", perRequest: "39", images: { count: 3, each: "13" } });
	// The series' admission starts at 2: one panel, or none, is no series and has no price.
	for (const n of [1, 0])
		expect(estimateDerivedPrice({ poyo, poyoBasis }, row, { ...input, n }, at)).toMatchObject({
			status: "unknown",
		});
	// The rate covers 2K without references only.
	for (const changed of [
		{ resolution: "4K" },
		{ resolution: "8K" },
		{ image_urls: ["https://93.184.216.34/a.png"] },
		{ kling_elements: [] },
		{ enable_sequential: false },
	])
		expect(
			estimateDerivedPrice({ poyo, poyoBasis }, row, { ...input, ...changed }, at),
		).toMatchObject({ status: "unknown", reason: "unsupported-input" });
	expect(
		estimateDerivedPrice({ poyo, poyoBasis }, row, input, at + 365 * 86_400_000),
	).toMatchObject({ status: "unknown" });
});

type Studio = Awaited<ReturnType<typeof start>>;
const owner = "fixture-owner";
let time: number;
let feeds: PricingFeeds;
let directory: string;
let installation: RuntimeInstallation;
let active: Studio | undefined;
let submit: () => Response;
let status: () => Response;
let deliver: (position: number) => Response;
let requests: Array<{ url: string; method: string }>;
let sent: unknown[];
let transfers: number[];
let panels: Awaited<ReturnType<typeof seriesPanels>>;
let secondDownload: PromiseWithResolvers<void> | undefined;

beforeAll(async () => {
	panels = await seriesPanels();
});
beforeEach(async () => {
	time = bundledPoyoTime;
	const { poyo, poyoBasis } = await loadStudioPricingFeeds(
		time,
		directory ?? "/nonexistent/fixture",
	);
	feeds = { poyo, poyoBasis };
	submit = seriesAck;
	status = seriesStatus;
	deliver = (position) => panelDelivery(panels[position]);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-series-key", time, false, 0);
	active = await start();
});
afterEach(async () => {
	await active?.close();
	active = undefined;
	secondDownload = undefined;
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
});

async function start(rows = derivedRows) {
	const store = providerStore(installation);
	const fetch: CheckFetch = async (url, init) => {
		requests.push({ url, method: init.method ?? "GET" });
		if (url.endsWith("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 100 } });
		if (init.method === "POST") {
			expect(url).toBe("https://api.poyo.ai/api/generate/submit");
			sent.push(JSON.parse(String(init.body)));
			return submit();
		}
		expect(url).toBe(`https://api.poyo.ai/api/generate/status/${seriesTask}`);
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
			const position = seriesPaths.indexOf(target.pathname as (typeof seriesPaths)[number]);
			expect(position).toBeGreaterThanOrEqual(0);
			expect(new Headers(init.headers).get("authorization")).toBeNull();
			expect(init.credentials).toBe("omit");
			transfers.push(position);
			const blocked = secondDownload;
			if (position === 1 && blocked && init.signal) {
				blocked.resolve();
				const stopped = init.signal;
				return new Promise<Response>((_resolve, reject) =>
					stopped.addEventListener("abort", () => reject(stopped.reason), { once: true }),
				);
			}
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
		{ rows },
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

async function restart(rows = derivedRows) {
	await active?.close();
	active = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	active = await start(rows);
	return active;
}
function studio() {
	if (!active) throw new Error("Expected the fixture studio to run.");
	return active;
}
async function review() {
	const live = parseDerivedRequest(request);
	if (!live) throw new Error("The series should be reviewable.");
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error("Expected a reviewed request.");
	return result;
}
async function claim(token: string, changes: Record<string, unknown> = {}) {
	const live = parseDerivedRequest(
		{ ...request, token, acknowledgeD4: true, ...changes },
		"submit",
	);
	if (!live) return { error: "invalid" };
	return studio().queue.submit(owner, live);
}
async function queue() {
	const reviewed = await review();
	const result = await claim(reviewed.token);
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
function sentOnce() {
	expect(sent).toEqual([seriesSubmit]);
	expect(requests.filter(({ method }) => method === "POST")).toEqual([
		{ url: "https://api.poyo.ai/api/generate/submit", method: "POST" },
	]);
}

test("D2 acceptance and replay after restart and catalog removal share the original one-POST job", async () => {
	const unused = await review();
	expect(unused.quote).toMatchObject({ status: "known", perRequest: "26" });
	expect(unused.requiresAcknowledgement).toBe(true);
	expect(await claim(unused.token, { acknowledgeD4: undefined })).toEqual({ error: "invalid" });
	const { id, token } = await queue();
	const accepted = await dbJob(id);
	expect(accepted).toMatchObject({
		state: "waiting",
		task_id: seriesTask,
		poll_deadline: bundledPoyoTime + 300_000,
	});
	expect(JSON.parse(accepted?.contract ?? "null")).toMatchObject({
		save: klingSeriesSave(2),
		operationKey: klingSetKey,
	});
	await refresh(id);
	expect((await studio().gallery.get(id))?.members?.map(({ position }) => position)).toEqual([
		1, 2,
	]);
	expect(transfers).toEqual([0, 1]);
	await restart({ ...derivedRows, row: () => undefined });
	expect(await claim(token)).toEqual({ jobId: id });
	expect(await claim(unused.token)).toEqual({ error: "stale" });
	for (const position of setPositions) {
		const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
		try {
			expect(opened?.bytes).toEqual(panels[position - 1]);
		} finally {
			opened?.release();
		}
	}
	sentOnce();
	expect(reads()).toHaveLength(1);
});

test("a pair claimed before S9 replays after restart and saves on its own contract, with no second POST", async () => {
	// The pre-S9 pair sent this same body. Its claim signed a draft with `options: {}` and no
	// `references` key, and stored the pair's standard-profile Save contract.
	const { id, token } = await queue();
	const [, terms] = token.split(".");
	const draft = { model: klingSetKey.model, operation: klingSetKey.operation, prompt, options: {} };
	const legacy = parseDerivedRequest(
		{ ...request, draft, token: `${id}.${terms}.${"0".repeat(64)}`, acknowledgeD4: true },
		"submit",
	);
	if (!legacy) throw new Error("A pre-S9 draft must still parse for its replay.");
	const { derivedSignature, digest } = reviewBinding(
		await reviewSigner(installation),
		editDisclosure,
		zImageDisclosure,
	);
	const signed = derivedSignature(id, terms, owner, legacy);
	const stored = JSON.parse((await dbJob(id))?.contract ?? "null");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET binding=${acceptedBinding(digest, signed, false, true)},
			contract=${JSON.stringify({ ...stored, save: klingPairSave })} WHERE id=${id}`),
	);
	await restart();
	expect(
		await studio().queue.submit(owner, { ...legacy, token: [id, terms, signed].join(".") }),
	).toEqual({ jobId: id });
	await refresh(id);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 2, delivered: 2, saved: 2 },
		members: [1, 2].map((position) => ({ position, state: "saved" })),
	});
	expect(
		await installation.use((db) =>
			db.get(sql`SELECT profile FROM gallery_image WHERE job_id=${id}`),
		),
	).toEqual({ profile: "standard" });
	expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(klingPairSave);
	sentOnce();
	expect(reads()).toHaveLength(1);
});

test.each([
	["confirmed rejection", seriesRejected, { state: "rejected", rejection: "validation" }],
	["lost acknowledgement", seriesUncertain, { state: "unknown", task_id: null }],
	["throttling", seriesThrottled, { throttle: 1, task_id: null }],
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

test("a changed credential, price or request makes unused Review stale", async () => {
	const original = await review();
	const changedPrompt = { ...request.draft, prompt: "A different prompt." };
	expect(await claim(original.token, { draft: changedPrompt })).toEqual({ error: "invalid" });
	const matching = feeds;
	feeds = {};
	expect(await claim(original.token)).toMatchObject({ error: "stale" });
	feeds = matching;
	await providerStore(installation).save("poyo", "fixture-replacement", time, false, 1);
	expect(await claim(original.token)).toMatchObject({ error: "stale" });
	expect(sent).toEqual([]);
});

test.each(["ordinary-rate-only", "missing-basis"] as const)(
	"unknown %s requires the exact two consents",
	async (reason) => {
		const { poyo, poyoBasis } = feeds;
		if (!poyo || !poyoBasis) throw new Error("Expected bundled price pair.");
		const key = "kling-4.0-image:sequential-image-set";
		if (reason === "ordinary-rate-only") {
			const rates = { ...poyo.rates };
			delete rates[key];
			feeds = { ...feeds, poyo: { ...poyo, rates } };
		} else {
			const digests = { ...poyoBasis.digests };
			delete digests[key];
			feeds = { ...feeds, poyoBasis: { ...poyoBasis, digests } };
		}
		const result = await review();
		expect(result.requiresConsent).toBe(true);
		expect(result.quote.status).toBe("unknown");
		expect(await claim(result.token)).toEqual({ error: "invalid" });
		expect(await claim(result.token, { acknowledgeD4: undefined, acceptUnknown: true })).toEqual({
			error: "invalid",
		});
		expect(await claim(result.token, { acceptUnknown: true })).toHaveProperty("jobId");
		sentOnce();
	},
);

test.each([
	["provider failure", () => seriesStatus("failed"), { state: "failed" }],
	[
		"mismatched task ID",
		() => seriesStatus("finished", seriesFiles, "unrelated"),
		{ state: "waiting", pause_reason: "unknown-status" },
	],
	["status unavailable", seriesUnavailable, { state: "waiting", pause_reason: "missing-task" }],
	[
		"an extra panel",
		() => seriesStatus("finished", [...seriesFiles, seriesFiles[0]]),
		{
			state: "completed",
			save_hold: "unsupported",
			billing: '{"status":"reported","credits":"26"}',
		},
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

test.each([null, "application/octet-stream", "binary/octet-stream"])(
	"Save verifies the PNG pair when its delivery media type is %s",
	async (type) => {
		deliver = (position) => {
			const response = panelDelivery(panels[position]);
			if (type) response.headers.set("content-type", type);
			else response.headers.delete("content-type");
			return response;
		};
		const { id } = await queue();
		await refresh(id);
		expect((await studio().gallery.get(id))?.members).toHaveLength(2);
		expect(transfers).toEqual([0, 1]);
		sentOnce();
	},
);

test("a short delivery publishes panel 1 with panel 2 undelivered and distinct counts", async () => {
	status = () => seriesStatus("finished", [seriesFiles[0]]);
	const { id } = await queue();
	await refresh(id);
	expect(await studio().gallery.get(id)).toMatchObject({
		available: true,
		set: { requested: 2, delivered: 1, saved: 1 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "undelivered", reason: "undelivered" },
		],
	});
	expect(transfers).toEqual([0]);
	expect(await setFiles()).toHaveLength(1);
	sentOnce();
});

test.each(["expired", "corrupt", "oversized"] as const)(
	"D2 a transient %s second download keeps panel 1 and the next try fetches only panel 2",
	async (failure) => {
		deliver = (position) =>
			position === 0
				? panelDelivery(panels[0])
				: failure === "expired"
					? expiredDownload()
					: failure === "corrupt"
						? panelDelivery(Buffer.from("invalid PNG"))
						: new Response("too large", {
								headers: {
									"content-type": "image/png",
									"content-length": String(80 * 1024 * 1024 + 1),
								},
							});
		const { id } = await queue();
		await refresh(id);
		expect(await dbJob(id)).toMatchObject({ save_tries: 1 });
		// The verified panel waits privately for the next try; nothing publishes yet.
		expect(await setFiles()).toHaveLength(1);
		expect((await setFiles())[0]).toEndWith("-1.part");
		expect(await studio().gallery.get(id)).toBeNull();
		time += 30_000;
		studio().saves.start();
		await studio().saves.idle();
		expect(await dbJob(id)).toMatchObject({ save_tries: 2 });
		expect(transfers).toEqual([0, 1, 1]);
		deliver = (position) => panelDelivery(panels[position]);
		time += 120_000;
		studio().saves.start();
		await studio().saves.idle();
		expect(await dbJob(id)).toMatchObject({ save_tries: 0, save_attempt: null, save_due: null });
		expect(transfers).toEqual([0, 1, 1, 1]);
		expect(reads()).toHaveLength(1);
		expect(await setFiles()).toHaveLength(2);
		for (const position of setPositions) {
			const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
			try {
				expect(opened?.bytes).toEqual(panels[position - 1]);
			} finally {
				opened?.release();
			}
		}
		sentOnce();
	},
);

test("after the last try the verified panel publishes and panel 2 is unavailable", async () => {
	deliver = (position) => (position === 0 ? panelDelivery(panels[0]) : expiredDownload());
	const { id } = await queue();
	await refresh(id);
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
	expect(transfers).toEqual([0, 1, 1, 1]);
	expect(await dbJob(id)).toMatchObject({ save_tries: 0, save_hold: null, save_due: null });
	expect(await studio().gallery.get(id)).toMatchObject({
		available: true,
		set: { requested: 2, delivered: 2, saved: 1 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "unavailable", reason: "transfer" },
		],
	});
	expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved" }]);
	sentOnce();
});

test("a second panel outside the contract's PNG type is refused with its reason, and panel 1 publishes", async () => {
	const jpeg = await sharp({
		create: { width: 64, height: 64, channels: 3, background: "#000" },
	})
		.jpeg()
		.toBuffer();
	deliver = (position) => (position === 0 ? panelDelivery(panels[0]) : panelDelivery(jpeg));
	const { id } = await queue();
	await refresh(id);
	expect(transfers).toEqual([0, 1]);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 2, delivered: 2, saved: 1 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "refused", reason: "mime" },
		],
	});
	sentOnce();
});

test("a series with no saved panel shows Download failed with each position and no tile", async () => {
	deliver = () => panelDelivery(Buffer.from("not an image at all"));
	status = () =>
		seriesStatus("finished", [
			seriesFiles[0],
			{ ...seriesFiles[1], file_url: "http://93.184.216.34/insecure.png" },
		]);
	const { id } = await queue();
	await refresh(id);
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
	expect(transfers).toEqual([0, 0, 0]);
	expect(await studio().gallery.get(id)).toBeNull();
	expect(await setFiles()).toEqual([]);
	expect(JSON.parse((await dbJob(id))?.save_outcome ?? "null")).toEqual({
		requested: 2,
		delivered: 2,
		saved: 0,
		members: [
			{ position: 1, state: "unavailable", reason: "transfer" },
			{ position: 2, state: "unavailable", reason: "link" },
		],
	});
	await restart();
	expect(await studio().jobs.list()).toMatchObject([
		{
			id,
			library: "failed",
			set: {
				requested: 2,
				delivered: 2,
				saved: 0,
				members: [
					{ position: 1, state: "unavailable", reason: "transfer" },
					{ position: 2, state: "unavailable", reason: "link" },
				],
			},
		},
	]);
	sentOnce();
});

test("clean shutdown interrupts panel 2, removes the staged panel and preserves the try count", async () => {
	const { id } = await queue();
	const started = Promise.withResolvers<void>();
	secondDownload = started;
	time += 20_000;
	await studio().jobs.refresh(id);
	await started.promise;
	expect(await setFiles()).toHaveLength(1);
	await studio().close();
	active = undefined;
	expect(await dbJob(id)).toMatchObject({ save_tries: 0, save_attempt: null });
	expect(await setFiles()).toEqual([]);
	sentOnce();
});

test("Retry download after unavailable delivery reads the original task and starts both transfers", async () => {
	const { id } = await queue();
	status = () => seriesStatus("finished", []);
	await refresh(id);
	expect(await dbJob(id)).toMatchObject({ state: "completed", save_hold: "failed" });
	expect(transfers).toEqual([]);
	status = seriesStatus;
	time += 20_000;
	expect(await studio().saves.retry(id)).toBe(true);
	await studio().saves.idle();
	expect(transfers).toEqual([0, 1]);
	expect(reads()).toHaveLength(2);
	expect((await studio().gallery.get(id))?.available).toBe(true);
	sentOnce();
});

test("a damaged set's Retry download replaces it with the verified panel after the last try", async () => {
	const { id } = await queue();
	await refresh(id);
	const originalFiles = (await setFiles()).sort();
	const second = originalFiles.find((name) => name.endsWith("-2"));
	if (!second) throw new Error("Missing the saved second panel.");
	await writeFile(join(directory, second), Buffer.alloc(panels[1].length));
	const signal = new AbortController().signal;
	expect(await studio().gallery.headImage(id, signal, 2)).toBeNull();
	expect(await studio().jobs.list()).toMatchObject([
		{ id, library: "unavailable", retryable: true },
	]);

	deliver = (position) => (position === 0 ? panelDelivery(panels[0]) : expiredDownload());
	time += 20_000;
	expect(await studio().saves.retry(id)).toBe(true);
	for (const [index, delay] of [0, 30_000].entries()) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
		expect(await dbJob(id)).toMatchObject({ save_tries: index + 1, save_attempt: null });
		expect(await studio().gallery.headImage(id, signal, 2)).toBeNull();
	}
	time += 120_000;
	studio().saves.start();
	await studio().saves.idle();
	// The intact first panel carries forward; only the damaged second one is fetched again.
	expect(transfers).toEqual([0, 1, 1, 1, 1]);
	expect(reads()).toHaveLength(2);
	expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved", retryable: false }]);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 2, saved: 1 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "unavailable" },
		],
	});
	// The damaged file is retired; the intact one is kept.
	expect(await setFiles()).toEqual(originalFiles.filter((name) => name.endsWith("-1")));
	sentOnce();
});

test("Retry missing positions reads the recorded task again and fetches only the unavailable panel", async () => {
	deliver = (position) => (position === 0 ? panelDelivery(panels[0]) : expiredDownload());
	const { id } = await queue();
	await refresh(id);
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
	expect(await studio().gallery.get(id)).toMatchObject({ set: { saved: 1 } });
	expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: true }]);
	status = () => seriesStatus("finished", [...seriesFiles, seriesFiles[0]]);
	time += 20_000;
	expect(await studio().saves.retryMissing(id)).toBe(true);
	await studio().saves.idle();
	expect(await dbJob(id)).toMatchObject({ pause_reason: "unsupported-image-set" });
	status = seriesStatus;
	time += 20_000;
	await studio().jobs.refresh(id, "status");
	expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: true }]);
	expect(transfers).toEqual([0, 1, 1, 1]);
	deliver = (position) => panelDelivery(panels[position]);
	time += 20_000;
	expect(await studio().saves.retryMissing(id)).toBe(true);
	await studio().saves.idle();
	expect(transfers).toEqual([0, 1, 1, 1, 1]);
	expect(reads()).toHaveLength(4);
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 2, saved: 2 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "saved" },
		],
	});
	expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: false }]);
	for (const position of setPositions) {
		const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
		try {
			expect(opened?.bytes).toEqual(panels[position - 1]);
		} finally {
			opened?.release();
		}
	}
	sentOnce();
});

test("a Retry missing positions that fails again leaves the published revision untouched", async () => {
	deliver = (position) => (position === 0 ? panelDelivery(panels[0]) : expiredDownload());
	const { id } = await queue();
	await refresh(id);
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
	const before = (await setFiles()).sort();
	const revision = await studio().gallery.get(id);
	time += 20_000;
	expect(await studio().saves.retryMissing(id)).toBe(true);
	await studio().saves.idle();
	expect(transfers).toEqual([0, 1, 1, 1, 1]);
	expect((await setFiles()).sort()).toEqual(before);
	expect(await studio().gallery.get(id)).toEqual(revision);
	expect(await dbJob(id)).toMatchObject({ save_attempt: null, save_tries: 0 });
	sentOnce();
});
