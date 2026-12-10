// Rule 5 (batch 2): descriptor fixtures for both Vidu Q3 text rows, contract-covered beside the
// verified wan3.0-video: uncorrelated recovery (decision 2), a hedged acknowledgement that may carry
// `video` or `generation.task` with a matching `task_id`, the one-output count note and open-absent
// D4. Each ID's acknowledgement and completion are its own redacted paid-check responses; only the
// result link is replaced by a fixture CDN link. Offline fixtures only.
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
import {
	checkedContainerDisclosure,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "../../../shared/video-studio/derived-video-review";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import proCheck from "../../providers/toapis/viduq3-pro.check.json";
import turboCheck from "../../providers/toapis/viduq3-turbo.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

const credential = "fixture-vidu-key";
const endpoint = "https://toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/vidu.mp4?sig=vidu-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const pro = "viduq3-pro";
const turbo = "viduq3-turbo";
const checks = { [pro]: proCheck, [turbo]: turboCheck } as Record<string, typeof proCheck>;
const prompt = "A paper boat drifts across a still pond at dawn.";

const taskId = proCheck.acknowledgement.body.id;
// The model's own recorded read, with usage apart from billing as recorded.
const recordedRead = (index: number) => {
	const { body, usage, billing } = checks[model].reads.at(
		index,
	) as (typeof proCheck.reads)[number] & {
		usage?: unknown;
	};
	return { ...body, ...(usage !== undefined && { usage }), billing };
};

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
// Both composers start on 1080p 16:9 (G16), the page's 5 s and audio on.
const start = { duration: 5, resolution: "1080p", aspect_ratio: "16:9", audio: true };
type Request = ReturnType<typeof textRequest>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let readKeys: string[];
let requests: string[];
let transfers: number;
let model: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const acknowledgement = (edit: Record<string, unknown> = {}) =>
	Response.json({ ...checks[model].acknowledgement.body, ...edit });
const read = (index: number, edit: Record<string, unknown> = {}) =>
	Response.json({ ...recordedRead(index), model, ...edit });
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
/** The recorded completion, its link a fixture CDN link and its expiry around `now`. */
const finished = ({
	expired = false,
	data = [{ url: resultUrl, format: "mp4" }],
}: {
	expired?: boolean;
	data?: unknown[];
} = {}) =>
	read(-1, {
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		result: { type: "video", data },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-09T12:00:00Z");
	posts = [];
	rawPosts = [];
	reads = [];
	readKeys = [];
	requests = [];
	transfers = 0;
	model = pro;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([pro, turbo])})`),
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
			const authorization = new Headers(init.headers).get("authorization") ?? "";
			if (init.method === "POST") {
				expect(authorization).toBe(`Bearer ${credential}`);
				expect(url).toBe(endpoint);
				rawPosts.push(String(init.body));
				posts.push(JSON.parse(String(init.body)));
				return submit();
			}
			readKeys.push(authorization);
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
	model = draft.operationKey.model;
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

async function queueOnce(draft: Request = textRequest(pro, start)) {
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

const jobRow = (id: string) =>
	db.use((c) =>
		c.get<{
			business_id: string | null;
			video_poll_deadline: number | null;
			task_id: string | null;
			submission_recorded_at: number | null;
			contract: string;
			video_terms: string;
			save_seconds: number;
		}>(sql`SELECT business_id, video_poll_deadline, task_id, submission_recorded_at, contract,
			video_terms, save_seconds FROM image_job WHERE id=${id}`),
	);

const output = `${unstatedCountDisclosure} ${checkedContainerDisclosure}`;
const page = "4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb";

test.each([pro, turbo])(
	"%s sends its exact body once without a business ID, binds its disclosures and saves its recorded completion",
	async (target) => {
		runtime = await open();
		const { reviewed, click } = await review(runtime, textRequest(target, start));
		const body = { ...start, disable_nsfw: false, model: target, prompt };
		expect(reviewed.preview as Record<string, unknown>).toEqual(body);
		expect(reviewed.wording).toMatchObject({
			samePath: `Same request path as verified wan3.0-video on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${page}). Siluet tested this model only with one paid check of its file format.`,
			routing: uncorrelatedDisclosure,
			d4: [d4Disclosure("toapis")],
			output,
			evidence: {
				url: "https://docs.toapis.com/docs/en/api-reference/videos/viduq3/generation",
				date: "2026-12-09",
				title: "Vidu Q3 API reference",
			},
		});
		expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 16 seconds.*1 second/);
		expect(reviewed.wording.scalarOptions).toEqual(["Seed unset."]);
		expect(reviewed).toMatchObject({
			requiresConsent: true,
			blockers: [],
			quote: { status: "unknown" },
		});
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw new Error("Missing claim.");
		expect(rawPosts).toEqual([JSON.stringify(body)]);
		const job = await jobRow(claim.jobId);
		expect(job).toMatchObject({ business_id: null, video_poll_deadline: null, task_id: taskId });
		expect(job?.save_seconds).toBe(16);
		expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
			operationKey: key(target),
			result: { responseModel: target },
			recovery: "uncorrelated",
			submitObjects: ["video", "generation.task"],
			container: "checked",
		});
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([d4Disclosure("toapis"), uncorrelatedDisclosure, output]),
		);
		status = () => finished();
		now += 10_000;
		await runtime.jobs.refresh(claim.jobId);
		await settle(runtime);
		expect((await runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "settled", credits: checks[target].reads.at(-1)?.billing.credits },
		});
		expect(reads).toEqual([taskId]);
		expect(readKeys).toEqual([`Bearer ${credential}`]);
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	},
);

// The page says "usually" generation.task (199): either label is accepted, as on Wan 3.0.
test("a generation.task acknowledgement is accepted too, and read by its task ID", async () => {
	submit = () => acknowledgement({ object: "generation.task" });
	const { jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(posts).toHaveLength(1);
});

test.each([
	["a different task_id", { task_id: "tsk_vid_other" }],
	["object video_generation", { object: "video_generation" }],
	["the other Vidu model", { model: turbo }],
])(
	"an acknowledgement with %s is uncertain: zero reads and zero resubmissions",
	async (_, edit) => {
		submit = () => acknowledgement(edit);
		const { jobs, id, click, queue } = await queueOnce();
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		now += 10_000;
		await jobs.refresh(id);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
	},
);

test("a mov result is held before download, with its billing kept", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished({ data: [{ url: resultUrl, format: "mov" }] });
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: "6.4284" },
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

test("each composer starts on 1080p 16:9, 5 s and audio on", () => {
	for (const target of [pro, turbo]) {
		const row = videoQueueRowFor(key(target) as never);
		if (!row) throw new Error(`Missing ${target}.`);
		expect(createDerivedVideoDraft(row).options as Record<string, unknown>).toEqual(start);
	}
});

test.each([
	[pro, "17 seconds", { duration: 17 }],
	[pro, "0 seconds", { duration: 0 }],
	[pro, "9:16, which needs a reviewed ratio rule", { aspect_ratio: "9:16" }],
	[pro, "1:1 at 540p", { resolution: "540p", aspect_ratio: "1:1" }],
	[turbo, "4:3 at 720p", { resolution: "720p", aspect_ratio: "4:3" }],
	[turbo, "4K", { resolution: "4K" }],
	[pro, "a fractional seed", { seed: 1.5 }],
	[pro, "off-peak mode", { off_peak: true }],
	[pro, "metadata", { metadata: { bgm: true } }],
	[pro, "reference images", { image_urls: ["https://example.com/a.jpg"] }],
	[turbo, "a forged D4 value", { disable_nsfw: true }],
	[turbo, "the audio alias", { generate_audio: false }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(textRequest(target, { ...start, ...edit }), "review");
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("Turbo queues 540p and 720p at 16:9 with audio off and a seed", async () => {
	for (const resolution of ["540p", "720p"]) {
		rawPosts = [];
		const options = { duration: 1, resolution, aspect_ratio: "16:9", audio: false, seed: 7 };
		await queueOnce(textRequest(turbo, options));
		expect(rawPosts).toEqual([
			JSON.stringify({ ...options, disable_nsfw: false, model: turbo, prompt }),
		]);
		await runtime?.close();
		runtime = undefined;
	}
});

test("a stale container or count note leaves each Vidu row Review-only", async () => {
	const stale = (edit: "containerNote" | "countNote") => ({
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			const note = row?.[edit];
			return note
				? ({ ...row, [edit]: { ...note, statusGuide: "f".repeat(64) } } as typeof row)
				: row;
		},
	});
	for (const [edit, blocker] of [
		["containerNote", containerNoteBlocker],
		["countNote", countNoteBlocker],
	] as const)
		for (const target of [pro, turbo]) {
			runtime = await open(stale(edit));
			const { reviewed, click } = await review(runtime, textRequest(target, start));
			expect(reviewed.blockers).toContain(blocker);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
			await runtime.close();
			runtime = undefined;
		}
	expect(requests).toEqual([]);
});
