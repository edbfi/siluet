// Rule 7: descriptor fixtures for the Kling 4.0 and 4.0 Flash text rows, contract-covered beside the
// verified kling-v3: business-ID recovery, `resolution` with `dynamic_range: "sdr"` sent, open-absent
// D4, the one-output count note and an acknowledgement that may carry `video` or `generation.task`,
// because each page states `generation.task` and each ID's own check was acknowledged with `video`.
// Each ID's acknowledgement and status reads are its own redacted paid-check responses, with the
// business ID Queue assigned; only the result link is replaced by a fixture CDN link. A
// contradicting acknowledgement leaves the job uncertain, a contradicting status read pauses it as
// unknown-status, and nothing is ever sent twice. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import kling4Check from "../../providers/toapis/kling-4.0.check.json";
import flashCheck from "../../providers/toapis/kling-4.0-flash.check.json";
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
import { klingTurboAudioNote } from "./derived-video/review/toapis/model-pages";

const credential = "fixture-kling4-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/kling4.mp4?sig=kling4-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const prompt = "A paper boat drifts across a still pond at dawn.";
const kling4 = "kling-4.0";
const flash = "kling-4.0-flash";
const checks = { [kling4]: kling4Check, [flash]: flashCheck } as const;
type Model = keyof typeof checks;
const models = [kling4, flash] as const;
const pages: Record<Model, { title: string; sha256: string }> = {
	[kling4]: {
		title: "Kling 4.0 API reference",
		sha256: "de80f88ac622854c553be1fd21f2c6866cb5301c96c24bd0821be4c3054db847",
	},
	[flash]: {
		title: "Kling 4.0 Flash API reference",
		sha256: "a8b6dc61d065cf588864d85ee9ca1504912faa28a20de69ccaf754a89b962e43",
	},
};
// Each composer's starting values (G16): its largest offered tier at 16:9, 5 s, watermark off.
const starts: Record<Model, Record<string, unknown>> = {
	[kling4]: { duration: 5, resolution: "1080p", aspect_ratio: "16:9", watermark: false },
	[flash]: { duration: 5, aspect_ratio: "16:9", watermark: false },
};
// What each row always sends beside the composer's options.
const fixed: Record<Model, Record<string, unknown>> = {
	[kling4]: { dynamic_range: "sdr", disable_nsfw: false },
	[flash]: { resolution: "720p", dynamic_range: "sdr", disable_nsfw: false },
};
const taskId = kling4Check.acknowledgement.body.id;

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
	const { body, billing } = checks[model].reads.at(index) as (typeof kling4Check.reads)[number];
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
	model = kling4;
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

async function queueOnce(draft: Request = textRequest(kling4, starts[kling4])) {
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

const pauseReason = async (id: string) =>
	(
		await db.use((c) =>
			c.get<{ pause_reason: string | null }>(
				sql`SELECT pause_reason FROM image_job WHERE id=${id}`,
			),
		)
	)?.pause_reason;

const output = [unstatedCountDisclosure, checkedContainerDisclosure, klingTurboAudioNote].join(" ");

test.each(models)(
	"%s sends its exact body under a business ID, binds its disclosures and saves its recorded completion",
	async (target) => {
		runtime = await open();
		const { reviewed, click } = await review(runtime, textRequest(target, starts[target]));
		const body = { ...starts[target], ...fixed[target], model: target, prompt };
		expect(reviewed.preview as Record<string, unknown>).toEqual({
			...body,
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		expect(reviewed.wording).toMatchObject({
			samePath: `Same request lookup as verified kling-v3 on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${pages[target].sha256}). Siluet ran its check on toapis.com. New requests go to api.toapis.com. Siluet tested this model only with one paid check of its reply and file format.`,
			d4: [d4Disclosure("toapis")],
			output,
			evidence: {
				url: `https://docs.toapis.com/docs/en/api-reference/videos/${target}/generation`,
				date: "2026-12-09",
				title: pages[target].title,
			},
		});
		// Neither page documents a fallback or a mode.
		expect(reviewed.wording.routing).toBeUndefined();
		expect(reviewed.wording.save).toMatch(
			new RegExp(`H\\.264/AAC MP4 files up to ${target === kling4 ? 30 : 20} seconds.*1 second`),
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
		expect(job?.save_seconds).toBe(target === kling4 ? 30 : 20);
		const contract = JSON.parse(job?.contract ?? "{}");
		expect(contract).toMatchObject({
			operationKey: key(target),
			result: { responseModel: target },
			formats: { sent: null, expected: "video/mp4" },
			container: "checked",
			// The job records rule 7's submit rule it was accepted under.
			submitObjects: ["video", "generation.task"],
		});
		expect(contract).not.toHaveProperty("recovery");
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([d4Disclosure("toapis"), output]),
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

// The page states generation.task (197, 170), so the label it states is accepted too.
test.each(models)("%s accepts a generation.task acknowledgement too", async (target) => {
	submit = () => acknowledged({ object: "generation.task" });
	const { jobs } = await queueOnce(textRequest(target, starts[target]));
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(posts).toHaveLength(1);
});

test.each([
	["a mismatched task_id", { task_id: "tsk_vid_other" }],
	["the other Kling 4.0 model", { model: flash }],
	["object video_generation", { object: "video_generation" }],
	["no task ID", { id: null, task_id: null }],
])(
	"an acknowledgement with %s is uncertain: it recovers only by lookup, never resubmitted",
	async (_, edit) => {
		submit = () => acknowledged(edit);
		const { jobs, id, click, queue } = await queueOnce();
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		expect(reads).toEqual([]);
		now += 10_000;
		await jobs.lookup(id);
		expect(reads).toEqual([`siluet-${id}`]);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
	},
);

test.each([
	["object video", { object: "video" }],
	["another task ID", { id: "tsk_vid_other" }],
	["a task_id other than its id", { task_id: "tsk_vid_other" }],
	["the other Kling 4.0 model", { model: flash }],
	["another business ID", { client_business_id: "siluet-other" }],
])(
	"a status read with %s contradicts the task: it pauses as unknown-status, never resubmitted",
	async (_, edit) => {
		const api = await queueOnce();
		status = () => recordedRead(0, edit);
		now += 10_000;
		await api.jobs.refresh(api.id);
		expect(await pauseReason(api.id)).toBe("unknown-status");
		expect(await api.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
		expect(reads).toEqual([taskId]);
		expect(transfers).toBe(0);
		expect(posts).toHaveLength(1);
	},
);

test("a lookup whose task_id is not its id recovers nothing: the job stays uncertain, never resubmitted", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id, click, queue } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	status = () => recordedRead(0, { task_id: "tsk_vid_other" });
	now += 10_000;
	await jobs.lookup(id);
	expect(reads).toEqual([`siluet-${id}`]);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true, taskId: null });
	// The matching read recovers it.
	status = () => recordedRead(0, { task_id: taskId });
	now += 10_000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "running", taskId });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
});

test("a 429 status read is no contradiction: it keeps its retry", async () => {
	const api = await queueOnce();
	status = () => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
	now += 10_000;
	await api.jobs.refresh(api.id);
	// A temporary pause backs off and reads again; it never holds the job as unknown-status.
	expect(await pauseReason(api.id)).toBe("temporary");
	status = () => finished();
	now += 60_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
	expect(posts).toHaveLength(1);
});

test("a mov result is held before download, with its billing kept", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [{ url: resultUrl, format: "mov" }] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "94.2" },
	});
	expect(transfers).toBe(0);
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

test("each composer starts on its largest offered tier at 16:9, 5 s and watermark off", () => {
	for (const target of models) {
		const row = videoQueueRowFor(key(target) as never);
		if (!row) throw new Error(`Missing ${target}.`);
		expect(createDerivedVideoDraft(row).options as Record<string, unknown>).toEqual(starts[target]);
	}
});

test.each([
	[kling4, "4k", { resolution: "4k" }],
	[kling4, "1080p at 21:9", { aspect_ratio: "21:9" }],
	[kling4, "auto", { aspect_ratio: "auto" }],
	[kling4, "4:3", { aspect_ratio: "4:3" }],
	[kling4, "31 seconds", { duration: 31 }],
	[kling4, "2 seconds", { duration: 2 }],
	[kling4, "HDR", { dynamic_range: "hdr" }],
	[kling4, "legacy Kling's mode", { mode: "pro" }],
	[kling4, "audio", { audio: true }],
	[kling4, "metadata", { metadata: { keep_original_sound: false } }],
	[kling4, "a forged D4 value", { disable_nsfw: true }],
	[flash, "1080p", { resolution: "1080p" }],
	[flash, "21 seconds", { duration: 21 }],
	[flash, "auto", { aspect_ratio: "auto" }],
	[flash, "reference images", { image_urls: ["https://example.com/a.jpg"] }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		textRequest(target, { ...starts[target], ...edit }),
		"review",
	);
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("Kling 4.0 queues 720p at 21:9 for 30 s, and Flash 9:16 for 20 s, each with a watermark", async () => {
	for (const [target, options] of [
		[kling4, { duration: 30, resolution: "720p", aspect_ratio: "21:9", watermark: true }],
		[flash, { duration: 20, aspect_ratio: "9:16", watermark: true }],
	] as const) {
		rawPosts = [];
		const { id } = await queueOnce(textRequest(target, options));
		expect(rawPosts).toEqual([
			JSON.stringify({
				...options,
				...fixed[target],
				model: target,
				prompt,
				client_business_id: `siluet-${id}`,
			}),
		]);
		await runtime?.close();
		runtime = undefined;
	}
});

test("Kling 4.0's 8,000-character prompt queues, and 8,001 is refused", async () => {
	runtime = await open();
	for (const [length, ok] of [
		[8000, true],
		[8001, false],
	] as const) {
		const input = parseDerivedVideoRequest(
			{
				...textRequest(kling4, starts[kling4]),
				draft: {
					model: kling4,
					operation: "text-to-video",
					prompt: "a".repeat(length),
					options: starts[kling4],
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
