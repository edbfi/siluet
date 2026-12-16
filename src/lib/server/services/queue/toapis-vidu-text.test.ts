// Rule 5 (batch 2): descriptor fixtures for both Vidu Q3 text rows alongside the
// verified wan3.0-video: uncorrelated recovery (decision 2), a hedged acknowledgement that may carry
// `video` or `generation.task` with a matching `task_id`, the one-output count note and open-absent
// D4. Each ID's acknowledgement and completion are its own redacted paid-check responses; only the
// result link is replaced by a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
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
import { frameOperations } from "../../../shared/media-catalog/frame-roles";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import proCheck from "../../providers/toapis/viduq3-pro.check.json";
import turboCheck from "../../providers/toapis/viduq3-turbo.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createJobTracking } from "../jobs/tracking";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import {
	checkedContainerDisclosure,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";

const credential = "fixture-vidu-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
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
let sentinel: SentinelPrompts | undefined;
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let readKeys: string[];
let requests: string[];
let downloads: string[];
const fallbackPath = "/backup.mp4";
const backup = `https://${cdnHost}${fallbackPath}`;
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
	downloads = [];
	model = pro;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([pro, turbo])})`),
	);
});
afterEach(async () => {
	await sentinel?.close();
	sentinel = undefined;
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
				downloads.push(url.pathname + url.search);
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				expect([resultPath, fallbackPath]).toContain(url.pathname + url.search);
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds: async () => price, prompts: sentinel?.claims },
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
			samePath: `Same request path as verified wan3.0-video on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${page}). Siluet ran its check on toapis.com. New requests go to api.toapis.com. Siluet tested this model only with one paid check of its file format.`,
			routing: expect.stringContaining(uncorrelatedDisclosure),
			d4: [d4Disclosure("toapis")],
			output,
			evidence: {
				url: "https://docs.toapis.com/docs/en/api-reference/videos/viduq3/generation",
				date: "2026-12-09",
				title: "Vidu Q3 API reference",
			},
		});
		expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 16 seconds.*1 second/);
		expect(reviewed.wording.scalarOptions).toEqual([
			"Seed unset.",
			"Movement amplitude omitted (provider default auto).",
			"Audio type omitted (provider default all).",
		]);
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
			expect.arrayContaining([d4Disclosure("toapis"), reviewed.wording.routing, output]),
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
		expect(downloads).toEqual([resultPath]);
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
	expect(downloads).toEqual([]);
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
	expect(downloads).toEqual([]);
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
	[pro, "21:9", { aspect_ratio: "21:9" }],
	[turbo, "adaptive", { aspect_ratio: "adaptive" }],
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

test.each([
	["containerNote", "record", containerNoteBlocker],
	["countNote", "statusGuide", countNoteBlocker],
] as const)("Vidu text explains a stale %s once", async (field, part, blocker) => {
	runtime = await open({
		...derivedVideoRows,
		row: (key) => {
			const row = derivedVideoRows.row(key);
			if (!row?.[field]) throw Error(field);
			return { ...row, [field]: { ...row[field], [part]: "0".repeat(64) } };
		},
	});
	const { reviewed, click } = await review(runtime, textRequest(pro, start));
	expect(reviewed.blockers).toEqual([blocker]);
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(requests).toEqual([]);
});

test.each([
	[pro, "4:3"],
	[turbo, "3:4"],
] as const)("%s reviews and sends %s with unknown-price consent", async (target, aspect_ratio) => {
	const options = { ...start, aspect_ratio };
	const { reviewed } = await queueOnce(textRequest(target, options));
	const body = { ...options, disable_nsfw: false, model: target, prompt };
	expect(reviewed.preview).toEqual(body);
	expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "unsupported-model" });
	expect(reviewed.requiresConsent).toBe(true);
	expect(rawPosts).toEqual([JSON.stringify(body)]);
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

// G11b uses the same model-specific task envelopes with synthetic frame
// requests. These fixtures provide no live evidence for either frame mode.
const first = "https://start.example.org/still?sig=private-first%2B#crop";
const last = "https://end.example.org/other?sig=private-last#crop";
const privateData = /private-first|private-last|start\.example|end\.example|provider-echo/;

async function refresh(api: Awaited<ReturnType<typeof queueOnce>>) {
	now += 15000;
	await api.jobs.refresh(api.id);
	await settle(api);
}
async function restart(rows = derivedVideoRows) {
	await runtime?.close();
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open(rows);
	return runtime;
}

for (const operation of frameOperations) {
	const pair = operation === "first-and-last-frame-to-video";
	const frames = pair ? [first, last] : [first];
	const labels = ["Starting frame · start.example.org", "Ending frame · end.example.org"].slice(
		0,
		frames.length,
	);
	function request(target = pro, edit: Record<string, unknown> = {}) {
		const base = textRequest(target, { ...start, resolution: "720p", ...edit });
		return {
			...base,
			operationKey: { ...base.operationKey, operation },
			draft: { ...base.draft, operation, frames },
		};
	}
	const draft = request();
	for (const target of [pro, turbo]) {
		for (const resolution of ["540p", "720p", "1080p"]) {
			test.each(["16:9", "9:16", "4:3", "3:4", "1:1"])(
				`${target} ${operation} ${resolution} %s through Review and Queue`,
				async (aspect_ratio) => {
					const small = resolution === "540p";
					const options = {
						duration: small ? 1 : 16,
						resolution,
						aspect_ratio,
						audio: !small,
						...(pair ? { seed: -1 } : small ? { seed: 0 } : {}),
					};
					const input = request(target, options);
					runtime = await open();
					if (resolution === "1080p") {
						const invalid = parseDerivedVideoRequest(input);
						expect(invalid && (await runtime.queue.review("owner", invalid))).not.toHaveProperty(
							"token",
						);
						const { click } = await review(runtime, request(target, { aspect_ratio }));
						expect(
							await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, options } }),
						).toHaveProperty("error");
						expect(requests).toEqual([]);
						return;
					}
					const { reviewed, click } = await review(runtime, input);
					expect(reviewed).toMatchObject({
						blockers: [],
						frames: labels,
						quote: { status: "unknown" },
						requiresConsent: true,
						acceptUnknown: false,
					});
					const body = { model: target, ...options, disable_nsfw: false };
					expect(reviewed.preview as Record<string, unknown>).toEqual({
						...body,
						prompt: "[Prompt hidden]",
						image_urls: labels,
					});
					const { wording } = reviewed;
					expect(wording.selection).toBe(`Selected output · ${resolution} · ${aspect_ratio}`);
					expect(wording.samePath).not.toContain("requested ratio");
					expect(wording.routing).toContain(page);
					expect(wording.routing?.includes("contract-covered")).toBe(target === turbo);
					expect(wording.d4).toEqual([d4Disclosure("toapis")]);
					expect(wording.output).toContain(output);
					expect(wording.output).toContain(uncorrelatedDisclosure);
					expect(wording.framing).toContain(small ? "2:7 and 7:2" : "3:8 and 8:3");
					expect(wording.framing?.includes("matching shapes")).toBe(pair);
					expect(wording.scalarOptions?.join(" ")).toContain(
						pair ? "no special meaning for seed -1" : small ? "Seed 0 selected" : "Seed unset",
					);
					expect(wording.save).toMatch(/16 seconds.*1 second.*64 MiB.*2,073,600.*AAC-LC.*4 MiB/);
					expect(JSON.stringify(reviewed)).not.toMatch(
						/private-first|private-last|×|margin|dimensions are unknown/,
					);
					if (small) submit = () => acknowledgement({ object: "generation.task", error: null });
					const claimed = await runtime.queue.submit("owner", click);
					if (!("jobId" in claimed)) throw Error(JSON.stringify(claimed));
					expect(posts).toEqual([{ ...body, prompt, image_urls: frames }]);
					const job = await jobRow(claimed.jobId);
					expect(job).toMatchObject({ business_id: null, task_id: taskId, save_seconds: 16 });
					expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
						operationKey: input.operationKey,
						recovery: "uncorrelated",
						container: "checked",
						frames: pair ? ["start", "end"] : ["start"],
					});
					expect(JSON.stringify(job)).not.toMatch(privateData);
					expect(JSON.parse(job?.video_terms ?? "[]")).toContain(wording.samePath);
					expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
					expect(requests).toEqual([`POST ${endpoint}`]);
				},
			);
		}
	}
	test(`${operation} signs settings and ordered full links and requires current evidence, listing and consent`, async () => {
		runtime = await open();
		const { click } = await review(runtime, draft);
		const changedOptions: (typeof click.draft.options)[] = [
			{ aspect_ratio: "1:1" },
			{ resolution: "540p" },
			{ audio: false },
			{ seed: 0 },
			{ duration: 1 },
			{ images: first },
		];
		for (const edit of [
			{ acceptUnknown: false },
			{ draft: { ...click.draft, frames: pair ? [last, first] : [last] } },
			{ draft: { ...click.draft, frames: [`${first}x`, ...frames.slice(1)] } },
			...changedOptions.map((options) => ({
				draft: { ...click.draft, options: { ...click.draft.options, ...options } },
			})),
		])
			expect(await runtime.queue.submit("owner", { ...click, ...edit })).toHaveProperty("error");
		const row = derivedVideoRows.row(click.key);
		if (!row) throw Error(operation);
		for (const withdrawn of [
			undefined,
			{ ...row, containerNote: undefined },
			{ ...row, countNote: undefined },
		]) {
			let reads = 0;
			const queue = await createDerivedVideoQueue(
				db,
				createVideoAccess(db, providerStore(db)),
				runtime.jobs.dispatchVideo,
				{
					rows: { ...derivedVideoRows, row: () => (reads++ === 0 ? row : withdrawn) },
					now: () => now,
					feeds: async () => price,
				},
			);
			expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
		}
		const blocked = async () => {
			if (!runtime) throw Error(operation);
			expect((await review(runtime, draft)).reviewed.blockers.length).toBeGreaterThan(0);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		};
		now += inventoryFreshMs;
		await blocked();
		now -= inventoryFreshMs;
		await db.use((c) =>
			c.run(sql`UPDATE provider_inventory SET models='["viduq3-turbo"]' WHERE scope='video'`),
		);
		await blocked();
		await providerStore(db).save("toapis", "replacement", now, false, 1);
		await blocked();
		await db.use((c) =>
			c.run(sql`UPDATE provider_credential SET revision=0 WHERE provider='toapis'`),
		);
		await installLegacyToapis(db, credential, now);
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET models='["viduq3-pro"]',origin='https://toapis.com' WHERE scope='video'`,
			),
		);
		await blocked();
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
	});

	test.each([
		"invalid_private_assets",
		"invalid_request",
		"unsupported_value",
		"content_policy_violation",
		"insufficient_user_quota",
		"conflict",
	])(`${operation} task-free rejection or ambiguous 400 for %s`, async (code) => {
		const conflict = code === "conflict";
		submit = () =>
			Response.json(
				{
					error: { code: conflict ? "invalid_private_assets" : code, message: frames.join(" ") },
					...(conflict && { id: taskId }),
				},
				{ status: 400 },
			);
		const api = await queueOnce(draft);
		const [job] = await api.jobs.list();
		expect(job.state).toBe(conflict || code === "insufficient_user_quota" ? "unknown" : "rejected");
		if (code === "invalid_private_assets") expect(job.message).toContain("readable still image");
		expect(JSON.stringify([job, await jobRow(api.id)])).not.toMatch(privateData);
		expect(requests).toEqual([`POST ${endpoint}`]);
	});

	test.each([
		null,
		{ id: "" },
		{ task_id: "other" },
		{ success: false },
		{ error: { code: "unexpected" } },
		{ model: turbo },
		{ object: "task" },
	])(`${operation} cannot look up a lost or mismatched acknowledgement %p`, async (edit) => {
		submit = () => (edit ? acknowledgement(edit) : new Response(null, { status: 502 }));
		const { jobs, id, click } = await queueOnce(draft);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		const reopened = await restart();
		now += 15000;
		await reopened.jobs.refresh(id);
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(requests).toEqual([`POST ${endpoint}`]);
	});
	test(`${operation} replays locally after withdrawal and key replacement`, async () => {
		const { id, click } = await queueOnce(draft);
		await providerStore(db).save("toapis", "new key", now, false, 1);
		const reopened = await restart({ ...derivedVideoRows, row: () => undefined });
		now += 15000;
		await reopened.jobs.refresh(id);
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(requests).toEqual([`POST ${endpoint}`]);
	});
	test(`${operation} records submit throttling without retry`, async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
			);
		const api = await queueOnce(draft);
		expect((await api.jobs.list())[0]).toMatchObject({ throttled: true });
		expect(requests).toEqual([`POST ${endpoint}`]);
	});
	test.each([
		{ object: "video" },
		{ model: turbo },
		{ id: "other" },
		{ task_id: "other" },
		{ status: "other" },
	])(`${operation} pauses on a conflicting read %p`, async (edit) => {
		const api = await queueOnce(draft);
		status = () => read(-1, { ...edit, result: { type: "video", data: [{ url: resultUrl }] } });
		await refresh(api);
		expect(
			await db.use((c) => c.get(sql`SELECT pause_reason FROM image_job WHERE id=${api.id}`)),
		).toMatchObject({ pause_reason: "unknown-status" });
		expect(downloads).toEqual([]);
	});
	test(`${operation} respects expiry`, async () => {
		const api = await queueOnce(draft);
		status = () => finished({ expired: true });
		await refresh(api);
		expect((await api.jobs.list())[0].library).toBe("expired");
		expect(downloads).toEqual([]);
	});
	test(`${operation} retries failed delivery with the same task ID`, async () => {
		const api = await queueOnce(draft);
		media = () => new Response(null, { status: 404 });
		status = () => finished();
		await refresh(api);
		for (const delay of [30000, 120000]) {
			now += delay;
			api.autoSave.start();
			await settle(api);
		}
		expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
		media = clip;
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0].library).toBe("saved");
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	});
	const input = request(pro, { duration: 1, resolution: "540p", aspect_ratio: "3:4" });
	const url = resultUrl;
	test.each([
		{ type: "image", data: [{ url }] },
		{ type: undefined, data: [{ url }] },
		{ data: [] },
		{ data: [{ url }, { url: backup }] },
		{ data: [{ url }, null] },
		{ data: [null] },
		{ data: [{}] },
		{ data: [{ url: 1 }] },
		{ data: [{ url, fallback_url: 1 }] },
		{ data: [{ url, format: "mov" }] },
		{ data: [{ url, format: 1 }] },
		{ data: [{ url, format: "mp4 " }] },
	])(`${operation} holds an unsupported result without download or retry %p`, async (edit) => {
		const api = await queueOnce(input);
		status = () => read(-1, { result: { type: "video", ...edit } });
		await refresh(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "unsupported",
			retryable: false,
			billing: { status: "settled" },
		});
		expect(await api.autoSave.retry(api.id)).toBe(false);
		expect(downloads).toEqual([]);
	});
	test.each([
		{ format: "MP4" },
		{ fallback_url: backup },
		{ url: "http://cdn.example.net/primary", fallback_url: backup },
	])(
		`${operation} retries missing primary by task ID without promoting a backup %p`,
		async (item) => {
			const api = await queueOnce(input);
			status = () => finished({ data: [item] });
			await refresh(api);
			expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
			expect(downloads).toEqual([]);
			status = () => finished({ data: [{ url, format: "Mp4" }] });
			now += 15000;
			expect(await api.autoSave.retry(api.id)).toBe(true);
			await settle(api);
			expect(downloads).toEqual([resultPath]);
			expect((await api.jobs.list())[0].library).toBe("saved");
			expect(reads).toEqual([taskId, taskId]);
			expect(posts).toHaveLength(1);
		},
	);
	test.each(["available", "unavailable", "unverified"])(
		`${operation} only uses same-item fallback on access failure, primary %s`,
		async (primary) => {
			const api = await queueOnce(input);
			media = () =>
				downloads.length > 1 || primary === "available"
					? pair
						? new Response(Bun.file("tests/fixtures/video/text-frames/1920x1080-24.mp4"))
						: clip()
					: primary === "unavailable"
						? new Response(null, { status: 404 })
						: new Response("invalid file");
			status = () =>
				read(-1, {
					billing: undefined,
					result: {
						type: "video",
						data: [
							{
								url,
								fallback_url: primary === "available" ? "http://cdn.example.net/alternate" : backup,
							},
						],
					},
					expires_at: now / 1000 + 120,
				});
			await refresh(api);
			expect(downloads).toEqual(
				primary === "unavailable" ? [resultPath, fallbackPath] : [resultPath],
			);
			expect((await api.jobs.list())[0]).toMatchObject({
				library: primary === "unverified" ? "unsupported" : "saved",
				billing: { status: "unknown" },
			});
		},
	);
	test.each([true, false])(
		`${operation} permits 16 s plus rounding on a 1 s request, one tick over %p`,
		async (over) => {
			const edge = retimeClip(h264Aac(), 17, 2);
			const path = "moov/trak#0/edts/elst";
			media = () =>
				new Response(
					over ? setField(edge, path, 8, payload(edge, path).readUInt32BE(8) + 1) : edge,
				);
			const api = await queueOnce(input);
			status = () => finished({ data: [pair ? { url } : { url, format: null }] });
			await refresh(api);
			expect((await api.jobs.list())[0]).toMatchObject({
				library: over ? "unsupported" : "saved",
				billing: { status: "settled" },
			});
			expect(downloads).toEqual([resultPath]);
		},
	);
	test.each([
		[
			{ status: "settled", credits: "7" },
			{ status: "settled", credits: "7", usd: null },
		],
		[
			{ status: "settled", cost_usd: "0.25" },
			{ status: "settled", credits: null, usd: "0.25" },
		],
		[{ status: "refunded", credits: "0" }, { status: "unknown" }],
		[
			{ status: "refunded", credits: "0", cost_usd: "0" },
			{ status: "refunded", credits: "0", usd: "0" },
		],
		[{ status: "pending" }, { status: "pending" }],
	] as const)(
		`${operation} redacts asynchronous frame failure and keeps independent billing %p`,
		async (billing, expected) => {
			const api = await queueOnce(input);
			status = () =>
				read(-1, {
					status: "failed",
					error: { message: first, reason: "provider-echo" },
					result: null,
					billing,
				});
			await refresh(api);
			const [job] = await api.jobs.list();
			expect(job).toMatchObject({ state: "failed", billing: expected });
			expect(JSON.stringify(job)).not.toMatch(privateData);
			expect(downloads).toEqual([]);
		},
	);
}

test("Vidu text cannot turn an asset error into a confirmed refusal", async () => {
	submit = () => Response.json({ error: { code: "invalid_private_assets" } }, { status: 400 });
	const api = await queueOnce();
	expect((await api.jobs.list())[0].state).toBe("unknown");
});

const movement = "metadata.movement_amplitude";
const audioType = "metadata.audio_type";
const settings = { [movement]: "medium", [audioType]: "speech_only" };
// Unused Reviews signed by the movement-only slice.
const movementReviews = {
	"text-to-video":
		"8013d5cc-ca9c-47bb-b954-6c90193ab126.e07e1f4b1630ffe0bd49749f0de382d2c663efcbe9253211967f6eeca194c6f8.f0674f588e4c8cc03ea5cea7ba6a5bb986c6e3683ee930a850dca65dfa5b7456",
	"first-frame-to-video":
		"7aae7997-7e2a-41d1-bee6-ebc7437b69fe.100e31564e1033353e14f1ac533baad6077ed12224d27356effbea7975b2b422.78f4128c53022c1118ad2d481e3daad610ff7f45c35375d066dc0efda0abe57d",
	"first-and-last-frame-to-video":
		"c3e0457d-158e-4cb8-8c28-653bdd27f890.c7ea0ba7e039d84d55353ebc1426401d9733756f7e58712728cd8ea8beda7e9f.d5b6e4ed766bf9967e39891d29040573a2c8e1936f18fe7bdc82b019024355cc",
};
// Signed on d69fa9f7 with the fixture Review key below, both enums omitted.
const oldReviews = {
	"text-to-video":
		"2a72fb62-40f8-487c-b845-cbf27f13c6a0.8ea04cff30e6a929850b5006dd304f11e464c253a13da1270760bf94f49afc28.10e1b1ce6498815cb22049fe2662de0d810db04f6e95ab36958746b878f61f75",
	"first-frame-to-video":
		"f5a3ebbb-7494-435b-9e35-07857f0f10a5.e9c8d0bf17da11483c70fc8cba55050d59de052908d718b3145760bcab90e6c6.696148bad3a549560426b9f66e1b9d6d66d6cdae32b0a7ef3e2284f8d87861cb",
	"first-and-last-frame-to-video":
		"68031a1e-8782-4dca-acc9-6aeec6999509.594e54802177d17a98a71efd48dff03334d7edbb8e1eef5968dd5331a09ef7d7.088b16434550001ef6f6ae17c3e264f5565d3f34c89de8e2932a4ac4a26ca33c",
};
for (const [operation, frames] of [
	["text-to-video", []],
	["first-frame-to-video", [first]],
	["first-and-last-frame-to-video", [first, last]],
] as const) {
	const defaults = { ...start, resolution: frames.length ? "720p" : "1080p" };
	function request(target = pro, extra: Record<string, unknown> = settings) {
		const base = textRequest(target, { ...defaults, ...extra });
		return {
			...base,
			operationKey: { ...base.operationKey, operation },
			draft: { ...base.draft, operation, ...(frames.length && { frames }) },
		};
	}
	if (operation === "text-to-video")
		test("Pro text sends every tier and ratio with both metadata fields", async () => {
			runtime = await open();
			for (const resolution of ["540p", "720p", "1080p"])
				for (const aspect_ratio of ["16:9", "9:16", "4:3", "3:4", "1:1"]) {
					now += 1000;
					const { click } = await review(
						runtime,
						request(pro, { ...settings, resolution, aspect_ratio }),
					);
					expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
					expect(posts.at(-1)).toEqual({
						...defaults,
						model: pro,
						prompt,
						resolution,
						aspect_ratio,
						disable_nsfw: false,
						metadata: { movement_amplitude: "medium", audio_type: "speech_only" },
					});
				}
			expect(posts).toHaveLength(15);
		});
	for (const target of [pro, turbo]) {
		test(`${target} ${operation} checks every metadata combination against exact POST bytes`, async () => {
			runtime = await open();
			let sent = 0;
			let conflicts = 0;
			const initial = await review(runtime, request(target, {}));
			for (const audio of [true, false]) {
				for (const amplitude of [undefined, "auto", "small", "medium", "large"]) {
					for (const type of [undefined, "all", "speech_only", "sound-effect_only"]) {
						now += 1000;
						const extra = {
							audio,
							...(amplitude && { [movement]: amplitude }),
							...(type && { [audioType]: type }),
						};
						if (!audio && type) {
							const invalid = parseDerivedVideoRequest(request(target, extra), "review");
							if (!invalid) throw Error(operation);
							expect(await runtime.queue.review("owner", invalid)).toEqual({ error: "invalid" });
							const { click } = initial;
							expect(
								await runtime.queue.submit("owner", {
									...click,
									draft: { ...click.draft, options: { ...defaults, ...extra } },
								}),
							).toHaveProperty("error");
							conflicts++;
							continue;
						}
						const metadata = {
							...(amplitude && { movement_amplitude: amplitude }),
							...(type && { audio_type: type }),
						};
						const { reviewed, click } = await review(runtime, request(target, extra));
						expect(reviewed.wording.scalarOptions).toContain(
							amplitude
								? `Movement amplitude ${amplitude}.`
								: "Movement amplitude omitted (provider default auto).",
						);
						expect(reviewed.wording.scalarOptions).toContainEqual(
							type
								? expect.stringContaining(`Audio type ${type} (`)
								: audio
									? "Audio type omitted (provider default all)."
									: "Audio type omitted because audio is off.",
						);
						expect(reviewed.wording.routing).toMatch(/MiniMax-Hailuo-02.*not tested individually/);
						expect(reviewed.wording.routing).toContain("Vidu Q3 Pro");
						expect(reviewed.wording.routing?.includes("contract-covered")).toBe(target === turbo);
						expect(reviewed).toMatchObject({
							requiresConsent: true,
							acceptUnknown: false,
							blockers: [],
							quote: { status: "unknown", reason: "unsupported-model" },
						});
						const claimed = await runtime.queue.submit("owner", click);
						if (!("jobId" in claimed)) throw Error(JSON.stringify({ sent, claimed }));
						expect(rawPosts[sent++]).toBe(
							JSON.stringify({
								...defaults,
								audio,
								disable_nsfw: false,
								model: target,
								prompt,
								...(Object.keys(metadata).length && { metadata }),
								...(frames.length && { image_urls: frames }),
							}),
						);
					}
				}
			}
			expect(sent).toBe(25);
			expect(conflicts).toBe(15);
			expect(posts).toHaveLength(sent);
		});
		test(`${target} ${operation} rejects unknown or held metadata without transfer`, async () => {
			runtime = await open();
			for (const extra of [
				{ metadata: {} },
				{ metadata: { movement_amplitude: "auto" } },
				{ audio_type: "all" },
				{ "metadata.extra.audio_type": "all" },
				{ metadata: { audio_type: "all" } },
				...["", null, 0, true, [], {}, "sound_effect_only", "speech-only", "all ", "auto"].map(
					(value) => ({ [audioType]: value }),
				),
				{ movement_amplitude: "auto" },
				{ "metadata.extra.movement_amplitude": "auto" },
				{ callback_url: first },
				{ payload: "callback" },
				...[
					"subjects",
					"videos",
					"payload",
					"callback_url",
					"auto_subjects",
					"bgm",
					"voice_id",
					"off_peak",
				].map((name) => ({ [`metadata.${name}`]: true })),
				...["", null, 0, true, [], {}, "Medium", " small", "all"].map((value) => ({
					[movement]: value,
				})),
			]) {
				const forged = parseDerivedVideoRequest(request(target, extra), "review");
				if (forged)
					expect(await runtime.queue.review("owner", forged)).toEqual({ error: "invalid" });
			}
			expect(requests).toEqual([]);
		});
	}
	test(`Pro ${operation} refuses an old unused Review, changed choices, expired access and late withdrawal`, async () => {
		await db.use((c) =>
			c.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)} WHERE singleton=1`),
		);
		let remaining = Infinity;
		runtime = await open({
			...derivedVideoRows,
			row: (key) => {
				const row = derivedVideoRows.row(key);
				return row && --remaining < 0
					? { ...row, fields: row.fields.filter((field) => field.wire !== movement) }
					: row;
			},
		});
		const omitted = await review(runtime, request(pro, {}));
		expect(
			await runtime.queue.submit("owner", { ...omitted.click, token: movementReviews[operation] }),
		).toMatchObject({ error: "stale" });
		expect(
			await runtime.queue.submit("owner", { ...omitted.click, token: oldReviews[operation] }),
		).toMatchObject({ error: "stale" });
		const { click } = await review(runtime, request());
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toHaveProperty(
			"error",
		);
		for (const options of [
			defaults,
			{ ...defaults, ...settings, [movement]: "auto" },
			{ ...defaults, ...settings, [audioType]: "all" },
			{ ...defaults, ...settings, audio: false },
		])
			expect(
				await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, options } }),
			).toHaveProperty("error");
		remaining = 1;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		remaining = Infinity;
		now += inventoryFreshMs;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	});
	test(`Pro ${operation} stores settings only with prompts, revalidates Run again and deletes on opt-out`, async () => {
		sentinel = sentinelPrompts(db);
		submit = () =>
			Response.json({ error: { code: "invalid_request", message: prompt } }, { status: 400 });
		const issued = await queueOnce(request());
		const markers = [prompt, movement, '"medium"', audioType, "speech_only"];
		await sentinel.expectOnlyInPrompts(markers);
		const saved = await sentinel.store.read(issued.id);
		if (!saved?.prompt) throw Error(operation);
		const draft = JSON.parse(saved.draft);
		expect(saved.draft).not.toMatch(/sig=|acceptUnknown|token/);
		expect(draft.options).toEqual({ ...defaults, ...settings });
		const restored = videoPrefill(draft, prompt);
		expect(restored.options).toEqual(draft.options);
		expect(JSON.stringify(restored)).not.toMatch(/sig=|acceptUnknown|token/);
		for (const changed of [
			{ ...draft, options: { ...draft.options, [movement]: "Medium" } },
			{ ...draft, model: "MiniMax-H3-Max" },
		])
			expect(videoPrefill(changed, prompt).options?.[movement]).toBeUndefined();
		for (const changed of [
			{ ...draft, options: { ...draft.options, [audioType]: "SPEECH_ONLY" } },
			{ ...draft, options: { ...draft.options, audio: false } },
			{ ...draft, model: "MiniMax-H3-Max" },
		])
			expect(videoPrefill(changed, prompt).options?.[audioType]).toBeUndefined();
		await sentinel.turnOffAndExpectNone(markers);
		const { click, reviewed } = await review(issued, request(pro, restored.options));
		expect(reviewed.acceptUnknown).toBeFalse();
		expect(await issued.queue.submit("owner", click)).toHaveProperty("jobId");
		await sentinel.expectNone(markers);
		sentinel.expectQuiet(markers);
	});
	for (const [wire, choice, metadata] of [
		[movement, "medium", { movement_amplitude: "medium" }],
		[audioType, "speech_only", { audio_type: "speech_only" }],
	] as const)
		test.each(["accepted", "rejected", "unknown", "throttled", "expired", "failed"])(
			`Pro ${operation} preserves ${wire} and replays after restart and re-pin on %s`,
			async (outcome) => {
				if (outcome === "rejected")
					submit = () =>
						Response.json(
							{ error: { code: frames.length ? "invalid_private_assets" : "invalid_request" } },
							{ status: 400 },
						);
				if (outcome === "unknown") submit = () => new Response(null, { status: 502 });
				if (outcome === "throttled")
					submit = () =>
						Response.json(
							{ error: { code: "rate_limit_exceeded" } },
							{
								status: 429,
								headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" },
							},
						);
				const api = await queueOnce(request(pro, { [wire]: choice }));
				if (outcome === "rejected" || outcome === "unknown")
					expect(await api.jobs.list()).toMatchObject([{ state: outcome, canLookup: false }]);
				else if (outcome === "throttled")
					expect(await api.jobs.list()).toMatchObject([{ throttled: true }]);
				else {
					status = () => finished({ expired: outcome === "expired" });
					if (outcome === "failed") media = () => new Response(null, { status: 404 });
					await refresh(api);
					if (outcome === "failed")
						for (const delay of [30000, 120000]) {
							now += delay;
							api.autoSave.start();
							await settle(api);
						}
					expect(await api.jobs.list()).toMatchObject([
						{ library: outcome === "accepted" ? "saved" : outcome },
					]);
				}
				const reopened = await restart({ ...derivedVideoRows, row: () => undefined });
				expect(await reopened.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
				expect(posts).toHaveLength(1);
				expect(posts[0]).toMatchObject({
					metadata,
					disable_nsfw: false,
				});
				expect(JSON.stringify(await jobRow(api.id))).not.toMatch(
					/movement_amplitude|Movement amplitude|audio_type|Audio type|speech_only|private-first|private-last/,
				);
			},
		);
}
