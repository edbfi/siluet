// Exercise the ordinary Queue and record every synthetic transport call, including DNS.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	decodeToapisPricingFeed,
	type ToapisPricingFeed,
} from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { videoByteLimit } from "../../../shared/video-studio/frame-limits";
import { imageJobStore } from "../../db/image-job-store";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { errorGuide } from "../../providers/toapis/error-guide";
import { museCandidates } from "../../providers/toapis/video/muse";
import videoInventory from "../../providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../providers/toapis/video-status-guide";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { loadRunAgain } from "../prompts/run-again";
import { createPromptStore } from "../prompts/store";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

const credential = "offline-muse";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const [text, reference] = museCandidates;
const first = "https://first.example.org/pier.png?sig=X%2b+Y#crop";
const second = "https://second.example.org/boat.jpg?Sig=%2F";
const links = [first, second, first];
const labels = ["Reference image 1", "Reference image 2", "Reference image 3"];
const prompt = "Moonlight on the lake";
const task = { object: "generation.task", model: "muse-video", id: "tsk_muse", status: "queued" };
const item = {
	url: "https://93.184.216.34/clip.mp4?sig=private",
	fallback_url: "https://93.184.216.34/fallback.mp4",
	format: "MP4",
};
const complete = {
	...task,
	status: "completed",
	result: { type: "video", data: [item] },
	billing: { status: "settled", credits: "5", cost_usd: "0.025" },
	usage: { output_seconds: 2 },
};
const charge = { status: "settled", credits: "5", usd: "0.025" };
const post = `POST ${endpoint}`;
const poll = `GET ${endpoint}/${task.id}`;
const download = `download ${item.url}`;
const clip = () => new Response(h264Aac());
const stale = "a".repeat(64);

let cached: ToapisPricingFeed | undefined;
let directory: string;
let db: RuntimeInstallation;
let app: Awaited<ReturnType<typeof open>>;
let now: number;
let calls: string[];
let posts: Record<string, unknown>[];
let submit: () => Response;
let status: () => Response;
let media: (url: URL) => Response;

async function open() {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			calls.push(`${init.method} ${url}`);
			const headers = new Headers(init.headers);
			if (headers.get("authorization") !== `Bearer ${credential}`)
				return new Response(null, { status: 401 });
			if (init.method !== "POST") return status();
			if (headers.get("content-type") !== "application/json")
				return new Response(null, { status: 415 });
			posts.push(JSON.parse(String(init.body)));
			return submit();
		},
		onDelivery: (id, delivery) => saves.deliver(id, delivery),
	});
	const saves = createAutoSave(db, {
		now: () => now,
		readability: store.jobReadability,
		readForSave: jobs.readForSave,
		transport: {
			resolve: async (host) => {
				calls.push(`DNS ${host}`);
				throw new Error("Unexpected DNS");
			},
			request: async (url) => {
				calls.push(`download ${url.href}`);
				return media(url);
			},
		},
	});
	const prompts = createPromptStore(db, { now: () => now });
	const queueFor = (rows = derivedVideoRows, wording?: DerivedVideoOptions["wording"]) =>
		createDerivedVideoQueue(db, createVideoAccess(db, store), jobs.dispatchVideo, {
			rows,
			wording,
			now: () => now,
			feeds: async () => ({ toapis: cached }),
			prompts: promptClaims(createClaimAdmission(), prompts),
		});
	await jobs.resume();
	saves.start();
	return {
		jobs,
		saves,
		prompts,
		queueFor,
		queue: await queueFor(),
		async close() {
			await prompts.close();
			await jobs.close();
			await saves.close();
			await db.close();
		},
	};
}

beforeEach(async () => {
	cached = undefined;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-13T12:00:00Z");
	calls = [];
	posts = [];
	submit = () => Response.json(task);
	status = () => Response.json(task);
	media = clip;
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["muse-video"]')`),
	);
	app = await open();
});
afterEach(async () => {
	await app.close();
	await rm(directory, { recursive: true, force: true });
});

async function review(row = reference) {
	const draft = createDerivedVideoDraft(
		row,
		` ${prompt} `,
		undefined,
		links.map((link) => ` ${link} `),
	);
	const request = {
		operationKey: row.key,
		draft: { ...draft, options: { ...draft.options, duration: 2 } },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const input = parseDerivedVideoRequest(request);
	if (!input) throw new Error("Invalid draft");
	const reviewed = await app.queue.review("owner", input);
	if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
	expect(reviewed).toMatchObject({
		access: { state: "listed" },
		blockers: [],
		quote: { status: "unknown", reason: "unsupported-model", maxAttempts: 1 },
		requiresConsent: true,
		acceptUnknown: false,
	});
	const click = parseDerivedVideoRequest(
		{ ...request, token: reviewed.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Invalid submit");
	return { reviewed, click, request };
}

const job = async () => (await app.jobs.list())[0];

async function claim(row = reference) {
	const { click, reviewed } = await review(row);
	const result = await app.queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const id = result.jobId;
	const stored = await imageJobStore(db).get(id);
	if (!stored?.business_id) throw new Error("Missing business ID");
	expect(stored.business_id).toBe(`siluet-${id}`);
	expect(posts).toEqual([
		{
			model: "muse-video",
			prompt,
			duration: 2,
			aspect_ratio: "16:9",
			resolution: "720p",
			n: 1,
			disable_nsfw: false,
			client_business_id: stored.business_id,
			...(row === reference && { image_urls: links }),
		},
	]);
	return { id, click, reviewed, stored, business: stored.business_id };
}

async function refresh(id: string, value: unknown) {
	now += 15_000;
	status = () => Response.json(value);
	await app.jobs.refresh(id);
	await app.saves.idle();
	return job();
}

const edge = retimeClip(h264Aac(), 11, 2);
const sensitive = /first\.example|second\.example|pier\.png|boat\.jpg|sig=|#crop|private-echo/i;

test("Muse sends ordered reference links once and saves 10 s plus 1 s on a 2 s claim", async () => {
	using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
	media = () => new Response(edge);
	const { id, reviewed, stored } = await claim();
	const { references, ...redacted } = reviewed;
	expect(references).toEqual(labels.map((label, i) => `${label} · ${new URL(links[i]).hostname}`));
	expect(reviewed.preview).toHaveProperty(
		"image_urls",
		labels.map((label) => `[${label} URL hidden]`),
	);
	expect(stored).toMatchObject({ task_id: task.id, save_seconds: 10, accepted_unknown: 1 });
	expect(JSON.parse(stored.contract ?? "{}")).toMatchObject({
		operationKey: reference.key,
		rowDigest: reference.contract,
		references: 3,
		formats: { sent: null, expected: "video/mp4" },
	});
	expect(JSON.parse(stored.video_terms ?? "[]")).toEqual(
		expect.arrayContaining([
			reviewed.wording.samePath,
			...reviewed.wording.d4,
			...(reviewed.wording.references ?? []),
			reviewed.wording.routing,
			reviewed.wording.framing,
			reviewed.wording.save,
			reviewed.wording.price,
		]),
	);
	expect(await refresh(id, task)).toMatchObject({ state: "waiting" });
	expect(
		await refresh(id, { ...task, status: "in_progress", usage: complete.usage }),
	).toMatchObject({ state: "running", billing: { status: "unknown" } });
	const completed = await refresh(id, complete);
	expect(completed).toMatchObject({
		state: "completed",
		library: "saved",
		quote: reviewed.quote,
		billing: charge,
		references: labels,
	});
	expect(await createGallery(db).list()).toMatchObject([{ jobId: id, duration: 11 }]);
	expect(JSON.stringify([redacted, stored, completed])).not.toMatch(sensitive);
	expect(calls).toEqual([post, poll, poll, poll, download]);
	expect(direct).not.toHaveBeenCalled();
});

const privateAssets = {
	error: {
		code: "invalid_private_assets",
		type: "invalid_request_error",
		message: `private-echo ${first}`,
	},
};

test("Muse confirms a clean HTTP 400 reference refusal and keeps links out of logs, history and Run again", async () => {
	using errors = spyOn(console, "error");
	using warnings = spyOn(console, "warn");
	using logs = spyOn(console, "log");
	await db.use((tx) => writePromptStorageIn(tx, true));
	submit = () => Response.json(privateAssets, { status: 400 });
	const { id, click, stored } = await claim();
	const rejected = await job();
	expect(rejected).toMatchObject({ state: "rejected", retryable: false, canLookup: false });
	expect(rejected.message).toContain("reference image");
	const again = await loadRunAgain(app, "video", new URLSearchParams({ from: id }));
	expect(again).toMatchObject({ prompt, draft: { operation: reference.key.operation } });
	const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
	expect(JSON.stringify([stored, rejected, again, messages])).not.toMatch(sensitive);
	expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(calls).toEqual([post]);
});

const uncertain = { state: "unknown", taskId: null, canLookup: true };

test("Muse treats HTTP 400 with a task as uncertain and recovers only by exact business ID", async () => {
	submit = () => Response.json({ ...privateAssets, ...task }, { status: 400 });
	const { id, business } = await claim();
	expect(await job()).toMatchObject(uncertain);
	const lookup = `GET ${endpoint}/${business}`;
	const match = { ...task, client_business_id: business };
	const conflicts = [
		task,
		{ ...match, client_business_id: "other" },
		{ ...match, model: "other" },
		{ ...match, task_id: "other" },
		{ ...match, object: "video" },
	];
	for (const conflict of conflicts) {
		now += 15_000;
		status = () => Response.json(conflict);
		await app.jobs.lookup(id);
		expect(await job()).toMatchObject(uncertain);
	}
	now += 15_000;
	status = () => Response.json(match);
	await app.jobs.lookup(id);
	expect(await job()).toMatchObject({ state: "waiting", taskId: task.id });
	expect(await refresh(id, { ...complete, id: "other" })).toMatchObject({
		state: "waiting",
		tracking: "paused",
		taskId: task.id,
	});
	const failed = await refresh(id, {
		...task,
		status: "failed",
		error: { message: `Images exceed 11 MiB combined: ${first}` },
	});
	expect(failed).toMatchObject({ state: "failed", taskId: task.id });
	expect(JSON.stringify(failed)).not.toMatch(sensitive);
	expect(calls).toEqual([post, ...Array(conflicts.length + 1).fill(lookup), poll, poll]);
});

test.each([
	["video acknowledgement", { ...task, object: "video" }],
	["wrong model", { ...task, model: "other" }],
	["bad id", { ...task, id: "" }],
	["conflicting task ID", { ...task, task_id: "other" }],
] as const)("Muse holds a %s as uncertain", async (_, reply) => {
	submit = () => Response.json(reply);
	await claim();
	expect(await job()).toMatchObject(uncertain);
	expect(calls).toEqual([post]);
});

test("Muse holds a conflicting business ID and never looks up under another revision", async () => {
	submit = () => Response.json({ ...task, client_business_id: "other" });
	const { id } = await claim();
	expect(await job()).toMatchObject(uncertain);
	expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
	now += 15_000;
	await app.jobs.lookup(id);
	expect(calls).toEqual([post]);
});

test("Muse honors submit throttling without another POST", async () => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" } },
		);
	await claim();
	expect(await job()).toMatchObject({ throttled: true, submitAfter: now + 30_000 });
	const next = await review();
	expect(await app.queue.submit("owner", next.click)).toMatchObject({
		error: "cooldown",
		until: now + 30_000,
	});
	expect(calls).toEqual([post]);
});

test("Muse preserves billing on expiry without downloading", async () => {
	const { id } = await claim();
	expect(await refresh(id, { ...complete, expires_at: now / 1000 - 1 })).toMatchObject({
		state: "completed",
		library: "expired",
		billing: charge,
		retryable: false,
	});
	expect(await app.saves.retry(id)).toBe(false);
	expect(calls).toEqual([post, poll]);
});

test("Muse retains the charge after failed downloads and saves from the fallback on retry", async () => {
	media = () => new Response(null, { status: 404 });
	const { id } = await claim();
	const { format: _, ...unlabelled } = item;
	await refresh(id, { ...complete, result: { type: "video", data: [unlabelled] } });
	for (const delay of saveBackoff) {
		now += delay;
		app.saves.recheck();
		await app.saves.idle();
	}
	expect(await job()).toMatchObject({ library: "failed", retryable: true, billing: charge });
	const attempts = [download, `download ${item.fallback_url}`];
	expect(calls).toEqual([post, poll, ...attempts, ...attempts, ...attempts]);
	media = (url) => (url.href === item.fallback_url ? clip() : new Response(null, { status: 404 }));
	expect(await app.saves.retry(id)).toBe(true);
	await app.saves.idle();
	expect(await job()).toMatchObject({ library: "saved", taskId: task.id, billing: charge });
	expect(calls).toEqual([post, poll, ...attempts, ...attempts, ...attempts, poll, ...attempts]);
});

const evidenceBlocker = "Muse Video requires current evidence for this operation.";

test("Muse Review identifies both held modes when a reviewed source changes", async () => {
	const generation = videoInventory.text.find((item) => item.model === text.key.model);
	if (!generation?.sha256) throw new Error("Missing generation page");
	const pins: [{ sha256: string }, string][] = [
		[sources.pages.catalog, "model catalog"],
		[generation, "generation page"],
		[videoStatusGuide, "video status guide"],
		[errorGuide, "error guide"],
	];
	for (const row of museCandidates) {
		const { click } = await review(row);
		for (const [pin, source] of pins) {
			const previous = pin.sha256;
			try {
				pin.sha256 = stale;
				const held = await app.queue.review("owner", click);
				expect(held).toMatchObject({ blockers: [expect.stringContaining(source)] });
				expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
				if (!("token" in held)) throw new Error(JSON.stringify(held));
				expect(await app.queue.submit("owner", { ...click, token: held.token })).toMatchObject({
					error: "stale",
				});
			} finally {
				pin.sha256 = previous;
			}
		}
	}
	expect(calls).toEqual([]);
	expect(await imageJobStore(db).list()).toEqual([]);
});

test("Muse replays a lost reply after restart and re-pin using the stored claim", async () => {
	submit = () => new Response(null, { status: 502 });
	const { id, click, stored, business } = await claim();
	expect(await job()).toMatchObject(uncertain);
	await app.close();
	db = await openRuntimeInstallation(directory);
	app = await open();
	const repinned = await app.queueFor({
		...derivedVideoRows,
		row: () => ({ ...reference, page: { ...reference.page, sha256: stale } }),
	});
	expect(await repinned.review("owner", click)).toMatchObject({ blockers: [evidenceBlocker] });
	expect(await repinned.submit("owner", click)).toEqual({ jobId: id });
	expect(await repinned.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	now += 15_000;
	status = () => Response.json({ ...task, client_business_id: business });
	await app.jobs.lookup(id);
	const result = { type: "video", data: [{ ...item, format: null }] };
	expect(await refresh(id, { ...complete, result })).toMatchObject({ library: "saved" });
	expect(await imageJobStore(db).get(id)).toMatchObject({
		video_terms: stored.video_terms,
		contract: stored.contract,
		save_seconds: 10,
		task_id: task.id,
	});
	expect(calls).toEqual([post, `GET ${endpoint}/${business}`, poll, download]);
});

test("Muse text omits all references and cannot confirm a media refusal", async () => {
	submit = () => Response.json(privateAssets, { status: 400 });
	const { reviewed, stored } = await claim(text);
	expect(reviewed).not.toHaveProperty("references");
	expect(reviewed.preview).not.toHaveProperty("image_urls");
	expect(JSON.parse(stored.contract ?? "{}")).not.toHaveProperty("references");
	expect(await job()).toMatchObject(uncertain);
	expect(calls).toEqual([post]);
});

for (const row of museCandidates) {
	test(`Muse ${row.key.operation} signs both omissions and rejects moderation and language overrides`, async () => {
		const { request, click, reviewed } = await review(row);
		expect(reviewed.wording.routing).toBe(
			"Siluet omits the separate moderation option (metadata.nsfw_check) and error language (metadata.language). ToAPIs does not state their defaults.",
		);
		const revised = await app.queueFor(derivedVideoRows, (row, body) => ({
			...derivedVideoWording(row, body),
			routing: undefined,
		}));
		expect(await revised.submit("owner", click)).toMatchObject({ error: "stale" });
		for (const metadata of [
			{ nsfw_check: true },
			{ nsfw_check: false },
			{ language: "en" },
			{ language: "zh" },
		]) {
			const [[name, value]] = Object.entries(metadata);
			for (const edit of [metadata, { [`metadata.${name}`]: value }, { metadata }]) {
				const options = { ...request.draft.options, ...edit };
				const changed = { ...request, draft: { ...request.draft, options } };
				const input = parseDerivedVideoRequest(changed);
				if (input) expect(await app.queue.review("owner", input)).toEqual({ error: "invalid" });
				const submit = parseDerivedVideoRequest(
					{ ...changed, token: click.token, acceptUnknown: true },
					"submit",
				);
				if (submit) expect(await app.queue.submit("owner", submit)).toEqual({ error: "invalid" });
			}
		}
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).list()).toEqual([]);
	});
	test(`Muse ${row.key.operation} needs unknown-price consent even when a cached feed lists a rate`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		const { model } = row.key;
		cached = decodeToapisPricingFeed(
			toapisFeed({
				...toapisSnapshot,
				observedAt: "2026-12-13T11:00:00Z",
				models: {
					...toapisSnapshot.models,
					[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
				},
				rates: [...toapisSnapshot.rates, { model, tier: { resolution: "720p" }, usd: "5" }],
			}),
		);
		if (!cached) throw Error("Invalid Muse Video feed fixture");
		const { click } = await review(row);
		expect(await app.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
		expect(direct).not.toHaveBeenCalled();
	});
}

test("Muse signs every reference slot including its query and fragment", async () => {
	const { click, request } = await review();
	const { draft } = click;
	const [a, b, repeated] = request.draft.references ?? [];
	for (const references of [
		[b, a, repeated],
		[a, b],
		[a, b.replace("%2F", "%2f"), repeated],
		[a, b, repeated.replace("#crop", "#other")],
	]) {
		expect(await app.queue.submit("owner", { ...click, draft: { ...draft, references } })).toEqual({
			error: "invalid",
		});
	}
	for (const references of [[], Array(10).fill(first), [{ url: first }]]) {
		expect(parseDerivedVideoRequest({ ...request, draft: { ...draft, references } })).toBeNull();
	}
	for (const change of [
		{ references: [first.replace("https:", "http:")] },
		...[1, 11, 2.1, "2"].map((duration) => ({ options: { ...draft.options, duration } })),
		{ options: { ...draft.options, aspect_ratio: "21:9" } },
		{ options: { ...draft.options, resolution: "1080p" } },
	]) {
		expect(await app.queue.review("owner", { ...click, draft: { ...draft, ...change } })).toEqual({
			error: "invalid",
		});
	}
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test("Muse cannot claim with a fresh listing from the legacy origin", async () => {
	const { click } = await review();
	await db.use((tx) =>
		tx.run(sql`UPDATE provider_inventory SET origin='https://toapis.com' WHERE scope='video'`),
	);
	expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test("Muse closes the claim if its descriptor changes during validation", async () => {
	const { click } = await review();
	let current = true;
	const changed = await app.queueFor({
		...derivedVideoRows,
		row: (key) => {
			const selected = current ? derivedVideoRows.row(key) : undefined;
			current = false;
			return selected;
		},
	});
	expect(await changed.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test("Muse refuses a new claim after a pin, disclosure, listing or credential changes", async () => {
	const { click } = await review();
	const changed = await app.queueFor({
		...derivedVideoRows,
		row: () => ({ ...reference, catalog: stale }),
	});
	expect(await changed.submit("owner", click)).toEqual({ error: "stale" });
	const revised = await app.queueFor(derivedVideoRows, (row, body) => ({
		...derivedVideoWording(row, body),
		references: ["Revised combined image limit."],
	}));
	expect(await revised.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { acceptUnknown: false },
	});
	now += inventoryFreshMs;
	expect(await app.queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" } },
	});
	now -= inventoryFreshMs;
	expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
	expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test.each([
	["no results", { type: "video", data: [] }],
	["two valid items", { type: "video", data: [item, item] }],
	["a malformed second item", { type: "video", data: [item, null] }],
	["a missing result type", { data: [item] }],
	["only a fallback URL", { type: "video", data: [{ fallback_url: item.fallback_url }] }],
	["MOV", { type: "video", data: [{ ...item, format: "mov" }] }],
	["a padded format", { type: "video", data: [{ ...item, format: " mp4" }] }],
	["a non-string format", { type: "video", data: [{ ...item, format: ["mp4"] }] }],
] as const)("Muse holds %s before download without losing reported billing", async (_, result) => {
	const { id } = await claim();
	expect(await refresh(id, { ...complete, result })).toMatchObject({
		state: "completed",
		library: "unsupported",
		retryable: false,
		billing: charge,
	});
	expect(await app.saves.retry(id)).toBe(false);
	expect(calls).toEqual([post, poll]);
});

// Extend the presented video edit by one movie tick, within mvhd rounding.
const edit = "moov/trak#0/edts/elst";
test.each([
	[
		"one tick past 11 s",
		() => new Response(setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1)),
	],
	[
		"one byte over the transfer limit",
		() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
	],
] as const)("Muse Save holds a clip %s with billing intact", async (_, response) => {
	media = response;
	const { id } = await claim();
	expect(await refresh(id, complete)).toMatchObject({
		state: "completed",
		library: "unsupported",
		retryable: false,
		billing: charge,
	});
	expect(await createGallery(db).list()).toEqual([]);
	expect(calls).toEqual([post, poll, download]);
});
