// Exercise the ordinary Queue and record every synthetic transport call, including DNS.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { errorGuide } from "../../providers/toapis/error-guide";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import inventory from "../../providers/toapis/video-rows-inventory.json";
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

const credential = "offline-magi";
const endpoint = "https://api.toapis.com/v1/videos/generations";

const first = "https://first.example.org/pier.png?sig=X%2b+Y#crop";
const second = "https://second.example.org/boat.jpg?Sig=%2F";

const prompt = "Moonlight on the lake";
const task = { object: "generation.task", model: "magi-2", id: "tsk_magi", status: "queued" };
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
	const queueFor = (
		rows = derivedVideoRows,
		wording?: DerivedVideoOptions["wording"],
		feeds: DerivedVideoOptions["feeds"] = async () => ({}),
	) =>
		createDerivedVideoQueue(db, createVideoAccess(db, store), jobs.dispatchVideo, {
			rows,
			wording,
			now: () => now,
			feeds,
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
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse("2026-12-14T12:00:00Z");
	calls = [];
	posts = [];
	submit = () => Response.json(task);
	status = () => Response.json(task);
	media = clip;
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["magi-2"]')`),
	);
	app = await open();
});
afterEach(async () => {
	await app.close();
	await rm(directory, { recursive: true, force: true });
});

const job = async () => (await app.jobs.list())[0];

async function refresh(id: string, value: unknown) {
	now += 15_000;
	status = () => Response.json(value);
	await app.jobs.refresh(id);
	await app.saves.idle();
	return job();
}

const sensitive = /first\.example|second\.example|pier\.png|boat\.jpg|sig=|#crop|private-echo/i;
const uncertain = { state: "unknown", taskId: null, canLookup: true };
for (const [operation, frames] of [
	["text-to-video", []],
	["first-frame-to-video", [first]],
	["first-and-last-frame-to-video", [first, second]],
] as const) {
	const key = {
		provider: "toapis",
		model: "magi-2",
		route: "POST /v1/videos/generations",
		operation,
	} as const;
	const guided = frames.length > 0;
	const options = { duration: 4, aspect_ratio: "16:9", generate_audio: false, seed: 0 };
	const body = (aspect_ratio: string) => ({
		model: "magi-2",
		prompt,
		...options,
		aspect_ratio,
		resolution: "1080p",
		video_generation_mode: guided ? "first_frame_image_to_video" : "text_to_video",
		...(guided && { image_urls: [first] }),
		...(frames.length === 2 && { last_frame_url: second }),
	});
	async function review(aspect_ratio = "16:9") {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw Error("Missing MAGI-2 row");
		const draft = createDerivedVideoDraft(
			row,
			` ${prompt} `,
			frames.map((url) => ` ${url} `),
		);
		const request = {
			operationKey: key,
			draft: { ...draft, options: { ...options, aspect_ratio } },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const parsed = parseDerivedVideoRequest(request);
		if (!parsed) throw Error("Invalid MAGI draft");
		const reviewed = await app.queue.review("owner", parsed);
		if (!("token" in reviewed)) throw Error(JSON.stringify(reviewed));
		expect(reviewed).toMatchObject({
			access: { state: "listed" },
			blockers: [],
			quote: { status: "unknown", reason: "unsupported-model", maxAttempts: 1 },
			requiresConsent: true,
			requiresAcknowledgement: true,
			acceptUnknown: false,
		});
		expect(reviewed.frames).toEqual(
			["Starting frame · first.example.org", "Ending frame · second.example.org"].slice(
				0,
				frames.length,
			),
		);
		expect(reviewed.wording.selection).toBe(`Selected output · 1080p · ${aspect_ratio}`);
		expect(reviewed.wording.framing).not.toMatch(/×|dimensions|unknown/i);
		expect(reviewed.wording.framing?.includes("Match the starting frame")).toBe(guided);
		expect(reviewed.preview).toEqual({
			...body(aspect_ratio),
			...(guided && { image_urls: ["[Starting frame URL hidden]"] }),
			...(frames.length === 2 && { last_frame_url: "[Ending frame URL hidden]" }),
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		const click = parseDerivedVideoRequest(
			{ ...request, token: reviewed.token, acceptUnknown: true, acknowledgeD4: true },
			"submit",
		);
		if (!click) throw Error("Invalid MAGI click");
		return { row, reviewed, click };
	}
	async function claim(aspect_ratio = "16:9") {
		const { click, reviewed, row } = await review(aspect_ratio);
		const result = await app.queue.submit("owner", click);
		if (!("jobId" in result)) throw Error(JSON.stringify(result));
		const id = result.jobId;
		const stored = await imageJobStore(db).get(id);
		const business = `siluet-${id}`;
		expect(stored).toMatchObject({ business_id: business, save_seconds: 30, accepted_unknown: 1 });
		expect(posts).toEqual([{ ...body(aspect_ratio), client_business_id: business }]);
		expect(JSON.parse(stored?.contract ?? "{}")).toMatchObject({
			operationKey: key,
			rowDigest: row.contract,
			...(guided && { frames: ["start", "end"].slice(0, frames.length) }),
		});
		expect(JSON.stringify(stored)).not.toMatch(sensitive);
		expect(JSON.parse(stored?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				reviewed.wording.routing,
				reviewed.wording.framing,
				...reviewed.wording.d4,
				reviewed.wording.output,
				reviewed.wording.save,
				reviewed.wording.price,
			]),
		);
		return { click, id, business, stored, row };
	}

	if (!guided)
		test(`MAGI-2 ${operation} rechecks evidence when signing Review after the price read`, async () => {
			const { click } = await review();
			const pin = sources.pages.catalog;
			const previous = pin.sha256;
			const queue = await app.queueFor(derivedVideoRows, undefined, async () => {
				pin.sha256 = stale;
				return {};
			});
			try {
				expect(await queue.review("owner", click)).toMatchObject({
					blockers: [expect.stringContaining("model catalog")],
				});
				expect(calls).toEqual([]);
			} finally {
				pin.sha256 = previous;
			}
		});

	test(`MAGI-2 ${operation} explains each re-pin in Review and refuses new claims`, async () => {
		const { click } = await review();
		const generation = inventory.text.find((entry) => entry.model === key.model);
		if (!generation?.sha256) throw Error("Missing MAGI-2 page");
		const pins: [{ sha256: string }, string][] = [
			[generation, "generation page"],
			[sources.pages.catalog, "model catalog"],
			[videoStatusGuide, "video status guide"],
			[errorGuide, "errors guide"],
		];
		for (const [pin, source] of pins) {
			const previous = pin.sha256;
			try {
				pin.sha256 = stale;
				expect(await app.queue.review("owner", click)).toMatchObject({
					blockers: [`Queue is blocked for MAGI-2 until Siluet reviews the ToAPIs ${source}.`],
				});
				expect(await app.queue.submit("owner", click)).toEqual({ error: "stale" });
			} finally {
				pin.sha256 = previous;
			}
		}
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
	});

	test(`MAGI-2 ${operation} refuses changed consent, media, origin, listing and pins before transfer`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(Error("Unexpected network"));
		const { click, row } = await review();
		const multimodal = "multimodal-reference-to-video";
		const unsupported = {
			...click,
			key: { ...key, operation: multimodal },
			draft: { ...click.draft, operation: multimodal },
		} as const;
		expect(await app.queue.review("owner", unsupported)).toEqual({ error: "invalid" });
		expect(await app.queue.submit("owner", unsupported)).toEqual({ error: "invalid" });
		for (const change of [{ acceptUnknown: false }, { acknowledgeD4: false }]) {
			expect(await app.queue.submit("owner", { ...click, ...change })).toEqual({
				error: "invalid",
			});
		}
		for (const links of [[second, first], [`${first}x`], [first, `${second}x`]]) {
			expect(
				await app.queue.submit("owner", { ...click, draft: { ...click.draft, frames: links } }),
			).toEqual({ error: "invalid" });
		}
		for (const change of [
			{ prompt: "  " },
			{ options: { ...options, aspect_ratio: "21:9" } },
			{ frames: [] },
			{ frames: [first, ` ${first} `] },
			{ frames: [first, second, first] },
		]) {
			const invalid = { ...click, draft: { ...click.draft, ...change } };
			expect(await app.queue.review("owner", invalid)).toEqual({ error: "invalid" });
			expect(await app.queue.submit("owner", invalid)).toEqual({ error: "invalid" });
		}
		const changedRatio = {
			...click,
			draft: { ...click.draft, options: { ...options, aspect_ratio: "4:3" } },
		};
		expect(await app.queue.submit("owner", changedRatio)).toEqual({ error: "invalid" });
		const changedTerms = await app.queueFor(derivedVideoRows, (...args) => ({
			...derivedVideoWording(...args),
			routing: "Changed routing",
		}));
		expect(await changedTerms.submit("owner", click)).toMatchObject({ error: "stale" });
		const forged = await app.queueFor(derivedVideoRows, (...args) => ({
			...derivedVideoWording(...args),
			d4: ["I accept."],
		}));
		expect(await forged.review("owner", click)).toEqual({ error: "invalid" });
		expect(await forged.submit("owner", click)).toEqual({ error: "invalid" });
		const held = await app.queueFor({
			...derivedVideoRows,
			row: () => ({ ...row, countNote: null }),
		});
		expect(await held.review("owner", click)).toMatchObject({
			blockers: [expect.stringContaining("MAGI-2")],
		});
		expect(await held.submit("owner", click)).toEqual({ error: "stale" });
		let available = true;
		const withdrawn = await app.queueFor({
			...derivedVideoRows,
			row: () => {
				const current = available;
				available = false;
				return current ? row : undefined;
			},
		});
		expect(await withdrawn.submit("owner", click)).toMatchObject({ error: "stale" });
		now += inventoryFreshMs;
		expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		now -= inventoryFreshMs;
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET origin='https://toapis.com',models='["magi-2"]' WHERE scope='video'`,
			),
		);
		expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(direct).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});
	test.each(["16:9", "4:3", "1:1", "3:4", "9:16"])(
		`MAGI-2 ${operation} at %s submits exactly once without retaining private links`,
		async (ratio) => {
			using direct = spyOn(globalThis, "fetch").mockRejectedValue(Error("Unexpected network"));
			await claim(ratio);
			expect(direct).not.toHaveBeenCalled();
			expect(calls).toEqual([post]);
		},
	);
	test(`MAGI-2 ${operation} saves and replays without restoring private links`, async () => {
		await db.use((c) => writePromptStorageIn(c, true));
		const { id, click } = await claim();
		expect(await refresh(id, complete)).toMatchObject({
			state: "completed",
			library: "saved",
			billing: charge,
		});
		expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
		const again = await app.prompts.prefill(id);
		expect(again.value).toMatchObject({ prompt });
		expect(JSON.stringify([again, await job()])).not.toMatch(sensitive);
		expect(calls).toEqual([post, poll, download]);
	});
	test(`MAGI-2 ${operation} keeps links and error echoes out of Run again`, async () => {
		await db.use((c) => writePromptStorageIn(c, true));
		submit = () =>
			Response.json(
				{ error: { code: guided ? "invalid_private_assets" : "invalid_request", message: first } },
				{ status: 400 },
			);
		const { id } = await claim();
		if (guided) {
			const rejected = await job();
			expect(rejected.state).toBe("rejected");
			expect(rejected.message).toContain("JPEG, PNG or WebP");
			expect(rejected.message).not.toContain("MB");
		}
		const again = await loadRunAgain(app, "video", new URLSearchParams({ from: id }));
		expect(again).toMatchObject({ prompt, draft: { operation } });
		expect(JSON.stringify([again, await job()])).not.toMatch(sensitive);
		expect(calls).toEqual([post]);
	});
	if (operation === "first-frame-to-video") continue;

	test.each([
		"invalid_request",
		"unsupported_value",
		"content_policy_violation",
		"invalid_private_assets",
		"invalid_image",
		"model_not_found",
		"invalid_json",
		"read_request_body_failed",
	])(`MAGI-2 ${operation} classifies HTTP 400 %s without retries`, async (code) => {
		submit = () =>
			Response.json(
				{ error: { code, type: "invalid_request_error", message: `private-echo ${first}` } },
				{ status: 400 },
			);
		await claim();
		const rejected =
			["invalid_request", "unsupported_value", "content_policy_violation"].includes(code) ||
			(guided && code === "invalid_private_assets");
		expect(await job()).toMatchObject(
			rejected ? { state: "rejected", canLookup: false } : uncertain,
		);
		expect(JSON.stringify(await job())).not.toMatch(sensitive);
		expect(calls).toEqual([post]);
	});

	test(`MAGI-2 ${operation} recovers only by exact business ID after restart and re-pin`, async () => {
		submit = () => new Response(null, { status: 502 });
		const { id, click, business, stored, row } = await claim();
		expect(await job()).toMatchObject(uncertain);
		await app.close();
		db = await openRuntimeInstallation(directory);
		app = await open();
		const changed = await app.queueFor({
			...derivedVideoRows,
			row: () => ({ ...row, catalog: stale }),
		});
		expect(await changed.review("owner", click)).toMatchObject({
			blockers: [expect.stringContaining("MAGI-2")],
		});
		expect(await changed.submit("owner", click)).toEqual({ jobId: id });
		expect(await changed.submit("owner", { ...click, acknowledgeD4: false })).toEqual({
			error: "invalid",
		});
		const match = { ...task, client_business_id: business };
		const conflicts = [
			task,
			{ ...match, client_business_id: null },
			{ ...match, client_business_id: "other" },
			{ ...match, task_id: 1 },
			{ ...match, object: "video" },
			{ ...match, model: "other" },
		];
		for (const conflict of conflicts) {
			now += 15000;
			status = () => Response.json(conflict);
			await app.jobs.lookup(id);
			expect(await job()).toMatchObject(uncertain);
		}
		now += 15000;
		status = () => Response.json(match);
		await app.jobs.lookup(id);
		expect(await job()).toMatchObject({ state: "waiting", taskId: task.id });
		expect(await refresh(id, { ...complete, id: "other" })).toMatchObject({
			state: "waiting",
			tracking: "paused",
		});
		expect(
			await refresh(id, { ...task, status: "in_progress", usage: complete.usage }),
		).toMatchObject({ state: "running", billing: { status: "unknown" } });
		expect(await refresh(id, complete)).toMatchObject({ library: "saved", billing: charge });
		expect(await imageJobStore(db).get(id)).toMatchObject({
			contract: stored?.contract,
			video_terms: stored?.video_terms,
		});
		expect(calls).toEqual([
			post,
			...Array(conflicts.length + 1).fill(`GET ${endpoint}/${business}`),
			poll,
			poll,
			poll,
			download,
		]);
	});
	test.each([
		[200, { ...task, model: "other" }],
		[200, { ...task, client_business_id: null }],
		[200, { ...task, task_id: "other" }],
		[200, { ...task, object: "video" }],
		[200, { ...task, task_id: null }],
		[200, { ...task, client_business_id: 123 }],
		[400, { ...task, error: { code: "invalid_request" } }],
		[400, { error: { code: "invalid_request", type: "authentication_error" } }],
	] as const)(`MAGI-2 ${operation} holds conflicting HTTP %i`, async (code, reply) => {
		submit = () => Response.json(reply, { status: code });
		await claim();
		expect(await job()).toMatchObject(uncertain);
		expect(calls).toEqual([post]);
	});
	test(`MAGI-2 ${operation} never looks up a conflicting business ID after rotation`, async () => {
		submit = () => Response.json({ ...task, client_business_id: "other" });
		const { id } = await claim();
		expect(await job()).toMatchObject(uncertain);
		expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
		now += 15000;
		await app.jobs.lookup(id);
		expect(calls).toEqual([post]);
	});
	test(`MAGI-2 ${operation} rejects credential rotation between Review and claim`, async () => {
		const { click } = await review();
		expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
		expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
	});
	test(`MAGI-2 ${operation} throttles without a second POST`, async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" } },
			);
		await claim();
		expect(await job()).toMatchObject({ throttled: true, submitAfter: now + 30000 });
		expect(await app.queue.submit("owner", (await review()).click)).toMatchObject({
			error: "cooldown",
		});
		expect(calls).toEqual([post]);
	});
	test(`MAGI-2 ${operation} treats a failed task with usage as unpriced without inferring a refund`, async () => {
		const { id } = await claim();
		expect(
			await refresh(id, {
				...task,
				status: "failed",
				usage: complete.usage,
				error: { message: first },
			}),
		).toMatchObject({ state: "failed", billing: { status: "unknown" } });
		expect(JSON.stringify(await job())).not.toMatch(sensitive);
		expect(calls).toEqual([post, poll]);
	});
	test(`MAGI-2 ${operation} respects expiry`, async () => {
		const { id } = await claim();
		expect(await refresh(id, { ...complete, expires_at: now / 1000 - 1 })).toMatchObject({
			library: "expired",
			billing: charge,
		});
		expect(calls).toEqual([post, poll]);
	});
	test(`MAGI-2 ${operation} preserves billing through failed transfers`, async () => {
		media = () => new Response(null, { status: 404 });
		const { id } = await claim();
		await refresh(id, complete);
		for (const delay of saveBackoff) {
			now += delay;
			app.saves.recheck();
			await app.saves.idle();
		}
		expect(await job()).toMatchObject({ library: "failed", billing: charge });
		expect(calls).toEqual([
			post,
			poll,
			...Array(3)
				.fill([download, `download ${item.fallback_url}`])
				.flat(),
		]);
	});
	test.each([
		["malformed second item", [item, null]],
		["two items", [item, item]],
		["empty", []],
		["MOV", [{ ...item, format: "mov" }]],
		["non-string format", [{ ...item, format: 0 }]],
	] as const)(`MAGI-2 ${operation} holds %s before download`, async (_, data) => {
		const { id } = await claim();
		expect(await refresh(id, { ...complete, result: { type: "video", data } })).toMatchObject({
			library: "unsupported",
			billing: charge,
		});
		expect(calls).toEqual([post, poll]);
	});
	test.each([
		["h3-max-widescreen.mp4", "unsupported"],
		["text-frames/1920x1088-24.mp4", "unsupported"],
		["c2-main10-bt709.mp4", "unsupported"],
		["text-frames/1920x1080-24.mp4", "saved"],
	] as const)(
		`MAGI-2 ${operation} applies ordinary D6 to %s and keeps reported billing`,
		async (file, library) => {
			media = () => new Response(Bun.file(`tests/fixtures/video/${file}`));
			const { id } = await claim("3:4");
			expect(
				await refresh(id, {
					...complete,
					result: { type: "video", data: [{ ...item, format: null }] },
				}),
			).toMatchObject({ library, billing: charge });
			expect(calls).toEqual([post, poll, download]);
		},
	);
	const edit = "moov/trak#0/edts/elst";
	const edge = retimeClip(h264Aac(), 31, 2);
	for (const over of [true, false])
		test(`MAGI-2 ${operation} Save at 31 s one tick over=${over}`, async () => {
			media = () =>
				new Response(
					over ? setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1) : edge,
				);
			const { id } = await claim();
			expect(await refresh(id, complete)).toMatchObject({
				library: over ? "unsupported" : "saved",
				billing: charge,
			});
			expect(await createGallery(db).list()).toHaveLength(over ? 0 : 1);
			expect(calls).toEqual([post, poll, download]);
		});
}
