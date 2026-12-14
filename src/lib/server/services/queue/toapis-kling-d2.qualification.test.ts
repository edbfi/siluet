// Rule 6 (batch 2): legacy Kling's seven D2 fixtures on its representative `kling-v3`, on the `mode`
// wire with business-ID recovery, the acknowledgement its paid check settled (`object: "video"`, a
// matching `task_id` and an empty `status`) and open-absent D4, then descriptor fixtures for
// `kling-v2-6` and `kling-3.0-turbo` (rule 6) and `kling-v3-omni` (rule 5). Each ID's
// acknowledgement and status reads are its own redacted paid-check responses, with the business ID
// Queue assigned; only the result link is replaced by a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import turboCheck from "../../providers/toapis/kling-3.0-turbo.check.json";
import v26Check from "../../providers/toapis/kling-v2-6.check.json";
import v3Check from "../../providers/toapis/kling-v3.check.json";
import omniCheck from "../../providers/toapis/kling-v3-omni.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import {
	checkedContainerDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";
import { klingModeNote, klingTurboAudioNote } from "./derived-video/review/toapis/model-pages";

const credential = "fixture-kling-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/kling.mp4?sig=kling-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const prompt = "A paper boat drifts across a still pond at dawn.";

const key = (model: string) => ({
	provider: "toapis",
	model,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
});
const textRequest = (model: string, options: Record<string, unknown>) => ({
	operationKey: key(model),
	draft: { model, operation: "text-to-video", prompt: `  ${prompt}  `, options },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const v3 = "kling-v3";
const v26 = "kling-v2-6";
const turbo = "kling-3.0-turbo";
const omni = "kling-v3-omni";
const checks = { [v3]: v3Check, [v26]: v26Check, [turbo]: turboCheck, [omni]: omniCheck } as const;
type Model = keyof typeof checks;
const models = Object.keys(checks) as Model[];
// Each composer's starting values (G16): pro or 1080p at 16:9, 5 s, audio and watermark off.
const modeStart = {
	duration: 5,
	mode: "pro",
	aspect_ratio: "16:9",
	audio: false,
	watermark: false,
};
const starts: Record<Model, Record<string, unknown>> = {
	[v3]: modeStart,
	[v26]: modeStart,
	[turbo]: { duration: 5, resolution: "1080p", aspect_ratio: "16:9", watermark: false },
	[omni]: modeStart,
};
const pages: Record<Model, { path: string; title: string; sha256: string }> = {
	[v3]: {
		path: "kling-v3",
		title: "Kling v3 API reference",
		sha256: "ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
	},
	[v26]: {
		path: "kling-2-6",
		title: "Kling v2.6 API reference",
		sha256: "891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
	},
	[turbo]: {
		path: "kling-3.0-turbo",
		title: "Kling 3.0 Turbo API reference",
		sha256: "7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
	},
	[omni]: {
		path: "kling-v3-omni",
		title: "Kling v3 Omni API reference",
		sha256: "642f5631886542857171423c80f8512e9cb48a136401c7bf63c27d432fe90f6e",
	},
};
const taskId = v3Check.acknowledgement.body.id;
type Request = ReturnType<typeof textRequest>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let requests: string[];
let transfers: number;
let model: Model;
let business: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
/** The model's recorded acknowledgement: `video`, a matching `task_id` and an empty status. */
const acknowledged = (edit: Record<string, unknown> = {}) =>
	Response.json({ ...checks[model].acknowledgement.body, ...edit });
/** A recorded read, carrying the business ID Queue sent in place of the check's own. */
const recordedRead = (index: number, edit: Record<string, unknown> = {}) => {
	const { body, billing } = checks[model].reads.at(index) as (typeof v3Check.reads)[number];
	return Response.json({ ...body, client_business_id: business, billing, ...edit });
};
const finished = ({
	expired = false,
	data = [{ url: resultUrl, format: "mp4" }],
}: {
	expired?: boolean;
	data?: unknown[];
} = {}) =>
	recordedRead(-1, {
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		result: { type: "video", data },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-10T12:00:00Z");
	posts = [];
	rawPosts = [];
	reads = [];
	requests = [];
	transfers = 0;
	model = v3;
	business = "";
	submit = () => acknowledged();
	status = () => recordedRead(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify(models)})`),
	);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows) {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			requests.push(`${init.method} ${url}`);
			expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				rawPosts.push(String(init.body));
				posts.push(JSON.parse(String(init.body)));
				business = String(posts.at(-1)?.client_business_id);
				return submit();
			}
			reads.push(url.split("/").at(-1) ?? "");
			return status();
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(db, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				expect(url.pathname + url.search).toBe(resultPath);
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds: async () => price },
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}

async function review(api: Awaited<ReturnType<typeof open>>, draft: Request) {
	model = draft.operationKey.model as Model;
	const input = parseDerivedVideoRequest(draft, "review");
	if (!input) throw new Error("Missing draft.");
	const reviewed = await api.queue.review("owner", input);
	if (!("token" in reviewed)) throw new Error(`Missing Review: ${JSON.stringify(reviewed)}`);
	const click = parseDerivedVideoRequest(
		{ ...draft, token: reviewed.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Missing claim.");
	return { reviewed, click };
}

async function queueOnce(draft: Request = textRequest(v3, starts[v3])) {
	runtime = await open();
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
}

async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

async function restart() {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open();
	return runtime;
}

const output = (target: Model) =>
	[
		unstatedCountDisclosure,
		checkedContainerDisclosure,
		...(target === turbo ? [klingTurboAudioNote] : []),
	].join(" ");
const read = (target: Model) =>
	`Options from ToAPIs’ API reference read 2026-12-09 (${pages[target].sha256}). Siluet ran its check on toapis.com. New requests go to api.toapis.com.`;

// 1. Acceptance, on the representative and as each other row's descriptor fixture.
test.each(models)(
	"%s sends its exact body under a business ID, binds its disclosures and saves its recorded completion",
	async (target) => {
		runtime = await open();
		const { reviewed, click } = await review(runtime, textRequest(target, starts[target]));
		const body = { ...starts[target], disable_nsfw: false, model: target, prompt };
		expect(reviewed.preview as Record<string, unknown>).toEqual({
			...body,
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		expect(reviewed.wording).toMatchObject({
			samePath:
				target === v3
					? `kling-v3 is the verified ToAPIs representative for text-to-video with a Kling mode, the legacy Kling reply and request lookup, recovering the clip by Siluet's request ID. ${read(v3)}`
					: `Same ${target === turbo ? "legacy Kling reply and request lookup" : "request path"} as verified kling-v3 on ToAPIs. ${read(target)} Siluet tested this model only with one paid check of its ${target === omni ? "file format" : "reply and file format"}.`,
			d4: [d4Disclosure("toapis")],
			output: output(target),
			evidence: {
				url: `https://docs.toapis.com/docs/en/api-reference/videos/${pages[target].path}/generation`,
				date: "2026-12-09",
				title: pages[target].title,
			},
		});
		// No Kling page documents a fallback; the mode rows state what each mode makes.
		expect(reviewed.wording.routing).toBe(target === turbo ? undefined : klingModeNote);
		expect(reviewed.wording.save).toMatch(
			new RegExp(`H\\.264/AAC MP4 files up to ${target === v26 ? 10 : 15} seconds.*1 second`),
		);
		expect(reviewed.wording.scalarOptions).toEqual([
			"Watermark is off. ToAPIs does not document the watermark style.",
		]);
		expect(reviewed).toMatchObject({
			requiresConsent: true,
			requiresAcknowledgement: false,
			blockers: [],
			quote: { status: "unknown" },
		});
		// Unchecked consent sends nothing.
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(requests).toEqual([]);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw new Error("Missing claim.");
		expect(rawPosts).toEqual([
			JSON.stringify({ ...body, client_business_id: `siluet-${claim.jobId}` }),
		]);
		const job = await db.use((c) =>
			c.get<{ video_terms: string; contract: string; save_seconds: number }>(
				sql`SELECT video_terms, contract, save_seconds FROM image_job WHERE id=${claim.jobId}`,
			),
		);
		expect(job?.save_seconds).toBe(target === v26 ? 10 : 15);
		const contract = JSON.parse(job?.contract ?? "{}");
		expect(contract).toMatchObject({
			operationKey: key(target),
			result: { responseModel: target },
			formats: { sent: null, expected: "video/mp4" },
			container: "checked",
		});
		expect(contract).not.toHaveProperty("recovery");
		// The job records which acknowledgement objects it accepted at submission.
		expect(contract.submitObjects).toEqual(
			target === omni ? ["video", "generation.task"] : ["video"],
		);
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([d4Disclosure("toapis"), output(target)]),
		);
		expect((await runtime.jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		status = () => finished();
		now += 10_000;
		await runtime.jobs.refresh(claim.jobId);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "settled", credits: checks[target].reads.at(-1)?.billing.credits },
		});
		expect(await createGallery(db).list()).toHaveLength(1);
		expect(reads).toEqual([taskId]);
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	},
);

// 2. Confirmed rejection: the open-absent `disable_nsfw` refused after one POST.
test("a disable_nsfw rejection is confirmed after one POST and replays without a second", async () => {
	submit = () =>
		Response.json(
			{
				error: {
					code: "invalid_request",
					type: "invalid_request_error",
					param: "disable_nsfw",
					message: "Unknown parameter: disable_nsfw",
				},
			},
			{ status: 400 },
		);
	const { jobs, queue, id, click } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(posts).toEqual([expect.objectContaining({ disable_nsfw: false })]);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

// 3. Uncertain submission: a lost reply, or one that misses the settled shape.
test("a lost acknowledgement recovers only by the matching business ID, never resubmitted", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id, click, queue } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	// Another business ID's task is not this request.
	status = () => recordedRead(0, { client_business_id: "siluet-other" });
	now += 10_000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	status = () => recordedRead(0);
	now += 10_000;
	await jobs.lookup(id);
	expect(reads).toEqual([`siluet-${id}`, `siluet-${id}`]);
	// The recorded first read is in progress.
	expect((await jobs.list())[0]).toMatchObject({ state: "running", taskId });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
});

test.each([
	// Rule 6 settled `video` for kling-v3; `generation.task` is outside its submit rule.
	["object generation.task", { object: "generation.task" }],
	["a different task_id", { task_id: "tsk_vid_other" }],
	["kling-v3-omni's model", { model: omni }],
	["an error member", { error: { code: "internal" } }],
	// Rule 6's recorded criteria: A7 (amended) allows only the four states or "", and A8 no error
	// member at all.
	["an unexpected status", { status: "unexpected" }],
	["a null status", { status: null }],
	["a null error member", { error: null }],
])("an acknowledgement with %s is uncertain and recovers only by lookup", async (_, edit) => {
	submit = () => acknowledged(edit);
	const { jobs, id } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	expect(reads).toEqual([]);
	now += 10_000;
	await jobs.lookup(id);
	expect(reads).toEqual([`siluet-${id}`]);
	expect(posts).toHaveLength(1);
});

// 4. Throttling.
test("async-submit throttling records a provider cooldown", async () => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ throttled: true });
	const gate = await db.use((c) =>
		c.get<{ submit_after: number }>(
			sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
		),
	);
	expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
	expect(posts).toHaveLength(1);
	expect(reads).toEqual([]);
});

// 5. Expiry.
test("an expired result makes no download request", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ expired: true });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
test("a failed CDN transfer retries on the same task and saves once the clip is reachable", async () => {
	media = () => new Response(null, { status: 404 });
	const api = await queueOnce();
	status = () => finished();
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		api.autoSave.start();
		await settle(api);
	}
	expect(transfers).toBe(3);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
	media = clip;
	expect(await api.autoSave.retry(api.id)).toBe(true);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
	expect(transfers).toBe(4);
	expect(reads).toEqual([taskId, taskId]);
	expect(posts).toHaveLength(1);
});

// 7. Replay across restart.
test("a claimed request replays after restart without its credential or row", async () => {
	const { id, click, jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	await providerStore(db).remove("toapis");
	const reopened = await restart();
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		reopened.jobs.dispatchVideo,
		{ rows: { row: () => undefined, schemas: () => undefined }, now: () => now },
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toEqual([expect.objectContaining({ client_business_id: `siluet-${id}` })]);
	expect(reads).toEqual([]);
	expect(transfers).toBe(0);
});

test.each([
	["mov", "mov"],
	["a blank format", ""],
])("a %s result is held before download, with its billing kept", async (_, format) => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [{ url: resultUrl, format }] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "36" },
	});
	expect(transfers).toBe(0);
	expect(await createGallery(db).list()).toHaveLength(0);
});

test("a two-clip result is held: nothing downloads or saves", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () =>
		finished({
			data: [
				{ url: resultUrl, format: "mp4" },
				{ url: `${resultUrl}&second`, format: "mp4" },
			],
		});
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "unsupported" });
	expect(transfers).toBe(0);
});

// Rule 5: Kling v3 Omni's page says "typically" generation.task, so either label is accepted.
test("kling-v3-omni accepts a generation.task acknowledgement too", async () => {
	submit = () => acknowledged({ object: "generation.task" });
	const { jobs } = await queueOnce(textRequest(omni, starts[omni]));
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(posts).toHaveLength(1);
});

test.each([
	[v26, { object: "generation.task" }],
	[turbo, { object: "generation.task" }],
	[v26, { status: "unexpected" }],
	[turbo, { status: null }],
	[v26, { error: null }],
] as const)(
	"%s holds an acknowledgement outside its rule 6 criteria for lookup: %o",
	async (target, edit) => {
		submit = () => acknowledged(edit);
		const { jobs } = await queueOnce(textRequest(target, starts[target]));
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		expect(posts).toHaveLength(1);
	},
);

test("each composer starts on its largest offered tier at 16:9, 5 s, audio and watermark off", () => {
	for (const target of models) {
		const row = derivedVideoRows.row(key(target) as never);
		if (!row) throw new Error(`Missing ${target}.`);
		expect(createDerivedVideoDraft(row).options as Record<string, unknown>).toEqual(starts[target]);
	}
});

test.each([
	[v3, "4k", { mode: "4k" }],
	[v3, "16 seconds", { duration: 16 }],
	[v3, "2 seconds", { duration: 2 }],
	[v3, "4:3", { aspect_ratio: "4:3" }],
	[v3, "multi-shot", { multi_shot: true }],
	[v3, "a negative prompt", { metadata: { negative_prompt: "blur" } }],
	[v3, "a forged D4 value", { disable_nsfw: true }],
	[v3, "a resolution", { resolution: "1080p" }],
	[v26, "7 seconds", { duration: 7 }],
	[v26, "4k", { mode: "4k" }],
	[v26, "audio in std mode", { mode: "std", audio: true }],
	[turbo, "audio", { audio: false }],
	[turbo, "a mode", { mode: "pro" }],
	[turbo, "4K", { resolution: "4k" }],
	[omni, "4:3", { aspect_ratio: "4:3" }],
	[omni, "4k 16:9", { mode: "4k", aspect_ratio: "16:9" }],
	[omni, "4k 9:16", { mode: "4k", aspect_ratio: "9:16" }],
	[omni, "4k 1:1", { mode: "4k", aspect_ratio: "1:1" }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		textRequest(target, { ...starts[target], ...edit }),
		"review",
	);
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("Kling v3 Omni reviews and sends 9:16 with unknown-price consent", async () => {
	const options = { ...modeStart, mode: "std", aspect_ratio: "9:16" };
	const { reviewed, id } = await queueOnce(textRequest(omni, options));
	const body = { ...options, disable_nsfw: false, model: omni, prompt };
	expect(reviewed.preview).toEqual({
		...body,
		client_business_id: "[Siluet assigns a correlation ID at Queue]",
	});
	expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "unsupported-model" });
	expect(reviewed.requiresConsent).toBe(true);
	expect(rawPosts).toEqual([JSON.stringify({ ...body, client_business_id: `siluet-${id}` })]);
});

test("v2.6 queues audio in pro mode, and v3 and Turbo queue their other cells", async () => {
	for (const [target, options] of [
		[v26, { duration: 10, mode: "pro", aspect_ratio: "1:1", audio: true, watermark: true }],
		[v3, { duration: 15, mode: "std", aspect_ratio: "9:16", audio: true, watermark: false }],
		[turbo, { duration: 3, resolution: "720p", aspect_ratio: "1:1", watermark: true }],
	] as const) {
		rawPosts = [];
		const { id } = await queueOnce(textRequest(target, options));
		expect(rawPosts).toEqual([
			JSON.stringify({
				...options,
				disable_nsfw: false,
				model: target,
				prompt,
				client_business_id: `siluet-${id}`,
			}),
		]);
		await runtime?.close();
		runtime = undefined;
	}
});

test("Kling's 2,500-character prompt queues, and 2,501 is refused; Turbo takes 3,072", async () => {
	runtime = await open();
	for (const [target, length, ok] of [
		[v3, 2500, true],
		[v3, 2501, false],
		[turbo, 3072, true],
		[turbo, 3073, false],
	] as const) {
		const input = parseDerivedVideoRequest(
			{
				...textRequest(target, starts[target]),
				draft: {
					model: target,
					operation: "text-to-video",
					prompt: "a".repeat(length),
					options: starts[target],
				},
			},
			"review",
		);
		const reviewed = input && (await runtime.queue.review("owner", input));
		if (ok) expect(reviewed).toHaveProperty("token");
		else expect(reviewed).not.toHaveProperty("token");
	}
	expect(requests).toEqual([]);
});

// One representative Queue case for batch 2's stale notes; each row's own binding is checked in
// video-rows.test.ts.
test("a stale container or count note leaves the row Review-only, and Queue sends nothing", async () => {
	const stale = (edit: "containerNote" | "countNote") => ({
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			const note = row?.[edit];
			return note ? ({ ...row, [edit]: { ...note, page: "0".repeat(64) } } as typeof row) : row;
		},
	});
	for (const [edit, blocker] of [
		["containerNote", containerNoteBlocker],
		["countNote", countNoteBlocker],
	] as const) {
		runtime = await open(stale(edit));
		const { reviewed, click } = await review(runtime, textRequest(v3, starts[v3]));
		expect(reviewed.blockers).toContain(blocker);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await runtime.close();
		runtime = undefined;
	}
	expect(requests).toEqual([]);
});
