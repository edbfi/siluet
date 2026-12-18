// Exercise the ordinary Queue and record every synthetic transport call, including DNS.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { priorMuseReview } from "../../../../../tests/fixtures/toapis-muse";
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
import { videoByteLimit } from "../../../shared/video-studio/frame-limits";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import {
	toapisVideoDescriptorFor,
	toapisVideoQueueRowFor,
} from "../../providers/toapis/video-rows";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const credential = "offline-muse";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const labels = ["Reference image 1", "Reference image 2", "Reference image 3"];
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
const poll = `GET ${endpoint}/${task.id}`;
const download = `download ${item.url}`;
const clip = () => new Response(h264Aac());

let cached: ToapisPricingFeed | undefined;
let directory: string;
let db: RuntimeInstallation;
let app: Awaited<ReturnType<typeof open>>;
let now: number;
let calls: string[];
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
			if (init.method !== "GET") throw Error("Unexpected submission");
			return status();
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
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => ({ toapis: cached }),
		},
	);
	await jobs.resume();
	saves.start();
	return {
		jobs,
		saves,
		queue,
		async close() {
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
	now = Date.parse("2026-12-18T12:00:00Z");
	calls = [];

	status = () => Response.json(task);
	media = clip;
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["muse-video","muse-video-2"]')`),
	);
	app = await open();
});
afterEach(async () => {
	await app.close();
	await rm(directory, { recursive: true, force: true });
});

const reference = "image-reference-to-video";
const job = async () => (await app.jobs.list())[0];
async function review(operation: "text-to-video" | typeof reference = reference) {
	const prior = await priorMuseReview(db, operation);
	const click = parseDerivedVideoRequest(prior.click, "submit");
	if (!click) throw Error("Prior Muse submit refused");
	return { ...prior, click };
}
async function claim(operation: "text-to-video" | typeof reference = reference, lost = false) {
	const prior = await review(operation);
	await prior.record(now, lost ? null : task.id);
	const stored = await imageJobStore(db).get(prior.id);
	if (!stored?.business_id) throw Error("Missing prior Muse job");
	expect(stored).toMatchObject({
		business_id: prior.business,
		accepted_unknown: 1,
		save_seconds: 10,
	});
	expect(stored.video_terms).toContain("disable_nsfw: false");
	expect(stored.video_terms).toContain("metadata.nsfw_check");
	expect(stored.video_terms).toContain("metadata.language");
	expect(await app.queue.submit("owner", prior.click)).toEqual({ jobId: prior.id });
	return { ...prior, stored };
}
async function refresh(id: string, value: unknown) {
	now += 15_000;
	status = () => Response.json(value);
	await app.jobs.refresh(id);
	await app.saves.idle();
	return job();
}

const edge = retimeClip(h264Aac(), 11, 2);
const sensitive = /one\.example|two\.example|pier\.png|boat\.jpg|sig=|#crop|private-echo/i;

test("A prior 2 s Muse reference claim keeps its redaction and 10 s plus 1 s Save allowance", async () => {
	using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
	media = () => new Response(edge);
	const { id, quote, stored } = await claim();
	expect(JSON.parse(stored.contract ?? "{}")).toMatchObject({
		references: 3,
		formats: { sent: null, expected: "video/mp4" },
	});
	expect(await refresh(id, task)).toMatchObject({ state: "waiting" });
	expect(
		await refresh(id, { ...task, status: "in_progress", usage: complete.usage }),
	).toMatchObject({ state: "running", billing: { status: "unknown" } });
	const completed = await refresh(id, complete);
	expect(completed).toMatchObject({
		state: "completed",
		library: "saved",
		quote,
		billing: charge,
		references: labels,
	});
	expect(await createGallery(db).list()).toMatchObject([{ jobId: id, duration: 11 }]);
	expect(JSON.stringify([stored, completed])).not.toMatch(sensitive);
	expect(calls).toEqual([poll, poll, poll, download]);
	expect(direct).not.toHaveBeenCalled();
});

const uncertain = { state: "unknown", taskId: null, canLookup: true };
test("Lost Muse replies recover only by exact business ID", async () => {
	const { id, business } = await claim(reference, true);
	expect(await job()).toMatchObject(uncertain);
	const lookup = `GET ${endpoint}/${business}`;
	const match = { ...task, client_business_id: business };
	const conflicts = [
		task,
		{ ...match, client_business_id: "other" },
		{ ...match, model: "muse-video-2" },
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
		error: { message: "Images exceed 11 MiB combined: https://one.example.org" },
	});
	expect(failed).toMatchObject({ state: "failed", taskId: task.id });
	expect(JSON.stringify(failed)).not.toMatch(sensitive);
	expect(calls).toEqual([...Array(conflicts.length + 1).fill(lookup), poll, poll]);
});

test("Muse never looks up under another revision", async () => {
	const { id, click } = await claim(reference, true);
	expect(await job()).toMatchObject(uncertain);
	expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
	now += 15_000;
	await app.jobs.lookup(id);

	expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(calls).toEqual([]);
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
	expect(calls).toEqual([poll]);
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
	expect(calls).toEqual([poll, ...attempts, ...attempts, ...attempts]);
	media = (url) => (url.href === item.fallback_url ? clip() : new Response(null, { status: 404 }));
	expect(await app.saves.retry(id)).toBe(true);
	await app.saves.idle();
	expect(await job()).toMatchObject({ library: "saved", taskId: task.id, billing: charge });
	expect(calls).toEqual([poll, ...attempts, ...attempts, ...attempts, poll, ...attempts]);
});

test("Muse replays a lost reply after restart and re-pin using the stored claim", async () => {
	const { id, click, stored, business } = await claim(reference, true);
	expect(await job()).toMatchObject(uncertain);
	await app.close();
	db = await openRuntimeInstallation(directory);
	app = await open();
	const repinned = app.queue;
	expect(await repinned.review("owner", click)).toEqual({ error: "invalid" });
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
	expect(calls).toEqual([`GET ${endpoint}/${business}`, poll, download]);
});

for (const operation of ["text-to-video", reference] as const) {
	test(`ToAPIs ${operation} cannot submit either Muse ID with fresh listings, cached rates and old consent`, async () => {
		const model = task.model;
		cached = decodeToapisPricingFeed(
			toapisFeed({
				...toapisSnapshot,
				observedAt: "2026-12-18T11:00:00Z",
				models: {
					...toapisSnapshot.models,
					[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
				},
				rates: [...toapisSnapshot.rates, { model, tier: { resolution: "720p" }, usd: "5" }],
			}),
		);
		if (!cached) throw Error("Invalid Muse Video feed fixture");

		const { click, request } = await review(operation);
		for (const model of [task.model, "muse-video-2"]) {
			const operationKey = { ...click.key, model };
			const draft = { ...request.draft, model };
			expect(toapisVideoDescriptorFor(operationKey)).toBeUndefined();
			expect(toapisVideoQueueRowFor(operationKey)).toBeUndefined();
			expect(derivedVideoRows.row(operationKey)).toBeUndefined();
			const input = parseDerivedVideoRequest({ ...request, operationKey, draft });
			if (input) expect(await app.queue.review("owner", input)).toEqual({ error: "invalid" });
		}
		expect(await app.queue.submit("owner", click)).toEqual({ error: "stale" });
		expect(
			await app.queue.submit("owner", { ...click, key: { ...click.key, model: "muse-video-2" } }),
		).toEqual({ error: "invalid" });
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
	});
	test(`Unlisted Muse ${operation} replays, retains links and settles once after restart`, async () => {
		const { click, id, quote } = await claim(operation);
		await db.use((tx) => tx.run(sql`UPDATE provider_inventory SET models='["muse-video-2"]'`));
		await app.close();
		db = await openRuntimeInstallation(directory);
		app = await open();
		expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await app.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(
			await app.queue.submit("owner", { ...click, draft: { ...click.draft, prompt: "changed" } }),
		).toEqual({ error: "invalid" });
		const link = (role: "primary" | "alternate") =>
			db.use((conn) =>
				conn.transaction((tx) =>
					resultLinkStore(db, () => now).disclose(tx, id, { position: 1, role }),
				),
			);
		expect(await refresh(id, { ...complete, model: "muse-video-2" })).toMatchObject({
			state: "waiting",
			tracking: "paused",
			billing: { status: "unknown" },
		});
		expect(await link("primary")).toBeNull();
		expect(await refresh(id, { ...complete, billing: { status: "pending" } })).toMatchObject({
			library: "saved",
			quote,
			billing: { status: "pending" },
		});
		expect((await link("primary"))?.url).toBe(item.url);
		expect((await link("alternate"))?.url).toBe(item.fallback_url);
		await app.close();
		db = await openRuntimeInstallation(directory);
		app = await open();
		const refund = operation === reference;
		expect(
			await refresh(
				id,
				refund
					? { ...complete, billing: { status: "refunded", credits: "0", cost_usd: "0" } }
					: complete,
			),
		).toMatchObject({
			library: "saved",
			quote,
			billing: refund ? { status: "refunded", credits: "0", usd: "0" } : charge,
		});
		expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(calls).toEqual([poll, poll, download, poll]);
	});
}
test("Muse signs every reference slot including its query and fragment", async () => {
	const { click } = await review();
	const { draft } = click;

	const [a, b, repeated] = draft.references ?? [];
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
	expect(calls).toEqual([poll]);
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
	expect(calls).toEqual([poll, download]);
});
