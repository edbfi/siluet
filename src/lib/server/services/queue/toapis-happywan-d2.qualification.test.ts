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
import { happyWanCandidates } from "../../providers/toapis/video/happywan";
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
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const credential = "offline-happywan";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const links = [
	"https://first.example.com/start?sig=X%2b#crop",
	"https://last.example.com/end?sig=Y",
];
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
	const request = {
		operationKey: row.key,
		draft: createDerivedVideoDraft(row, "Moonlit lake", links),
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
	test(`${model} ${operation} requires a fresh listing of the exact ID before claiming`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		const { click, reviewed } = await review(row);
		expect(reviewed.wording.routing).toContain("no documented lookup");
		if (model === "happywan-prime")
			expect(reviewed.wording.samePath).toContain("Prime was not tested individually");
		now += inventoryFreshMs;
		expect(await app.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "stale" } },
		});
		const sibling = model === "happywan" ? "happywan-prime" : "happywan";
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET checked_at=${now}, models=${JSON.stringify([sibling])}`,
			),
		);
		expect(await app.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "absent" } },
		});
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
				{ error: { code: "invalid_request", message: `private-echo ${links.join(" ")}` } },
				{ status: 400 },
			);
		const { id, click, stored } = await claim(row);
		const rejected = await job();
		expect(rejected).toMatchObject({ state: "rejected", retryable: false });
		const again = await loadRunAgain(app, "video", new URLSearchParams({ from: id }));
		expect(again).toMatchObject({
			prompt: "Moonlit lake",
			draft: { operation: row.key.operation },
		});
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		expect(JSON.stringify([stored, rejected, again, messages])).not.toMatch(
			/private-echo|first\.example|last\.example|sig=/,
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
		expect(calls).toEqual([post, poll, download]);
	});
}

const paired = happyWanCandidates.find(
	({ key }) => key.model === "happywan" && key.operation === "first-and-last-frame-to-video",
);
if (!paired) throw new Error("Missing HappyWan paired frames");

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

test.each([
	["no results", { type: "video", data: [] }],
	["two valid items", { type: "video", data: [item, item] }],
	["a padded format", { type: "video", data: [{ ...item, format: "mp4 " }] }],
	["a non-string format", { type: "video", data: [{ ...item, format: true }] }],
	["a malformed second item", { type: "video", data: [item, null] }],
	["a MOV hint", { type: "video", data: [{ ...item, format: "mov" }] }],
	["a missing result type", { data: [item] }],
	["only a fallback URL", { type: "video", data: [{ fallback_url: item.fallback_url }] }],
] as const)(
	"HappyWan holds %s without transferring, retrying or losing billing",
	async (_, result) => {
		const { id } = await claim(paired);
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
