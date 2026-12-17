// Rule 6 (batch 2): legacy Kling's seven D2 fixtures on its representative `kling-v3`, on the `mode`
// wire with business-ID recovery, the acknowledgement its paid check settled (`object: "video"`, a
// matching `task_id` and an empty `status`) and open-absent D4, then descriptor fixtures for
// `kling-v2-6` and `kling-3.0-turbo` (rule 6) and `kling-v3-omni` (rule 5). Each ID's
// acknowledgement and status reads are its own redacted paid-check responses, with the business ID
// Queue assigned; only the result link is replaced by a fixture CDN link. Offline fixtures only.
// The Flash starting frame uses the same D2 cases with a synthetic generation.task acknowledgement.
// The text check’s video label exercises manual recovery only on this operation.
// Omni uses the guide's paired example for D2. Rule 5 permits both labels on its frame keys.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { installLegacyToapis } from "../../../../../tests/fixtures/legacy-toapis";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { unknownVideoPriceAcceptance } from "../../../shared/video-studio/seedance-review";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import turboCheck from "../../providers/toapis/kling-3.0-turbo.check.json";
import flashCheck from "../../providers/toapis/kling-4.0-flash.check.json";
import v26Check from "../../providers/toapis/kling-v2-6.check.json";
import v3Check from "../../providers/toapis/kling-v3.check.json";
import omniCheck from "../../providers/toapis/kling-v3-omni.check.json";
import inventory from "../../providers/toapis/video-rows-inventory.json";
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
import { reviewVideo, seedVideoAccess, settle } from "./toapis-video.fixture";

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
const flash = "kling-4.0-flash";
const recordings = { ...checks, [flash]: flashCheck };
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
const first = "https://first.example.org/image?sig=x%2By#crop";
const last = "https://second.example.org/last?sig=z";
const privateData =
	/first\.example|second\.example|sig=|#crop|private-echo|violet streaks|cobalt-tide/;
const start = "first-frame-to-video";
const pair = "first-and-last-frame-to-video";
function frameRequest(target: Model, operation: typeof start | typeof pair) {
	const frames = operation === start ? [first] : [first, last];
	const base = textRequest(target, {
		duration: 5,
		...(target === turbo ? { resolution: "720p" } : { mode: "std" }),
		...(target === v3 && { audio: true }),
		watermark: true,
	});
	return {
		...base,
		operationKey: { ...base.operationKey, operation },
		draft: { ...base.draft, operation, frames: frames.map((f) => ` ${f} `) },
	};
}

const httpFirst = first.replace("https:", "http:");
const upgraded = httpFirst.replace("http:", "https:").split("#")[0];
const flashBase = textRequest(flash, { duration: 5, watermark: true });
const flashFrame = {
	...flashBase,
	operationKey: { ...flashBase.operationKey, operation: start },
	draft: { ...flashBase.draft, operation: start, frames: [`  ${httpFirst}  `] },
};

const negativeWire = "metadata.negative_prompt";
const negative = "Avoid violet streaks <<<image_9>>> https://example.net/hide?sig=negative";
function omniFrame(operation: typeof start | typeof pair) {
	const paired = operation === pair;
	const base = textRequest(omni, {
		...modeStart,
		[negativeWire]: paired ? `  ${negative}  ` : "  ",
	});
	return {
		...base,
		operationKey: { ...base.operationKey, operation },
		draft: {
			...base.draft,
			operation,
			prompt: paired ? "  Transition from <<<image_1>>> to <<<image_2>>>  " : "Animate {{image_1}}",
			frames: paired ? [` ${httpFirst} `, last] : [httpFirst],
		},
	};
}
const omniPair = omniFrame(pair);
const omniStart = omniFrame(start);
const frameCases = [
	["Flash starting frame", flashFrame],
	["Omni frame pair", omniPair],
] as const;

const decimal = { "metadata.cfg_scale": 0.6789 };
function legacyRepresentative(name: string, run: (request: Request) => Promise<void>) {
	for (const request of [
		textRequest(v3, starts[v3]),
		frameRequest(v3, start),
		frameRequest(v3, pair),
	])
		test(`${request.operationKey.operation} · ${name}`, async () => {
			await run({
				...request,
				draft: { ...request.draft, options: { ...request.draft.options, ...decimal } },
			});
			expect(posts[0].metadata).toEqual({ cfg_scale: 0.6789 });
		});
}

function representative(name: string, run: (request: Request) => Promise<void>) {
	legacyRepresentative(name, run);
	for (const [label, request] of frameCases) test(`${label} · ${name}`, () => run(request));
}

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let requests: string[];
let transfers: string[];
let model: keyof typeof recordings;
let resolvedHosts: string[];
let business: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response | Promise<Response>;
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
/** The model's recorded acknowledgement: `video`, a matching `task_id` and an empty status. */
const acknowledged = (edit: Record<string, unknown> = {}, http = 200) =>
	Response.json({ ...recordings[model].acknowledgement.body, ...edit }, { status: http });
/** A recorded read, carrying the business ID Queue sent in place of the check's own. */
const recordedRead = (index: number, edit: Record<string, unknown> = {}) => {
	const { body, billing } = recordings[model].reads.at(index) as (typeof v3Check.reads)[number];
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
	transfers = [];
	resolvedHosts = [];
	model = v3;
	business = "";
	submit = () => (model === flash ? acknowledged({ object: "generation.task" }) : acknowledged());
	status = () => recordedRead(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await seedVideoAccess(db, credential, now, Object.keys(recordings));
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows, feeds = async () => price) {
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
			resolve: async (host) => {
				resolvedHosts.push(host);
				return "93.184.216.34";
			},
			request: async (url, init) => {
				transfers.push(url.pathname + url.search);
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds },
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

function review(api: Awaited<ReturnType<typeof open>>, draft: Request) {
	model = draft.operationKey.model as keyof typeof recordings;
	return reviewVideo(api.queue, draft);
}

async function queueOnce(draft: Request = textRequest(v3, starts[v3])) {
	runtime = await open();
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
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
		...(target === v3 || target === v26
			? [
					"kling-v3 is the offline representative for Prompt adherence. The paid check did not test this setting.",
				]
			: []),
		...(target === v26
			? ["These settings are contract-covered and were not tested individually on this model."]
			: []),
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
					: target === v26
						? `Same request path as verified kling-v3 on ToAPIs. ${read(target)} Siluet checked the reply and file format with a paid text request on this model.`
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
			...(target === v3 || target === v26 ? ["Prompt adherence omitted (default 0.5)."] : []),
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
		expect(transfers).toEqual([resultPath]);
		expect(posts).toHaveLength(1);
	},
);

// 2. Confirmed rejection: the open-absent `disable_nsfw` refused after one POST.
representative(
	"a disable_nsfw rejection is confirmed after one POST and replays without a second",
	async (request) => {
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
		const { jobs, queue, id, click } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
		expect(posts).toEqual([expect.objectContaining({ disable_nsfw: false })]);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
		expect(transfers).toEqual([]);
	},
);

// 3. Uncertain submission: a lost reply, or one that misses the settled shape.
representative(
	"a lost acknowledgement recovers only by the matching business ID, never resubmitted",
	async (request) => {
		submit = () => new Response(null, { status: 502 });
		const { jobs, id, click, queue } = await queueOnce(request);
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
	},
);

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
representative("async-submit throttling records a provider cooldown", async (request) => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
		);
	const { jobs } = await queueOnce(request);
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
representative("an expired result makes no download request", async (request) => {
	const api = await queueOnce(request);
	now += 10_000;
	status = () => finished({ expired: true });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toEqual([]);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
representative(
	"a failed CDN transfer retries on the same task and saves once the clip is reachable",
	async (request) => {
		media = () => new Response(null, { status: 404 });
		const api = await queueOnce(request);
		status = () => finished();
		now += 10_000;
		await api.jobs.refresh(api.id);
		await settle(api);
		for (const wait of [30_000, 120_000]) {
			now += wait;
			api.autoSave.start();
			await settle(api);
		}
		expect(transfers).toEqual(Array(3).fill(resultPath));
		expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
		media = clip;
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(transfers).toEqual(Array(4).fill(resultPath));
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	},
);

// 7. Replay across restart.
representative(
	"a claimed request replays after restart without its credential or row",
	async (request) => {
		const { id, click, jobs } = await queueOnce(request);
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
		expect(transfers).toEqual([]);
	},
);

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
	expect(transfers).toEqual([]);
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
	expect(transfers).toEqual([]);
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
	[omni, "the legacy adherence setting", decimal],
	[turbo, "the legacy adherence setting", decimal],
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

// G11b. Each frame key replays only its own historical response record.
for (const [target, operation] of [
	[v3, start],
	[v3, pair],
	[v26, start],
	[turbo, start],
] as const) {
	test(`${target} ${operation} signs the charge, evidence and Save limits and sends only the reviewed roles`, async () => {
		runtime = await open();
		const request = frameRequest(target, operation);
		const { click, reviewed } = await review(runtime, request);
		expect(reviewed).toMatchObject({
			access: { state: "listed" },
			quote: { status: "unknown" },
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			blockers: [],
		});
		const { wording } = reviewed;
		expect(wording.d4).toEqual([d4Disclosure("toapis")]);
		expect(wording.output).toContain(unstatedCountDisclosure);
		expect(wording.output).toContain(checkedContainerDisclosure);
		expect(wording.routing).toContain(pages[target].sha256);
		expect(wording.routing).toContain("kling-v3");
		expect(wording.routing?.includes("not tested individually")).toBe(target !== v3);
		expect(wording.routing).toMatch(
			/2026-12-14.*December 9.*toapis\.com.*MP4.*acknowledgement.*api\.toapis\.com/,
		);
		expect(wording.selection).toBe(
			target === turbo ? "Selected output · 720p" : "Selected output · Mode std",
		);
		expect(wording.samePath).toContain(`${target} · ${operation} · 5 seconds`);
		if (target !== turbo) expect(wording.samePath).toContain("This mode requests 720p.");
		expect(wording.scalarOptions?.join(" ")).toContain("Watermark is on");
		expect(wording.references?.join(" ")).toMatch(/JPEG.*PNG.*300.*2:5.*5:2/);
		expect(wording.references?.join(" ")).toContain(
			target === turbo ? "50 MB" : target === v26 ? "10 MB" : "10–50 MB",
		);
		expect(wording.framing).toContain(
			target === turbo
				? "automatically follows the starting frame"
				: "Siluet infers automatic framing",
		);
		expect(JSON.stringify(wording)).not.toMatch(/×|dimensions|higher tier/);
		if (target === turbo)
			expect(wording.samePath).toMatch(
				/no audio setting.*text check returned an audio track.*silence is not guaranteed.*2,500 characters/i,
			);
		if (target === v3) expect(wording.samePath).toMatch(/Audio is on.*Sound rate/);
		if (target === v26) expect(wording.samePath).toContain("Audio is off");
		if (operation === pair) expect(wording.framing).toMatch(/matching shapes.*pro/);
		expect(reviewed.preview).toMatchObject({ prompt: "[Prompt hidden]" });
		expect(wording.save).toMatch(
			new RegExp(
				`${target === v26 ? 10 : 15} seconds.*1 second.*64 MiB.*1,920.*2,073,600.*AVC.*AAC-LC`,
			),
		);
		expect(reviewed.frames).toEqual(
			["Starting frame · first.example.org", "Ending frame · second.example.org"].slice(
				0,
				request.draft.frames.length,
			),
		);
		expect(JSON.stringify(reviewed.preview)).not.toMatch(/sig=|#crop/);
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(requests).toEqual([]);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw Error("Missing claim.");
		const id = claim.jobId;
		expect(posts).toEqual([
			{
				model: target,
				prompt,
				...request.draft.options,
				...(target === v26 && { audio: false }),
				disable_nsfw: false,
				client_business_id: `siluet-${id}`,
				image_with_roles: request.draft.frames.map((f, i) => ({
					url: f.trim(),
					role: i === 0 ? "first_frame" : "last_frame",
				})),
			},
		]);
		const job = await db.use((c) =>
			c.get<{ video_terms: string; contract: string; save_seconds: number }>(
				sql`SELECT * FROM image_job WHERE id=${id}`,
			),
		);
		expect(JSON.stringify(job)).not.toMatch(privateData);
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				wording.samePath,
				wording.routing,
				wording.framing,
				wording.output,
				wording.save,
				d4Disclosure("toapis"),
			]),
		);
		expect(job?.save_seconds).toBe(target === v26 ? 10 : 15);
		expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
			operationKey: request.operationKey,
			frames: operation === start ? ["start"] : ["start", "end"],
			submitObjects: ["video"],
			container: "checked",
		});
		now += 15000;
		status = () => finished();
		await runtime.jobs.refresh(id);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "settled", credits: checks[target].reads.at(-1)?.billing.credits },
		});
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		expect(transfers).toEqual([resultPath]);
	});
}

for (const operation of [start, pair] as const) {
	const request = frameRequest(v3, operation);
	test(`${operation} rejects changed links, stale access, withdrawal and legacy credentials before dispatch`, async () => {
		runtime = await open();
		const { click } = await review(runtime, request);
		for (const draft of [
			{ ...click.draft, prompt: " " },
			{ ...click.draft, frames: [last, first] },
			{ ...click.draft, frames: request.draft.frames.map((f) => `${f.trim()}different`) },
			{ ...click.draft, options: { ...click.draft.options, ...decimal } },
			{ ...click.draft, options: { ...click.draft.options, mode: "pro" } },
			{ ...click.draft, options: { ...click.draft.options, audio: false } },
		])
			expect(await runtime.queue.submit("owner", { ...click, draft })).toHaveProperty("error");
		expect(await runtime.queue.submit("owner", { ...click, acknowledgeD4: true })).toMatchObject({
			error: "invalid",
		});
		const candidate = derivedVideoRows.row(click.key);
		let lookups = 0;
		const withdrawn = await createDerivedVideoQueue(
			db,
			createVideoAccess(db, providerStore(db)),
			runtime.jobs.dispatchVideo,
			{
				rows: { ...derivedVideoRows, row: () => (lookups++ === 0 ? candidate : undefined) },
				now: () => now,
				feeds: async () => price,
			},
		);
		expect(await withdrawn.submit("owner", click)).toMatchObject({ error: "stale" });
		now += inventoryFreshMs;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		now -= inventoryFreshMs;
		await db.use((c) =>
			c.run(sql`UPDATE provider_inventory SET models='["kling-v3-omni"]' WHERE scope='video'`),
		);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await db.use((c) =>
			c.run(sql`UPDATE provider_credential SET revision=0 WHERE provider='toapis'`),
		);
		await installLegacyToapis(db, credential, now);
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET models=${JSON.stringify(models)},origin='https://toapis.com' WHERE scope='video'`,
			),
		);
		expect((await review(runtime, request)).reviewed.blockers.length).toBeGreaterThan(0);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
	});
	test(`${operation} checks the guide and catalog again after asynchronous pricing at Review and claim`, async () => {
		runtime = await open();
		const { click } = await review(runtime, request);
		const guide = inventory.text.find((row) => row.model === v3);
		if (!guide) throw Error(v3);
		const original = { ...guide };
		const catalog = sources.pages.catalog.sha256;
		for (const change of [
			() => {
				guide.source += ".stale";
			},
			() => {
				guide.sha256 = "0".repeat(64);
			},
			() => {
				sources.pages.catalog.sha256 = "0".repeat(64);
			},
		]) {
			const queue = await createDerivedVideoQueue(
				db,
				createVideoAccess(db, providerStore(db)),
				runtime.jobs.dispatchVideo,
				{
					now: () => now,
					feeds: async () => {
						change();
						return price;
					},
				},
			);
			const restore = () => {
				Object.assign(guide, original);
				sources.pages.catalog.sha256 = catalog;
			};
			try {
				expect(await queue.review("owner", click)).toMatchObject({
					blockers: [expect.stringContaining("current evidence")],
				});
				restore();
				expect(await queue.submit("owner", click)).toMatchObject({
					error: "stale",
					review: { blockers: [expect.stringContaining("current evidence")] },
				});
			} finally {
				restore();
			}
		}
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
	});
	test(`${operation} keeps the submitted result contract and status cooldown after restart and re-pin`, async () => {
		const api = await queueOnce(request);
		now += 15000;
		status = () => new Response(null, { status: 429, headers: { "Retry-After": "60" } });
		await api.jobs.refresh(api.id);
		const saved = sources.pages.catalog.sha256;
		try {
			sources.pages.catalog.sha256 = "a".repeat(64);
			const reopened = await restart();
			expect(await reopened.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
			status = () => finished({ data: [{}] });
			now += 30000;
			await reopened.jobs.refresh(api.id);
			expect(reads).toEqual([taskId]);
			now += 31000;
			await reopened.jobs.refresh(api.id);
			await settle(reopened);
			expect((await reopened.jobs.list())[0]).toMatchObject({
				library: "unsupported",
				retryable: false,
			});
			expect(reads).toEqual([taskId, taskId]);
			expect(posts).toHaveLength(1);
			expect(transfers).toEqual([]);
		} finally {
			sources.pages.catalog.sha256 = saved;
		}
	});
	test(`${operation} refuses an error member even if null and cannot recover on another revision`, async () => {
		submit = () => acknowledged({ error: null });
		const { id, jobs } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		await providerStore(db).save("toapis", "rotated", now, false, 1);
		now += 15000;
		await jobs.lookup(id);
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
	});
	test(`${operation} recovers by exact echo after restart and pauses on a conflicting read`, async () => {
		submit = () => acknowledged({ object: "generation.task" });
		const { id, click } = await queueOnce(request);
		const { jobs, queue } = await restart();
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		for (const client_business_id of [undefined, "other", business]) {
			now += 15000;
			status = () => recordedRead(0, { client_business_id });
			await Promise.all([jobs.lookup(id), jobs.lookup(id)]);
			expect((await jobs.list())[0].state).toBe(
				client_business_id === business ? "running" : "unknown",
			);
		}
		now += 15000;
		status = () => recordedRead(0, { object: "video" });
		await jobs.refresh(id);
		expect((await jobs.list())[0]).toMatchObject({ tracking: "paused" });
		expect(reads).toEqual([business, business, business, taskId]);
		expect(posts).toHaveLength(1);
	});

	// Both v3 frame operations share the refusal and result readers.
	if (operation !== start) continue;

	test.each([
		["invalid_private_assets", 400, false],
		["unsupported_value", 400, false],
		["content_policy_violation", 400, false],
		["invalid_private_assets", 400, true],
		["insufficient_quota", 429, false],
	] as const)(
		`${operation} classifies %s on HTTP %d (task conflict %p)`,
		async (code, http, conflict) => {
			submit = () =>
				Response.json(
					{
						error: { code, message: first },
						...(conflict && { id: taskId }),
					},
					{ status: http },
				);
			const { jobs } = await queueOnce(request);
			const job = (await jobs.list())[0];
			const uncertain = conflict || http !== 400;
			expect(job).toMatchObject({
				state: uncertain ? "unknown" : "rejected",
				canLookup: uncertain,
			});
			expect(JSON.stringify(job)).not.toMatch(privateData);
			expect(requests).toEqual([`POST ${endpoint}`]);
		},
	);
	const backupPath = "/alternate.mp4";
	const backup = `https://${cdnHost}${backupPath}`;
	test.each([
		["missing", { format: "mp4" }],
		["unusable", { url: "http://cdn.example.net/kling.mp4", format: "mp4" }],
		["missing with a fallback", { fallback_url: backup, format: "MP4" }],
	] as const)(`${operation} offers Retry when the primary URL is %s`, async (_, item) => {
		const api = await queueOnce(request);
		now += 15000;
		status = () => finished({ data: [item] });
		await api.jobs.refresh(api.id);
		await api.autoSave.idle();
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "failed",
			retryable: true,
			billing: { status: "settled", credits: "36" },
		});
		expect(transfers).toEqual([]);
		expect(await createGallery(db).list()).toHaveLength(0);
		now += 15000;
		status = () => finished();
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(transfers).toEqual([resultPath]);
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	});
	test(`${operation} saves through the same item’s fallback only after a failed primary transfer`, async () => {
		const api = await queueOnce(request);
		now += 15000;
		status = () => finished({ data: [{ url: resultUrl, format: "mp4", fallback_url: backup }] });
		media = () => (transfers.length === 1 ? new Response(null, { status: 404 }) : clip());
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(transfers).toEqual([resultPath, backupPath]);
		expect(reads).toEqual([taskId]);
		expect(posts).toHaveLength(1);
	});

	test("an expired malformed Kling result ends Retry even after a later valid Refresh", async () => {
		const api = await queueOnce(request);
		now += 15000;
		status = () => finished({ data: [{ format: "mp4" }] });
		await api.jobs.refresh(api.id);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
		now += 15000;
		status = () => finished({ expired: true, data: [{}] });
		await api.jobs.refresh(api.id);
		now += 15000;
		status = () => finished({ data: [{ format: "mp4" }] });
		await api.jobs.refresh(api.id);
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "unsupported",
			retryable: false,
			message:
				"The provider did not return a video result Gallery can save. Check provider history.",
		});
		now += 15000;
		status = () => finished();
		await api.jobs.refresh(api.id);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "unsupported", retryable: false });
		expect(await api.autoSave.retry(api.id)).toBe(false);
		expect(transfers).toEqual([]);
		expect(posts).toHaveLength(1);
	});

	test("a malformed Refresh stops a Kling Save during the primary GET", async () => {
		const api = await queueOnce(request);
		const started = Promise.withResolvers<void>();
		const primary = Promise.withResolvers<Response>();
		media = () => {
			started.resolve();
			return transfers.length === 1 ? primary.promise : clip();
		};
		status = () => finished({ data: [{ url: resultUrl, fallback_url: backup }] });
		now += 15000;
		await api.jobs.refresh(api.id);
		await started.promise;
		try {
			now += 15000;
			status = () => finished({ data: [{ fallback_url: "invalid" }] });
			await api.jobs.refresh(api.id);
		} finally {
			primary.resolve(new Response(null, { status: 404 }));
		}
		await api.autoSave.idle();
		expect(transfers).toEqual([resultPath]);
		expect(await imageJobStore(db).get(api.id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(await createGallery(db).list()).toHaveLength(0);
	});

	test.each(["before expiry", "at status completion", "during primary GET"])(
		"Retry keeps the original Kling deadline (%s)",
		async (timing) => {
			const api = await queueOnce(request);
			now += 15000;
			const expires = now + 16000;
			status = () =>
				recordedRead(-1, {
					expires_at: expires / 1000,
					result: { type: "video", data: [{ format: "mp4" }] },
				});
			await api.jobs.refresh(api.id);
			now = expires - 1;
			status = () => {
				if (timing === "at status completion") now = expires;
				return finished({ data: [{ url: resultUrl, fallback_url: backup }] });
			};
			media = () => {
				if (timing !== "during primary GET" || transfers.length > 1) return clip();
				now = expires;
				return new Response(null, { status: 404 });
			};
			expect(await api.autoSave.retry(api.id)).toBe(true);
			await settle(api);
			expect(reads).toEqual([taskId, taskId]);
			expect(transfers).toEqual(timing === "at status completion" ? [] : [resultPath]);
			expect((await api.jobs.list())[0]).toMatchObject({
				library: timing === "before expiry" ? "saved" : "expired",
				expiresAt: expires,
				retryable: false,
				billing: { status: "settled", credits: "36" },
			});
			expect(posts).toHaveLength(1);
		},
	);

	test.each(
		[
			[],
			[null],
			[[]],
			["malformed"],
			[{}],
			[{ bad: true }],
			[{ fallback_url: "invalid" }],
			[{ format: "mp4", fallback_url: "http://cdn.example.net/alternate" }],
			[{ url: 42, format: "mp4" }],
			[{ url: resultUrl, fallback_url: 42 }],
			[{ url: resultUrl, format: "mp4" }, { url: backup }],
			[{ url: resultUrl, format: "mp4" }, null],
			[{ url: resultUrl, format: "mov" }],
			[{ format: "mov", fallback_url: backup }],
			[{ url: resultUrl, format: " mp4" }],
			[{ url: resultUrl, format: 1 }],
		]
			.map((data): Record<string, unknown> => ({ type: "video", data }))
			.concat([{ type: "image", data: [{ url: resultUrl }] }, { data: [{ url: resultUrl }] }]),
	)(`${operation} blocks download before inspecting unsupported results %p`, async (result) => {
		const api = await queueOnce(request);
		now += 15000;
		status = () => recordedRead(-1, { result });
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			retryable: false,
			library: "unsupported",
			billing: { status: "settled", credits: "36" },
		});
		expect(transfers).toEqual([]);
		expect(posts).toHaveLength(1);
	});
}

for (const [target, seconds, operation] of [
	[v26, 11, start],
	[v3, 16, start],
	[v3, 16, pair],
	[turbo, 16, start],
	[flash, 21, start],
	[omni, 16, pair],
] as const)
	test.each([true, false])(
		`${target} ${operation} accepts exactly ${seconds}s including rounding, one tick over=%p`,
		async (over) => {
			const path = "moov/trak#0/edts/elst";
			const edge = retimeClip(h264Aac(), seconds, 2);
			media = () =>
				new Response(
					over ? setField(edge, path, 8, payload(edge, path).readUInt32BE(8) + 1) : edge,
				);
			const draft =
				target === flash
					? structuredClone(flashFrame)
					: target === omni
						? omniFrame(operation)
						: frameRequest(target, operation);
			if (target !== v26) draft.draft.options.duration = 3;
			if (target === v3) draft.draft.options.audio = operation === pair;
			const api = await queueOnce(draft);
			now += 15000;
			status = () => finished({ data: [{ url: resultUrl, format: null }] });
			await api.jobs.refresh(api.id);
			await settle(api);
			expect((await api.jobs.list())[0]).toMatchObject({
				library: over ? "unsupported" : "saved",
				billing: { status: "settled" },
			});
			expect(transfers).toEqual([resultPath]);
		},
	);

test.each([
	[undefined, "unknown"],
	[{ status: "settled", credits: "2" }, "settled"],
	[{ status: "settled", cost_usd: "0.02" }, "settled"],
	[{ status: "refunded", credits: "0" }, "unknown"],
	[{ status: "refunded", credits: "0", cost_usd: "0.01" }, "unknown"],
	[{ status: "refunded", credits: "0", cost_usd: "0.00" }, "refunded"],
] as const)(
	"Kling keeps settlement separate from a failed task and requires both zero amounts for refund (%p)",
	async (billing, expected) => {
		const api = await queueOnce(frameRequest(v3, pair));
		now += 15000;
		status = () =>
			recordedRead(0, {
				status: "failed",
				billing,
				error: { reason: "reference_media_unreadable", message: first },
			});
		await api.jobs.refresh(api.id);
		const job = (await api.jobs.list())[0];
		expect(job).toMatchObject({ state: "failed", billing: { status: expected } });
		expect(JSON.stringify(job)).not.toMatch(privateData);
		expect(JSON.stringify(job)).not.toContain("reference_media_unreadable");
		expect(transfers).toEqual([]);
	},
);

legacyRepresentative(
	"a reviewed fractional Prompt adherence survives wire validation and automatic Save",
	async (request) => {
		const api = await queueOnce(request);
		expect(api.reviewed.wording.scalarOptions).toContain("Prompt adherence 0.6789.");
		expect(api.reviewed.preview).toMatchObject({ metadata: { cfg_scale: 0.6789 } });
		expect(api.reviewed.quote).toMatchObject({ status: "unknown", reason: "unsupported-model" });
		expect(Object.hasOwn(posts[0], "metadata.cfg_scale")).toBe(false);
		const job = await db.use((c) =>
			c.get<{ video_terms: string }>(sql`SELECT video_terms FROM image_job WHERE id=${api.id}`),
		);
		expect(job?.video_terms).not.toContain("0.6789");
		status = () => finished();
		now += 15000;
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
		expect(posts).toHaveLength(1);
	},
);

for (const request of [
	textRequest(v26, starts[v26]),
	textRequest(v3, starts[v3]),
	frameRequest(v26, start),
	frameRequest(v3, start),
	frameRequest(v3, pair),
]) {
	const { model, operation } = request.operationKey;
	test(`${model} ${operation} signs explicit 0.5 separately from omission`, async () => {
		runtime = await open();
		const omitted = await review(runtime, request);
		const explicit = await review(runtime, {
			...request,
			draft: { ...request.draft, options: { ...request.draft.options, "metadata.cfg_scale": 0.5 } },
		});
		expect(omitted.reviewed.wording.scalarOptions).toContain(
			"Prompt adherence omitted (default 0.5).",
		);
		expect(omitted.reviewed.preview).not.toHaveProperty("metadata");
		expect(explicit.reviewed.wording.scalarOptions).toContain("Prompt adherence 0.5.");
		expect(explicit.reviewed.preview).toMatchObject({ metadata: { cfg_scale: 0.5 } });
		for (const [signed, changed] of [
			[omitted, explicit],
			[explicit, omitted],
		]) {
			expect(
				await runtime.queue.submit("owner", {
					...signed.click,
					draft: changed.click.draft,
				}),
			).toMatchObject({ error: "invalid" });
		}
		expect(
			await runtime.queue.submit("owner", { ...explicit.click, acceptUnknown: false }),
		).toHaveProperty("error");
		expect(posts).toHaveLength(0);
	});
}

const flashBilling = { status: "settled", credits: "56.4", usd: "0.282" };
const omniBilling = { status: "settled", credits: "36", usd: "0.18" };

for (const request of [omniStart, omniPair]) {
	const paired = request === omniPair;
	test(`Omni ${request.operationKey.operation} binds its own texts, roles, settings and consent to one POST`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		runtime = await open();
		const { reviewed, click } = await review(runtime, request);
		const labels = [
			"Starting frame · first.example.org",
			"Ending frame · second.example.org",
		].slice(0, paired ? 2 : 1);
		expect(reviewed).toMatchObject({
			access: { state: "listed" },
			quote: { status: "unknown" },
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			blockers: [],
			frames: labels,
			wording: { acceptance: unknownVideoPriceAcceptance, d4: [d4Disclosure("toapis")] },
			preview: {
				prompt: "[Prompt hidden]",
				metadata: {
					image_list: labels.map((image_url, index) => ({
						image_url,
						type: index === 0 ? "first_frame" : "end_frame",
					})),
					...(paired && { negative_prompt: "[Negative prompt hidden]" }),
				},
				client_business_id: "[Siluet assigns a correlation ID at Queue]",
			},
		});
		expect(reviewed).not.toHaveProperty("requiresTerms");
		expect(JSON.stringify(reviewed)).not.toMatch(/sig=|#crop/);
		expect(reviewed.wording.scalarOptions?.join(" ")).toContain(
			paired ? "Avoid violet streaks <<<image_9>>> [URL hidden]" : "Negative prompt omitted",
		);
		if (!paired) expect(reviewed.preview).not.toHaveProperty("metadata.negative_prompt");
		const { queue } = runtime;
		expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const other = await review(runtime, paired ? omniStart : omniPair);
		expect(await queue.submit("owner", { ...other.click, token: reviewed.token })).toEqual({
			error: "invalid",
		});
		const { draft } = click;
		const frames = request.draft.frames;
		for (const edit of [
			{ prompt: `${draft.prompt} slowly` },
			{ frames: frames.with(0, frames[0].replace("#crop", "#new")) },
			...(paired ? [{ frames: frames.toReversed() }, { frames: frames.with(1, `${last}2`) }] : []),
			...Object.entries({
				[negativeWire]: "Avoid clouds",
				mode: "std",
				duration: 15,
				aspect_ratio: "1:1",
				audio: true,
				watermark: true,
			}).map(([name, value]) => ({ options: { ...draft.options, [name]: value } })),
		])
			expect(await queue.submit("owner", { ...click, draft: { ...draft, ...edit } })).toEqual({
				error: "invalid",
			});
		expect(requests).toEqual([]);
		if (paired)
			submit = () =>
				acknowledged(
					{
						object: "generation.task",
						success: true,
						client_business_id: business,
						status: undefined,
					},
					202,
				);
		const claim = await queue.submit("owner", click);
		if (!("jobId" in claim)) throw Error("Missing Omni claim.");
		const id = claim.jobId;
		expect(posts).toEqual([
			{
				model: omni,
				...modeStart,
				prompt: request.draft.prompt.trim(),
				disable_nsfw: false,
				client_business_id: `siluet-${id}`,
				metadata: {
					image_list: [
						{ image_url: httpFirst, type: "first_frame" },
						...(paired ? [{ image_url: last, type: "end_frame" }] : []),
					],
					...(paired && { negative_prompt: negative }),
				},
			},
		]);
		const job = await imageJobStore(db).get(id);
		expect(job).toMatchObject({ business_id: business, task_id: taskId, save_seconds: 15 });
		const contract = JSON.parse(job?.contract ?? "{}");
		expect(contract).toMatchObject({
			operationKey: request.operationKey,
			frames: paired ? ["start", "end"] : ["start"],
			submitObjects: expect.arrayContaining(["video", "generation.task"]),
			container: "checked",
			imageInput: { tags: labels.map(() => expect.any(String)), binding: expect.any(String) },
		});
		expect(new Set(contract.imageInput.tags).size).toBe(labels.length);
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				reviewed.wording.output,
				reviewed.wording.access,
				reviewed.wording.save,
				reviewed.wording.routing,
				d4Disclosure("toapis"),
			]),
		);
		expect(reviewed.wording.routing).toContain(pages[omni].sha256);
		expect(reviewed.wording.routing).toContain("Check submission");
		expect(await completeFrame(runtime, id)).toMatchObject({ library: "saved" });
		expect(resolvedHosts).toEqual([cdnHost]);
		expect(transfers).toEqual([resultPath]);
		expect(direct).not.toHaveBeenCalled();
	});
}

test.each(["submit", "status"])(
	"Omni withholds both prompt echoes from %s errors",
	async (phase) => {
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		const request = structuredClone(omniPair);
		request.draft.prompt += "cobalt-tide";
		const message = "private-echo cobalt-tide and violet streaks";
		if (phase === "submit")
			submit = () =>
				Response.json({ error: { code: "invalid_private_assets", message } }, { status: 400 });
		const { id, reviewed } = await queueOnce(request);
		const { jobs } = await restart();
		expect(posts[0]).toMatchObject({
			prompt: expect.stringContaining("cobalt-tide"),
			metadata: { negative_prompt: negative },
		});
		if (phase === "status") {
			status = () =>
				recordedRead(0, {
					status: "failed",
					error: { reason: "reference_media_unreadable", message },
				});
			now += 15000;
			await jobs.refresh(id);
		}
		const [job] = await jobs.list();
		expect(job.state).toBe(phase === "submit" ? "rejected" : "failed");
		expect(requests).toEqual([
			`POST ${endpoint}`,
			...(phase === "status" ? [`GET ${endpoint}/${taskId}`] : []),
		]);
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		expect(inspect(messages, { depth: null })).not.toMatch(privateData);
		expect(JSON.stringify([job, await imageJobStore(db).get(id), requests])).not.toMatch(
			privateData,
		);
		expect(JSON.stringify(reviewed.preview)).not.toMatch(/cobalt-tide|violet streaks|sig=/);
		expect(transfers).toEqual([]);
	},
);

test("Flash starting frame signs the full link and settings, then saves one acknowledged task", async () => {
	using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
	runtime = await open();
	const { reviewed, click } = await review(runtime, flashFrame);
	const label = "Starting frame · first.example.org";
	expect(reviewed).toMatchObject({
		access: { state: "listed" },
		quote: { status: "unknown" },
		requiresConsent: true,
		acceptUnknown: false,
		requiresAcknowledgement: false,
		blockers: [],
		frames: [label],
		wording: { acceptance: unknownVideoPriceAcceptance, d4: [d4Disclosure("toapis")] },
		preview: {
			prompt: "[Prompt hidden]",
			image_with_roles: [{ role: "first_frame", url: label }],
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		},
	});
	expect(reviewed).not.toHaveProperty("requiresTerms");
	expect(JSON.stringify(reviewed)).not.toMatch(/sig=|#crop/);
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	for (const edit of [
		{ frames: [httpFirst.replace("x%2By", "changed")] },
		{ frames: [httpFirst.replace("#crop", "#other")] },
		{ prompt: "Other motion" },
		{ options: { ...click.draft.options, duration: 20 } },
		{ options: { ...click.draft.options, watermark: false } },
	])
		expect(
			await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, ...edit } }),
		).toEqual({ error: "invalid" });
	expect(requests).toEqual([]);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw Error("Missing Flash claim.");
	const id = claim.jobId;
	expect(posts).toEqual([
		{
			model: flash,
			prompt,
			duration: 5,
			watermark: true,
			resolution: "720p",
			dynamic_range: "sdr",
			disable_nsfw: false,
			client_business_id: `siluet-${id}`,
			image_with_roles: [{ role: "first_frame", url: httpFirst }],
		},
	]);
	const job = await imageJobStore(db).get(id);
	expect(job).toMatchObject({ business_id: business, task_id: taskId, save_seconds: 20 });
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		operationKey: flashFrame.operationKey,
		frames: ["start"],
		submitObjects: ["generation.task"],
		container: "checked",
		imageInput: { tags: [expect.any(String)], binding: expect.any(String) },
	});
	expect(JSON.stringify(job)).not.toMatch(privateData);
	const terms = job?.video_terms ?? "";
	for (const disclosure of [
		flashCheck.page.sha256,
		"May have been submitted",
		"Check submission",
		d4Disclosure("toapis"),
		unstatedCountDisclosure,
		checkedContainerDisclosure,
	])
		expect(terms).toContain(disclosure);
	expect(await completeFrame(runtime, id)).toMatchObject({ library: "saved" });
	expect(resolvedHosts).toEqual([cdnHost]);
	expect(transfers).toEqual([resultPath]);
	expect(direct).not.toHaveBeenCalled();
});

test.each([...frameCases, ["Omni starting frame", omniStart] as const])(
	"%s checks evidence and exact access after pricing at Review and claim",
	async (_, request) => {
		const target = request.operationKey.model;
		const guide = inventory.text.find((row) => row.model === target);
		if (!guide) throw Error(target);
		const digest = guide.sha256;
		let withdraw: (() => void | Promise<void>) | undefined;
		runtime = await open(derivedVideoRows, async () => {
			await withdraw?.();
			return price;
		});
		const { click } = await review(runtime, request);
		const { queue } = runtime;
		try {
			withdraw = () => {
				guide.sha256 = "0".repeat(64);
			};
			const blocked = { blockers: [expect.stringContaining("current evidence")] };
			expect(await queue.review("owner", click)).toMatchObject(blocked);
			guide.sha256 = digest;
			expect(await queue.submit("owner", click)).toMatchObject({ error: "stale", review: blocked });
		} finally {
			guide.sha256 = digest;
		}
		// Expire the original listing while the claim is pricing under the lock.
		withdraw = () => {
			withdraw = undefined;
			now += inventoryFreshMs;
		};
		expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
		for (const state of ["stale", "absent"]) {
			if (state === "absent") {
				now -= inventoryFreshMs;
				// Replace the listing during Review. Claim already holds the installation lock.
				withdraw = async () => {
					withdraw = undefined;
					await db.use((tx) =>
						tx.run(sql`UPDATE provider_inventory SET models='["kling-4.0"]' WHERE scope='video'`),
					);
				};
			}
			const { reviewed } = await review(runtime, request);
			expect(reviewed.access).toMatchObject({ state });
			expect(reviewed.blockers.length).toBeGreaterThan(0);
			expect(await queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { access: { state }, acceptUnknown: false },
			});
		}
		// A fresh listing on a replacement key cannot authorize the old click.
		await providerStore(db).save("toapis", "rotated", now, false, 1);
		await db.use((tx) =>
			tx.run(sql`INSERT INTO provider_inventory VALUES
				('toapis','https://api.toapis.com','video',2,2,${now},'succeeded',${JSON.stringify([target])})`),
		);
		expect(await queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { access: { state: "listed" }, acceptUnknown: false },
		});
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
	},
);

for (const [label, request] of frameCases)
	test.each([
		{ id: undefined },
		{ task_id: "tsk_vid_other" },
		{ model: "kling-4.0" },
		{ client_business_id: "siluet-other" },
		{ status: "unknown" },
		{ status: null },
		{ error: null },
		{ success: false },
		{ success: 1 },
		{ object: "image" },
	])(`${label} generation.task with %p cannot establish submission`, async (edit) => {
		submit = () => acknowledged({ object: "generation.task", ...edit });
		const { jobs } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({
			state: "unknown",
			canLookup: true,
			taskId: null,
		});
		expect(requests).toEqual([`POST ${endpoint}`]);
	});

test("Omni starting frame cannot attach a matching video ID on HTTP 400", async () => {
	submit = () => acknowledged({ success: true }, 400);
	const { jobs } = await queueOnce(omniStart);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true, taskId: null });
	expect(requests).toEqual([`POST ${endpoint}`]);
});

test.each([
	["Flash", flashFrame],
	["Omni", omniStart],
] as const)(
	"%s starting frame rejects an ambiguous acknowledgement and never looks up with a replacement key",
	async (_, request) => {
		submit = () =>
			new Response(
				`{"object":"video","object":"generation.task","model":"${request.operationKey.model}","id":"${taskId}"}`,
			);
		const { jobs, id } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		await providerStore(db).save("toapis", "rotated", now, false, 1);
		now += 15000;
		await jobs.lookup(id);
		expect(requests).toEqual([`POST ${endpoint}`]);
	},
);

test.each(frameCases)(
	"%s needs manual lookup and attaches once by exact business ID after restart",
	async (_, request) => {
		// Flash cannot accept the recorded video label. Omni cannot accept it on an HTTP error.
		submit = () => acknowledged({}, request === flashFrame ? 200 : 502);
		const { id, click } = await queueOnce(request);
		const { jobs, queue } = await restart();
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		const uncertain = { state: "unknown", canLookup: true, taskId: null };
		expect((await jobs.list())[0]).toMatchObject(uncertain);
		expect(requests).toEqual([`POST ${endpoint}`]);
		const conflicts = [
			{ client_business_id: undefined },
			{ client_business_id: `${business}-other` },
			{ object: "video" },
			{ model: "kling-4.0" },
			{ task_id: "tsk_vid_other" },
			{ success: false },
			{ status: "" },
			{ id: undefined },
		];
		for (const change of conflicts) {
			status = () => recordedRead(0, change);
			now += 15000;
			await jobs.lookup(id);
			expect((await jobs.list())[0]).toMatchObject(uncertain);
		}
		status = () => recordedRead(0);
		now += 15000;
		await Promise.all([jobs.lookup(id), jobs.lookup(id)]);
		expect((await jobs.list())[0]).toMatchObject({ state: "running", taskId, canLookup: false });
		now += 15000;
		await jobs.lookup(id);
		expect(requests).toEqual([
			`POST ${endpoint}`,
			...Array(conflicts.length + 1).fill(`GET ${endpoint}/siluet-${id}`),
		]);
		for (const conflict of [
			{ object: "video" },
			{ id: "tsk_vid_other" },
			{
				status: "completed",
				result: { type: "video", data: [{ url: resultUrl, task_id: "tsk_vid_other" }] },
			},
		]) {
			status = () => recordedRead(0, conflict);
			now += 15000;
			await jobs.refresh(id);
			expect(await imageJobStore(db).get(id)).toMatchObject({
				pause_reason: "unknown-status",
				task_id: taskId,
			});
		}
		expect(reads.slice(-3)).toEqual([taskId, taskId, taskId]);
		expect(await linksFor(id)).toEqual([]);
		expect(posts).toHaveLength(1);
		expect(transfers).toEqual([]);
	},
);

const linksFor = (id: string) =>
	db.use((tx) => tx.all(sql`SELECT * FROM job_result_link WHERE job_id=${id}`));
const disclose = (id: string, role: "primary" | "alternate" = "primary") =>
	db.use((tx) =>
		tx.transaction((t) => resultLinkStore(db, () => now).disclose(t, id, { position: 1, role })),
	);

async function damageTag(id: string, damage: "invalid" | "missing" | "reversed") {
	const contract = JSON.parse((await imageJobStore(db).get(id))?.contract ?? "{}");
	const tags: string[] = contract.imageInput.tags;
	expect(tags).toHaveLength(model === omni ? 2 : 1);
	if (damage === "reversed") tags.reverse();
	else if (damage === "missing") tags.pop();
	else tags[0] = "0".repeat(64);
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${id}`),
	);
}

async function completeFrame(api: Awaited<ReturnType<typeof open>>, id: string, data?: unknown[]) {
	status = () => finished({ data });
	now += 15000;
	await api.jobs.refresh(id);
	await settle(api);
	const jobs = await api.jobs.list();
	expect(jobs).toMatchObject([
		{ state: "completed", billing: model === omni ? omniBilling : flashBilling },
	]);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	expect(JSON.stringify([jobs, await imageJobStore(db).get(id), await linksFor(id)])).not.toMatch(
		privateData,
	);
	return jobs[0];
}

for (const [label, request] of frameCases)
	test.each([
		["zero clips", [], null],
		[
			"multiple clips despite conflicting item identity",
			[{ url: resultUrl, task_id: "tsk_vid_other" }, { url: upgraded }],
			null,
		],
		["a missing tag", [{ url: resultUrl }], "missing"],
		["an invalid tag", [{ url: resultUrl }], "invalid"],
		...(request === omniPair
			? [["reordered tags", [{ url: resultUrl }], "reversed"] as const]
			: []),
	] as const)(
		`${label} keeps billing but withholds delivery after restart with %s`,
		async (_, data, damage) => {
			const { id } = await queueOnce(request);
			if (damage) await damageTag(id, damage);
			const api = await restart();
			expect(await completeFrame(api, id, [...data])).toMatchObject({
				library: "unsupported",
				retryable: false,
			});
			expect(await linksFor(id)).toEqual([]);
			expect(resolvedHosts).toEqual([]);
			expect(transfers).toEqual([]);
			expect(await createGallery(db).list()).toEqual([]);
		},
	);

for (const [label, request, echo] of [
	["Flash starting frame", flashFrame, upgraded],
	["Omni starting frame over HTTPS", omniPair, upgraded],
	["Omni ending frame", omniPair, last],
] as const)
	test.each(["primary", "fallback", "redirect"])(
		`${label} as %s stops before DNS after restart`,
		async (path) => {
			const { id } = await queueOnce(request);
			const api = await restart();
			media = () =>
				path === "redirect" ? Response.redirect(echo, 302) : new Response(null, { status: 404 });
			if (path === "primary") {
				expect(
					await completeFrame(api, id, [{ url: echo, fallback_url: resultUrl }]),
				).toMatchObject({
					library: "unsupported",
					retryable: false,
				});
				expect(await linksFor(id)).toEqual([]);
				expect(resolvedHosts).toEqual([]);
				expect(transfers).toEqual([]);
			} else {
				await completeFrame(api, id, [
					{ url: resultUrl, ...(path === "fallback" && { fallback_url: echo }) },
				]);
				expect(resolvedHosts).toEqual([cdnHost]);
				expect(transfers).toEqual([resultPath]);
				expect(await linksFor(id)).toHaveLength(1);
				expect((await disclose(id))?.url).toBe(resultUrl);
			}
			expect(await createGallery(db).list()).toEqual([]);
		},
	);

test("Flash retries through a distinct backup and keeps both encrypted links", async () => {
	submit = () =>
		acknowledged({ object: "generation.task", status: undefined, client_business_id: business });
	const api = await queueOnce(flashFrame);
	const backup = `https://${cdnHost}/backup.mp4?sig=backup`;
	media = () => (transfers.length === 1 ? new Response(null, { status: 404 }) : clip());
	expect(
		await completeFrame(api, api.id, [{ url: resultUrl, fallback_url: backup }]),
	).toMatchObject({ library: "saved" });
	expect(transfers).toEqual([resultPath, "/backup.mp4?sig=backup"]);
	expect((await disclose(api.id))?.url).toBe(resultUrl);
	expect((await disclose(api.id, "alternate"))?.url).toBe(backup);
});

test.each(frameCases)(
	"%s retains a distinct MOV without downloading it and rechecks the input proof on disclosure",
	async (_, request) => {
		const api = await queueOnce(request);
		const url = upgraded.replace("x%2By", "different");
		expect(await completeFrame(api, api.id, [{ url, format: "mov" }])).toMatchObject({
			library: "unsupported",
		});
		await restart();
		expect((await disclose(api.id))?.url).toBe(url);
		await damageTag(api.id, "invalid");
		expect(await disclose(api.id)).toBeNull();
		expect(resolvedHosts).toEqual([]);
		expect(transfers).toEqual([]);
	},
);
