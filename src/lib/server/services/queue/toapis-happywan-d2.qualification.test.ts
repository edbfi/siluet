// Exercise the production resolver and signed Review. All provider and
// delivery responses are synthetic. Record every transport call, including DNS.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { errorGuide } from "../../providers/toapis/error-guide";
import { happyWanCandidates } from "../../providers/toapis/video/happywan";
import videoInventory from "../../providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../providers/toapis/video-status-guide";
import { createDraftBatches } from "../file-edit/draft-batches";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { ordinaryRequest } from "../owner/request-limit";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { loadRunAgain } from "../prompts/run-again";
import { createPromptStore } from "../prompts/store";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { readDraft } from "./draft-http";

const credential = "offline-happywan";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const links = [
	"https://first.example.com/start?sig=X%2b#crop",
	"https://last.example.com/end?sig=Y",
];
const references = Array.from(
	{ length: 11 },
	(_, i) => `https://ref${i}.example.com/frame?sig=X%2b#crop`,
);
const referenceAudio = "http://audio.example.com/take.wav?sig=Y#cue";
const task = { object: "generation.task", model: "happywan", id: "tsk_happywan", status: "queued" };
const clip = () => new Response(h264Aac());
const stale = "a".repeat(64);

type Candidate = (typeof happyWanCandidates)[number];

let directory: string;
let db: RuntimeInstallation;
let app: Awaited<ReturnType<typeof open>>;
let now: number;
let calls: string[];
let posts: Record<string, unknown>[];
let submit: () => Response;
let status: () => Response;
let media: () => Response;

async function open() {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			calls.push(`${init.method} ${url}`);
			if (new Headers(init.headers).get("authorization") !== `Bearer ${credential}`)
				return new Response(null, { status: 401 });
			if (init.method !== "POST") return status();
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
				return media();
			},
		},
	});
	const prompts = createPromptStore(db, { now: () => now });
	const queueFor = (rows = derivedVideoRows) =>
		createDerivedVideoQueue(db, createVideoAccess(db, store), jobs.dispatchVideo, {
			rows,
			now: () => now,
			feeds: async () => ({}),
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
	now = Date.parse("2026-12-13T12:00:00Z");
	calls = [];
	posts = [];
	submit = () => Response.json(task);
	status = () => Response.json(task);
	media = clip;
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan","happywan-prime"]')`),
	);
	app = await open();
});
afterEach(async () => {
	await app.close();
	await rm(directory, { recursive: true, force: true });
});

async function review(row: Candidate) {
	const draft = createDerivedVideoDraft(row, "Moonlit lake", links, references);
	const request = {
		operationKey: row.key,
		draft: {
			...draft,
			options: { ...draft.options, duration: -1 },
			...(row.references && { referenceAudio }),
		},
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
		requiresConsent: true,
		requiresTerms: true,
		acceptUnknown: false,
		acceptTerms: false,
	});
	const body = { ...request, token: reviewed.token, acceptUnknown: true, acceptTerms: true };
	const click = parseDerivedVideoRequest(body, "submit");
	if (!click) throw new Error("Invalid submit");
	return { reviewed, click, body };
}

for (const row of happyWanCandidates) {
	const { model, operation } = row.key;
	if (row.references) {
		test(`${model} signs both reference roles, all link bytes, positions, counts and both consents`, async () => {
			const { click, reviewed, body } = await review(row);
			const { draft } = click;
			expect(reviewed.wording.price).toMatch(/0 seconds.*same.*unknown/);
			expect(reviewed.wording.samePath).toContain("2026-12-18");
			expect(reviewed.references?.at(-1)).toBe("Reference audio 1 · audio.example.com");
			expect(reviewed.quote.status).toBe("unknown");
			expect(JSON.stringify(reviewed)).not.toMatch(/sig=|take.wav|#cue|#crop/);
			for (const change of [
				{ acceptUnknown: false },
				{ acceptTerms: false },
				{ acceptTerms: undefined },
				...[
					{ references: references.slice(1) },
					{ references: [...references].reverse() },
					{ references: [...references, references[0]] },
					{ references: [references[0].replace("%2b", "%2B"), ...references.slice(1)] },
					{ references: [references[0].replace("#crop", "#two"), ...references.slice(1)] },
					{ referenceAudio: undefined },
					{ referenceAudio: referenceAudio.replace("Y", "Z") },
					{ referenceAudio: referenceAudio.replace("#cue", "#two") },
					{ referenceAudio: references[0], references: [referenceAudio, ...references.slice(1)] },
					{ options: { ...draft.options, audio: false } },
				].map((changes) => ({ draft: { ...draft, ...changes } })),
			])
				expect(await app.queue.submit("owner", { ...click, ...change })).toEqual({
					error: "invalid",
				});
			for (const changes of [
				{ references: [] },
				{ references: Array(51).fill(links[0]) },
				{ frames: links },
				{ references: [{ file: 1 }] },
				{ referenceAudio: [referenceAudio] },
				{ referenceVideo: links[0] },
				{ metadata: {} },
				{ audio_with_roles: [] },
			]) {
				expect(
					parseDerivedVideoRequest({ ...body, draft: { ...draft, ...changes } }, "submit"),
				).toBeNull();
			}
			const pin: { sha256: string } = errorGuide;
			const original = pin.sha256;
			try {
				pin.sha256 = stale;
				expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
				expect(await app.queue.review("owner", click)).toMatchObject({
					blockers: [expect.stringContaining("error guide")],
				});
			} finally {
				pin.sha256 = original;
			}
			await providerStore(db).remove("toapis");
			expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			expect(await imageJobStore(db).list()).toEqual([]);
			expect(calls).toEqual([]);
		});
	}

	test(`${model} ${operation} requires a fresh listing of the exact ID before claiming`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		const { click, reviewed } = await review(row);
		expect(reviewed.wording.routing).toContain("no documented lookup");
		if (model === "happywan-prime")
			expect(reviewed.wording.samePath).toContain("Prime was not tested individually");
		async function blocked(state: "stale" | "absent") {
			const result = await app.queue.submit("owner", click);
			expect(result).toMatchObject({ error: "stale", review: { access: { state } } });
			if (row.references && "review" in result) {
				expect(result.review).not.toHaveProperty("token");
				expect(result.review).not.toHaveProperty("batch");
			}
		}
		now += inventoryFreshMs;
		await blocked("stale");
		const sibling = model === "happywan" ? "happywan-prime" : "happywan";
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET checked_at=${now}, models=${JSON.stringify([sibling])}`,
			),
		);
		await blocked("absent");
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
		expect(direct).not.toHaveBeenCalled();
	});
}

const primary = "https://93.184.216.34/clip.mp4?sig=private";
const item = { url: primary, fallback_url: "https://93.184.216.34/fallback.mp4" };
const complete = {
	...task,
	status: "completed",
	result: { type: "video", data: [item] },
	billing: { status: "settled", credits: "5", cost_usd: "0.025" },
};
const charge = { status: "settled", credits: "5", usd: "0.025" };
const post = `POST ${endpoint}`;
const poll = `GET ${endpoint}/${task.id}`;
const download = `download ${primary}`;
const job = async () => (await app.jobs.list())[0];

async function claim(row: Candidate) {
	const { click, reviewed } = await review(row);
	const result = await app.queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const id = result.jobId;
	const stored = await imageJobStore(db).get(id);
	if (!stored) throw new Error("Missing claim");
	expect(stored.business_id).toBeNull();
	expect(posts).toHaveLength(1);
	expect(posts[0]).not.toHaveProperty("client_business_id");
	expect(posts[0].duration).toBe(-1);
	expect(JSON.parse(stored.contract ?? "{}")).toMatchObject({
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
	});
	return { id, click, reviewed, stored };
}

async function refresh(id: string, value: unknown) {
	now += 15_000;
	status = () => Response.json(value);
	await app.jobs.refresh(id);
	await app.saves.idle();
	return job();
}

for (const row of happyWanCandidates) {
	if (row.key.model !== "happywan") continue;
	const name = `HappyWan ${row.key.operation}`;
	test(`${name} acknowledges once, tracks by task ID and automatically saves the primary clip`, async () => {
		const { id, reviewed, stored } = await claim(row);
		expect(stored).toMatchObject({ task_id: task.id, save_seconds: 45 });
		expect(JSON.parse(stored.contract ?? "{}")).toMatchObject({
			operationKey: row.key,
			rowDigest: row.contract,
			...(row.references && { mediaCounts: { v: 1, image: 11, audio: 1 } }),
			formats: { sent: "mp4", expected: "video/mp4" },
		});
		expect(JSON.parse(stored.video_terms ?? "[]")).toContain(reviewed.wording.terms);
		const frames = row.frames?.length ?? 0;
		expect(reviewed.frames).toEqual(
			["Starting frame · first.example.com", "Ending frame · last.example.com"].slice(0, frames),
		);
		expect(JSON.stringify(reviewed)).not.toContain("sig=");
		const images = links.map((url, i) => ({ url, role: i ? "last_frame" : "first_frame" }));
		expect(posts[0].image_with_roles).toEqual(frames ? images.slice(0, frames) : undefined);
		if (row.references) {
			expect(posts[0].reference_images).toEqual(references);
			expect(posts[0].audio_with_roles).toEqual([{ url: referenceAudio, role: "reference_audio" }]);
			expect(JSON.stringify(stored)).not.toMatch(/example.com|sig=|take.wav/);
		}
		expect(await refresh(id, task)).toMatchObject({
			state: "waiting",
			billing: { status: "unknown" },
		});
		expect(await refresh(id, { ...task, status: "in_progress" })).toMatchObject({
			state: "running",
		});
		expect(await refresh(id, complete)).toMatchObject({
			state: "completed",
			library: "saved",
			billing: charge,
		});
		expect(calls).toEqual([post, poll, poll, poll, download]);
	});

	test(`${name} rejects once and keeps provider echoes and frame links out of history`, async () => {
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		await db.use((tx) => writePromptStorageIn(tx, true));
		submit = () =>
			Response.json(
				{
					error: {
						code: row.references ? "invalid_private_assets" : "invalid_request",
						message: `private-echo ${(row.references ? [...references, referenceAudio] : links).join(" ")}`,
					},
				},
				{ status: 400 },
			);
		const { id, click, stored } = await claim(row);
		const rejected = await job();
		expect(rejected).toMatchObject({ state: "rejected", retryable: false });
		if (row.references) expect(rejected.message).toContain("ToAPIs refused the references");
		const again = await loadRunAgain(app, "video", new URLSearchParams({ from: id }));
		expect(again).toMatchObject({
			prompt: "Moonlit lake",
			draft: { operation: row.key.operation, options: { duration: -1 } },
		});
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		expect(JSON.stringify([stored, rejected, again, messages])).not.toMatch(
			/private-echo|\.example\.com|sig=|take\.wav/,
		);
		expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(calls).toEqual([post]);
	});

	test(`${name} honors Retry-After on submit without another POST`, async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Category": "async_submit" } },
			);
		await claim(row);
		expect(await job()).toMatchObject({ throttled: true, submitAfter: now + 30_000 });
		const next = await review(row);
		expect(await app.queue.submit("owner", next.click)).toMatchObject({
			error: "cooldown",
			until: now + 30_000,
		});
		expect(calls).toEqual([post]);
	});

	test(`${name} preserves charges on expiry without downloading`, async () => {
		const { id } = await claim(row);
		expect(await refresh(id, { ...complete, expires_at: now / 1000 - 1 })).toMatchObject({
			state: "completed",
			library: "expired",
			billing: charge,
			retryable: false,
		});
		expect(await app.saves.retry(id)).toBe(false);
		expect(calls).toEqual([post, poll]);
	});

	test(`${name} pauses a conflicting read without losing its acknowledged task`, async () => {
		const { id } = await claim(row);
		expect(await refresh(id, { ...complete, task_id: "other" })).toMatchObject({
			state: "waiting",
			tracking: "paused",
			taskId: task.id,
		});
		expect(await refresh(id, { ...task, status: "failed" })).toMatchObject({
			state: "failed",
			taskId: task.id,
		});
		expect(calls).toEqual([post, poll, poll]);
	});

	test(`${name} retries a failed primary transfer on the same task and ignores the fallback`, async () => {
		media = () => new Response(null, { status: 404 });
		const { id } = await claim(row);
		await refresh(id, complete);
		for (const delay of saveBackoff) {
			now += delay;
			app.saves.recheck();
			await app.saves.idle();
		}
		expect(await job()).toMatchObject({ library: "failed", retryable: true, billing: charge });
		expect(calls).toEqual([post, poll, download, download, download]);
		media = clip;
		expect(await app.saves.retry(id)).toBe(true);
		await app.saves.idle();
		expect(await job()).toMatchObject({ library: "saved", taskId: task.id });
		expect(calls).toEqual([post, poll, download, download, download, poll, download]);
	});

	for (const reply of ["lost", "video", "conflicting ID", "wrong model"] as const) {
		test(`${name} never looks up a ${reply} reply across restart and replay`, async () => {
			submit = () =>
				reply === "lost"
					? new Response(null, { status: 502 })
					: Response.json({
							...task,
							...(reply === "video" && { object: "video" }),
							...(reply === "conflicting ID" && { task_id: "other" }),
							...(reply === "wrong model" && { model: "happywan-prime" }),
						});
			const { id, click, stored } = await claim(row);
			expect(stored).toMatchObject({ state: "unknown", task_id: null });
			await app.close();
			db = await openRuntimeInstallation(directory);
			app = await open();
			const repinned = await app.queueFor({
				...derivedVideoRows,
				row: () => ({ ...row, page: { ...row.page, sha256: stale } }),
			});
			expect(await repinned.review("owner", click)).toMatchObject({
				blockers: [expect.stringContaining("HappyWan")],
			});
			expect(await repinned.submit("owner", click)).toEqual({ jobId: id });
			expect(await repinned.submit("owner", { ...click, acceptTerms: false })).toEqual({
				error: "invalid",
			});
			now += 15_000;
			await app.jobs.lookup(id);
			await refresh(id, complete);
			expect(await job()).toMatchObject({ state: "unknown", taskId: null, canLookup: false });
			expect(await imageJobStore(db).get(id)).toMatchObject({
				video_terms: stored.video_terms,
				contract: stored.contract,
				save_seconds: 45,
				task_id: null,
			});
			expect(calls).toEqual([post]);
		});
	}
	test(`${name} resumes an acknowledged task by ID after restart and replay`, async () => {
		const { id, click, stored } = await claim(row);
		await app.close();
		db = await openRuntimeInstallation(directory);
		app = await open();
		const repinned = await app.queueFor({ ...derivedVideoRows, row: () => undefined });
		expect(await repinned.submit("owner", click)).toEqual({ jobId: id });
		const result = { type: "video", data: [{ ...item, format: null }] };
		expect(await refresh(id, { ...complete, result })).toMatchObject({ library: "saved" });
		expect(await imageJobStore(db).get(id)).toMatchObject({
			video_terms: stored.video_terms,
			contract: stored.contract,
			task_id: task.id,
		});
		await providerStore(db).remove("toapis");
		expect(await repinned.submit("owner", click)).toEqual({ jobId: id });
		expect(calls).toEqual([post, poll, download]);
	});
}

const paired = happyWanCandidates.find(
	({ key }) => key.model === "happywan" && key.operation === "first-and-last-frame-to-video",
);
if (!paired) throw new Error("Missing HappyWan paired frames");

test("HappyWan accepts exact Smart duration but refuses fractions rounded to it", async () => {
	const { body, click } = await review(paired);
	async function parse(literal: string) {
		const raw = JSON.stringify(body).replace('"duration":-1', `"duration":${literal}`);
		const request = new Request("https://studio.test/video/queue", { method: "POST", body: raw });
		return parseDerivedVideoRequest(await readDraft(request, "video"), "submit");
	}
	expect(await parse("-10e-1")).toEqual(click);
	expect(await parse("-1.00000000000000001")).toBeNull();
});

test("HappyWan refuses changes to signed frames, held options and missing consent before dispatch", async () => {
	const { click, body } = await review(paired);
	const { draft } = click;
	for (const change of [
		{ acceptUnknown: false },
		{ acceptTerms: false },
		{ acceptTerms: undefined },
		{ draft: { ...draft, frames: [...links].reverse() } },
		{ draft: { ...draft, frames: [links[0].replace("X", "Z"), links[1]] } },
		{ draft: { ...draft, options: { ...draft.options, ratio: "4:3" } } },
		{ draft: { ...draft, options: { ...draft.options, duration: 5 } } },
	])
		expect(await app.queue.submit("owner", { ...click, ...change })).toEqual({ error: "invalid" });
	for (const field of ["callback_url", "trace_id", "client_business_id"]) {
		const forged = { ...draft, options: { ...draft.options, [field]: links[0] } };
		expect(await app.queue.review("owner", { ...click, draft: forged })).toEqual({
			error: "invalid",
		});
	}
	const frames = [{ url: links[0], role: "last_frame" }, links[1]];
	expect(parseDerivedVideoRequest({ ...body, draft: { ...draft, frames } }, "submit")).toBeNull();
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test("HappyWan Review names the source that changed", async () => {
	const generation = videoInventory.text.find((item) => item.model === paired.key.model);
	if (!generation?.sha256) throw new Error("Missing generation page");
	const { click } = await review(paired);
	const pins: [{ sha256: string }, string][] = [
		[generation, "generation page"],
		[sources.pages.catalog, "model catalog"],
		[videoStatusGuide, "video status guide"],
	];
	for (const [pin, source] of pins) {
		const previous = pin.sha256;
		try {
			pin.sha256 = stale;
			const held = await app.queue.review("owner", click);
			expect(held).toMatchObject({ blockers: [expect.stringContaining(source)] });
			expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		} finally {
			pin.sha256 = previous;
		}
	}
	expect(calls).toEqual([]);
	expect(await imageJobStore(db).list()).toEqual([]);
});

for (const [field, reason] of [
	["countNote", "output count"],
	["recoveryNote", "task recovery"],
	["ratioNote", "frame ratio"],
] as const) {
	test(`HappyWan Review names a missing or cross-key ${field} on a supplied row`, async () => {
		const { click } = await review(paired);
		const sibling = happyWanCandidates.find(
			({ key }) => key.model === paired.key.model && key.operation === "first-frame-to-video",
		);
		if (!sibling?.[field]) throw Error("Missing first-frame note");
		const others = [];
		for (const row of happyWanCandidates) {
			if (row !== paired) others.push((await review(row)).click);
		}
		for (const replacement of [undefined, sibling[field]]) {
			const queue = await app.queueFor({
				...derivedVideoRows,
				row: (key) => {
					const row = derivedVideoRows.row(key);
					return row === paired ? { ...paired, [field]: replacement } : row;
				},
			});
			expect(await queue.review("owner", click)).toMatchObject({
				blockers: [expect.stringContaining(reason)],
			});
			expect(await queue.submit("owner", click)).toEqual({ error: "stale" });
			for (const other of others)
				expect(await queue.review("owner", other)).toMatchObject({ blockers: [] });
		}
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).list()).toEqual([]);
	});
}

test("HappyWan rechecks its evidence in the claim transaction", async () => {
	const { click } = await review(paired);
	for (const replacement of [undefined, { ...paired, countNote: undefined }]) {
		let current = true;
		const changed = await app.queueFor({
			...derivedVideoRows,
			row: (key) => {
				const selected = current ? derivedVideoRows.row(key) : replacement;
				current = false;
				return selected;
			},
		});
		expect(await changed.submit("owner", click)).toMatchObject({ error: "stale" });
	}
	expect(calls).toEqual([]);
	expect(await imageJobStore(db).list()).toEqual([]);
});

test("HappyWan refuses a new claim after its descriptor or credential changes", async () => {
	const { click } = await review(paired);
	const changed = await app.queueFor({
		...derivedVideoRows,
		row: () => ({ ...paired, catalog: stale }),
	});
	expect(await changed.submit("owner", click)).toEqual({ error: "stale" });
	expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
	expect(await app.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(calls).toEqual([]);
});

test("HappyWan honors status Retry-After and never polls under a replacement key", async () => {
	const { id } = await claim(paired);
	status = () => new Response(null, { status: 429, headers: { "Retry-After": "90" } });
	now += 15_000;
	await app.jobs.refresh(id);
	now += 89_999;
	await app.jobs.refresh(id);
	expect(calls).toEqual([post, poll]);
	now++;
	status = () => Response.json(task);
	await app.jobs.refresh(id);
	expect(await providerStore(db).save("toapis", "rotated-offline-key", now, false, 1)).toBe(true);
	await refresh(id, complete);
	expect(calls).toEqual([post, poll, poll]);
});

const standardReferences = happyWanCandidates.find(
	(row) => row.references && row.key.model === "happywan",
);
if (!standardReferences) throw Error("Missing HappyWan reference operation");
test("HappyWan cannot sign against a listing superseded while Review reads prices", async () => {
	const { click } = await review(standardReferences);
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		app.jobs.dispatchVideo,
		{
			now: () => now,
			drafts: { batches: createDraftBatches(10, () => now), runtime: "runtime" },
			feeds: async () => {
				await db.use((tx) =>
					tx.run(
						sql`UPDATE provider_inventory SET models='["happywan-prime"]' WHERE scope='video'`,
					),
				);
				return {};
			},
		},
	);
	const blocked = await queue.review("owner", click, {
		composer: crypto.randomUUID(),
		revision: 0,
		attachments: [],
		session: "session",
	});
	expect(blocked).toMatchObject({ access: { state: "absent" } });
	expect(blocked).not.toHaveProperty("token");
	expect(blocked).not.toHaveProperty("batch");
});

for (const candidate of [paired, standardReferences])
	test.each([
		...(candidate === paired
			? ([
					["no results", { type: "video", data: [] }],
					["two valid items", { type: "video", data: [item, item] }],
					["a padded format", { type: "video", data: [{ ...item, format: "mp4 " }] }],
					["a non-string format", { type: "video", data: [{ ...item, format: true }] }],
					["a missing result type", { data: [item] }],
				] as const)
			: []),
		["a malformed second item", { type: "video", data: [item, null] }],
		["a MOV hint", { type: "video", data: [{ ...item, format: "mov" }] }],
		["only a fallback URL", { type: "video", data: [{ fallback_url: item.fallback_url }] }],
	] as const)(
		`HappyWan ${candidate.key.operation} holds %s without transferring, retrying or losing billing`,
		async (_, result) => {
			const { id } = await claim(candidate);
			const billing = { status: "settled", credits: "5" };
			expect(await refresh(id, { ...complete, result, billing })).toMatchObject({
				state: "completed",
				library: "unsupported",
				retryable: false,
				billing: { ...billing, usd: null },
			});
			expect(await app.saves.retry(id)).toBe(false);
			expect(await createGallery(db).list()).toEqual([]);
			expect(calls).toEqual([post, poll]);
		},
	);

test("HappyWan keeps conflicting media refusal evidence uncertain and makes no lookup", async () => {
	submit = () =>
		Response.json({ ...task, error: { code: "invalid_private_assets" } }, { status: 400 });
	const { id, click, stored } = await claim(standardReferences);
	expect(stored).toMatchObject({ state: "unknown", task_id: null });
	await app.jobs.lookup(id);
	expect(await app.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(calls).toEqual([post]);
});

test("HappyWan enforces the 512 KiB body limit including the signed token and URL padding", async () => {
	const { body } = await review(standardReferences);
	const images = Array.from({ length: 50 }, (_, i) =>
		`https://ref.example.com/${i}?`.padEnd(2048, "z"),
	);
	const audio = referenceAudio.padEnd(2048, "y");
	const raw = {
		operationKey: body.operationKey,
		draft: { ...body.draft, references: images, referenceAudio: audio, prompt: "🎥".repeat(25000) },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const envelope = (token: string) =>
		JSON.stringify({ ...raw, token, acceptUnknown: true, acceptTerms: true });
	const limit = 512 * 1024;
	let extra = limit - Buffer.byteLength(envelope(body.token));
	for (const [i, url] of images.entries()) {
		const spaces = Math.min(extra, 12288);
		images[i] = url + "\t".repeat(Math.floor(spaces / 2)) + " ".repeat(spaces % 2);
		extra -= spaces;
	}
	const live = parseDerivedVideoRequest(raw);
	if (!live) throw Error("Maximum draft rejected");
	const signed = await app.queue.review("owner", live);
	if (!("token" in signed)) throw Error("Missing Review");
	const payload = envelope(signed.token);
	expect(Buffer.byteLength(payload)).toBe(limit);
	const bounded = (body: string) =>
		ordinaryRequest(new Request("http://localhost/video/queue", { method: "POST", body }));
	expect(await bounded(`${payload} `)).toBeNull();
	expect(calls).toEqual([]);
	const accepted = await bounded(payload);
	const click = accepted && parseDerivedVideoRequest(await accepted.json(), "submit");
	if (!click) throw Error("Maximum body rejected");
	expect(await app.queue.submit("owner", click)).toHaveProperty("jobId");
	expect(posts[0].reference_images).toEqual(images.map((url) => url.trim()));
	expect(posts[0].audio_with_roles).toEqual([{ url: audio, role: "reference_audio" }]);
	expect(calls).toEqual([post]);
});
