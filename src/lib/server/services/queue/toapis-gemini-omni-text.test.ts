// Rule 3: both Gemini Omni Official text rows share acknowledgement and recovery with the
// verified happyhorse-1.1: uncorrelated recovery (decision 2), a `video` acknowledgement with a
// matching `task_id`, a count the page states and open-absent D4. Each ID's acknowledgement and
// completion come from its own redacted text check. Image mode uses those response shapes
// with synthetic starting frames and fixture CDN links. Offline fixtures only.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import omni11Check from "../../providers/toapis/gemini-omni-1.1-flash-preview-official.check.json";
import omniCheck from "../../providers/toapis/gemini-omni-flash-preview-official.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import {
	checkedContainerDisclosure,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";
import { reviewSigner } from "./review-signature";

const credential = "fixture-omni-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/omni.mp4?sig=omni-result-fixture";
const backupPath = "/alternate.mp4";
const resultUrl = `https://${cdnHost}${resultPath}`;
const omni = "gemini-omni-flash-preview-official";
const omni11 = "gemini-omni-1.1-flash-preview-official";
const checks = { [omni]: omniCheck, [omni11]: omni11Check } as Record<string, typeof omniCheck>;
const prompt = "A paper boat drifts across a still pond at dawn.";

const taskId = omniCheck.acknowledgement.body.id;
// The model's own recorded read, with usage apart from billing as recorded.
const recordedRead = (index: number) => {
	const { body, usage, billing } = checks[model].reads.at(
		index,
	) as (typeof omniCheck.reads)[number] & {
		usage?: unknown;
	};
	return { ...body, ...(usage !== undefined && { usage }), billing };
};

const key = (
	model: string,
	operation: "text-to-video" | "first-frame-to-video" = "text-to-video",
) => ({
	provider: "toapis" as const,
	model,
	route: "POST /v1/videos/generations" as const,
	operation,
});
const textRequest = (model: string, options: Record<string, unknown>) => ({
	operationKey: key(model),
	draft: { model, operation: "text-to-video", prompt: `  ${prompt}  `, options },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
// Each composer's starting values: Flash's 10 s at 16:9, 1.1's 6 s at 1080p 16:9 (G16).
const starts: Record<string, Record<string, unknown>> = {
	[omni]: { duration: 10, aspect_ratio: "16:9" },
	[omni11]: { duration: 6, resolution: "1080p", aspect_ratio: "16:9" },
};
const frameUrl = "https://pond.example.org/boat.jpg?sig=private-frame%2B1#crop";
const inputSecrets = /pond\.example|boat\.jpg|private-frame|#crop|private-echo/;
const frameRequest = (target: string, options = starts[target]) => {
	const request = textRequest(target, options);
	const operationKey = key(target, "first-frame-to-video");
	return {
		...request,
		operationKey,
		draft: { ...request.draft, operation: operationKey.operation, frames: [frameUrl] },
	};
};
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
let lookups: string[];
let model: string;
let submit: () => Response;
let status: () => Response;
let media: (path: string) => Response;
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
	data?: readonly unknown[];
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
	lookups = [];
	model = omni;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([omni, omni11])})`),
	);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows, wording = derivedVideoWording) {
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
			expect(url).toBe(`${endpoint}/${taskId}`);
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
			resolve: async (host) => {
				lookups.push(host);
				return "93.184.216.34";
			},
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				const path = url.pathname + url.search;
				expect([resultPath, backupPath]).toContain(path);
				return media(path);
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{ rows, wording, now: () => now, feeds: async () => price },
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		async close() {
			await jobs.close();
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

async function queueOnce(draft: Request) {
	runtime = await open();
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
}

async function restart(rows = derivedVideoRows) {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open(rows);
	return runtime;
}

async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

async function refreshAndSettle(api: Awaited<ReturnType<typeof queueOnce>>) {
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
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

const output = `ToAPIs returns one video. ${checkedContainerDisclosure}`;
const pages: Record<string, { path: string; title: string; sha256: string }> = {
	[omni]: {
		path: "gemini-omni-flash-preview-official",
		title: "Gemini Omni Flash API reference",
		sha256: "46f7de343bf1e258bace3511a4fa2f20fd0a12f968362e71c17f3daccfcebe45",
	},
	[omni11]: {
		path: "gemini-omni-1.1-flash-preview-official",
		title: "Gemini Omni 1.1 API reference",
		sha256: "b8c82667793c707b75d3fa378c8c9811e548e0c3e7a7142bbf242489c4e79198",
	},
};

test.each([omni, omni11])(
	"%s sends its exact body once without a business ID, binds its disclosures and saves its recorded completion",
	async (target) => {
		runtime = await open();
		const { reviewed, click } = await review(runtime, textRequest(target, starts[target]));
		const body = {
			...starts[target],
			...(target === omni && { resolution: "720p" }),
			disable_nsfw: false,
			model: target,
			prompt,
		};
		expect(reviewed.preview as Record<string, unknown>).toEqual(body);
		expect(reviewed.wording).toMatchObject({
			samePath: `Same acknowledgement and recovery as verified happyhorse-1.1 on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${pages[target].sha256}). Siluet ran its check on toapis.com. New requests go to api.toapis.com. Siluet checked the file format with a paid text request on this model.`,
			routing: uncorrelatedDisclosure,
			d4: [d4Disclosure("toapis")],
			// The page states one output, so no count disclosure.
			scalarOptions: ["Temperature omitted (default unknown).", "Top P omitted (default unknown)."],
			evidence: {
				url: `https://docs.toapis.com/docs/en/api-reference/videos/${pages[target].path}/generation`,
				date: "2026-12-09",
				title: pages[target].title,
			},
		});
		expect(reviewed.wording.output).toContain(output);
		expect(reviewed.wording.output).toContain(
			"Siluet sends the prompt without media or a task override. The model infers the mode from the prompt and any input media.",
		);
		expect(reviewed.wording.output).toContain(
			"Siluet omits the previous interaction ID because ToAPIs does not explain where to get one or when it applies.",
		);
		expect(reviewed.wording.output).toContain(
			"MiniMax-Hailuo-02 is the offline representative for nested JSON objects.",
		);
		expect(reviewed.wording.output).toContain(
			`${omni} is the offline representative for the sampling settings Temperature and Top P.`,
		);
		expect(reviewed.wording.output.includes("contract-covered")).toBe(target === omni11);
		expect(reviewed.wording.output).not.toContain(unstatedCountDisclosure);
		expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 10 seconds.*1 second/);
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
		expect(job?.save_seconds).toBe(10);
		expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
			operationKey: key(target),
			result: { responseModel: target },
			recovery: "uncorrelated",
			submitObjects: ["video"],
			container: "checked",
		});
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				d4Disclosure("toapis"),
				uncorrelatedDisclosure,
				reviewed.wording.output,
			]),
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

async function expectUncertain(request: Request) {
	const { jobs, id, click, queue } = await queueOnce(request);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
	expect(await jobRow(id)).toMatchObject({ task_id: null });
	now += 10_000;
	await jobs.refresh(id);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(requests).toEqual([`POST ${endpoint}`]);
	expect(transfers).toBe(0);
}

for (const request of [textRequest(omni, starts[omni]), frameRequest(omni11), frameRequest(omni)]) {
	const { model: target, operation } = request.operationKey;
	const identity = [
		["a different task_id", { task_id: "tsk_vid_other" }],
		["object generation.task", { object: "generation.task" }],
		["the other Gemini model", { model: target === omni ? omni11 : omni }],
	] as const;
	test.each(target === omni && operation === "first-frame-to-video" ? [identity[2]] : identity)(
		`${target} ${operation} treats %s in the acknowledgement as uncertain`,
		async (_, edit) => {
			submit = () => acknowledgement(edit);
			await expectUncertain(request);
		},
	);
}

const storedLinks = (id: string) =>
	db.use((tx) => tx.all(sql`SELECT * FROM job_result_link WHERE job_id=${id}`));

const frameSelection: Record<string, string> = {
	[omni]: "10 seconds · 720p · 16:9 · Native synchronized audio.",
	[omni11]: "6 seconds · 1080p · 16:9 · Native synchronized audio.",
};

describe.each([omni, omni11])("%s image mode", (target) => {
	const request = frameRequest(target);
	const other = target === omni ? omni11 : omni;

	test("binds defaults and the masked frame and tracks an id-only acknowledgement", async () => {
		const { task_id: _, ...ack } = checks[target].acknowledgement.body;
		submit = () => Response.json(ack);
		const { id, reviewed, click, queue } = await queueOnce(request);
		const body = {
			...starts[target],
			...(target === omni && { resolution: "720p" }),
			model: target,
			prompt,
			disable_nsfw: false,
			image_urls: [frameUrl],
			metadata: { task: "image_to_video" },
		};
		expect(posts).toEqual([body]);
		expect(reviewed).toMatchObject({
			frames: ["Starting frame · pond.example.org"],
			requiresConsent: true,
			acceptUnknown: false,
			blockers: [],
			quote: { status: "unknown" },
			wording: {
				routing: expect.stringContaining(uncorrelatedDisclosure),
				d4: [d4Disclosure("toapis")],
				scalarOptions: [
					frameSelection[target],
					"Temperature omitted (default unknown).",
					"Top P omitted (default unknown).",
				],
				acceptance: "I accept the unknown price and Gallery Save limitations.",
				evidence: {
					date: "2026-12-09",
					url: `https://docs.toapis.com/docs/en/api-reference/videos/${target}/generation`,
				},
			},
		});
		expect(reviewed.preview as Record<string, unknown>).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			image_urls: reviewed.frames,
		});
		expect(JSON.stringify(reviewed)).not.toMatch(/boat\.jpg|private-frame|#crop/);
		expect(reviewed.wording.output).toContain(output);
		expect(reviewed.wording.framing).toContain("complete image link");
		expect(reviewed.wording.framing).toContain(
			"does not promise to reproduce it as the first frame",
		);
		expect(reviewed.wording.output).not.toContain(unstatedCountDisclosure);
		expect(reviewed.wording.save).toMatch(/10 seconds.*1 second/);
		expect(reviewed.wording.samePath).toContain(pages[target].sha256);
		expect(reviewed.wording.samePath).toContain(omni11);
		expect(
			reviewed.wording.samePath.includes("did not undergo the full lifecycle individually"),
		).toBe(target === omni);
		const job = await jobRow(id);
		expect(job).toMatchObject({
			business_id: null,
			video_poll_deadline: null,
			task_id: taskId,
			save_seconds: 10,
		});
		expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
			operationKey: request.operationKey,
			frames: ["start"],
			result: { responseModel: target },
			recovery: "uncorrelated",
			submitObjects: ["video"],
			container: "checked",
		});
		expect(JSON.stringify(job)).not.toMatch(inputSecrets);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(requests).toEqual([`POST ${endpoint}`]);
	});

	test("binds the signed query and consent and requires a fresh exact ID at Review and claim", async () => {
		runtime = await open();
		const { click } = await review(runtime, request);
		const changed = { ...click.draft, frames: [frameUrl.replace("private-frame", "other")] };
		expect(await runtime.queue.submit("owner", { ...click, draft: changed })).toEqual({
			error: "invalid",
		});
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		now += inventoryFreshMs;
		for (const state of ["stale", "absent"]) {
			if (state === "absent") {
				now -= inventoryFreshMs;
				await db.use((tx) =>
					tx.run(
						sql`UPDATE provider_inventory SET models=${JSON.stringify([other])} WHERE scope='video'`,
					),
				);
			}
			const held = await review(runtime, request);
			expect(held.reviewed.access).toMatchObject({ state });
			expect(held.reviewed.blockers.length).toBeGreaterThan(0);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { access: { state } },
			});
		}
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(requests).toEqual([]);
	});

	test("pauses on a conflicting task, result or sole clip before retaining links", async () => {
		const api = await queueOnce(request);
		const result = { type: "video", data: [{ url: resultUrl }] };
		const conflicts = [
			{ model: other },
			{ result: { ...result, model_id: other } },
			...(target === omni11
				? [
						{ object: "video" },
						{ id: "other" },
						{ task_id: "other" },
						{ result: { ...result, data: [{ url: resultUrl, task_id: "other" }] } },
					]
				: []),
		];
		for (const conflict of conflicts) {
			now += 15_000;
			status = () => read(-1, { result, ...conflict });
			await api.jobs.refresh(api.id);
			expect(await imageJobStore(db).get(api.id)).toMatchObject({
				state: "waiting",
				pause_reason: "unknown-status",
			});
		}
		expect(reads).toEqual(Array(conflicts.length).fill(taskId));
		expect(await storedLinks(api.id)).toEqual([]);
		expect(posts).toHaveLength(1);
		expect(transfers).toBe(0);
	});
});

test.each([
	[{}, "rejected"],
	[{ task_id: taskId }, "unknown"],
] as const)(
	"1.1 image mode redacts the echoed image on a refusal with %j",
	async (extra, state) => {
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		submit = () =>
			Response.json(
				{
					...extra,
					error: {
						code: "invalid_private_assets",
						param: "image_urls",
						message: `private-echo ${frameUrl}`,
					},
				},
				{ status: 400 },
			);
		const api = await queueOnce(frameRequest(omni11));
		const [job] = await api.jobs.list();
		expect(job.state).toBe(state);
		if (state === "rejected") expect(job.message).toMatch(/starting (image|frame)/i);
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		expect(JSON.stringify([job, await imageJobStore(db).get(api.id), messages])).not.toMatch(
			inputSecrets,
		);
		expect(await api.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
		expect(requests).toEqual([`POST ${endpoint}`]);
		expect(transfers).toBe(0);
	},
);

test("1.1 image mode keeps duplicate acknowledgement IDs uncertain", async () => {
	submit = () =>
		new Response(
			JSON.stringify(checks[omni11].acknowledgement.body).replace("{", '{"id":"other",'),
		);
	await expectUncertain(frameRequest(omni11));
});

test.each([
	["multiple clips with conflicting identities", [{ url: resultUrl, model: omni }, null]],
	["an unparseable backup", [{ url: resultUrl, fallback_url: "not a URL" }]],
] as const)("holds %s before delivery and keeps settled billing", async (_, data) => {
	const api = await queueOnce(frameRequest(omni11));
	status = () => finished({ data });
	await refreshAndSettle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: checks[omni11].reads.at(-1)?.billing.credits },
	});
	expect(await storedLinks(api.id)).toEqual([]);
	expect(transfers).toBe(0);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
});

test.each(["primary", "backup"])(
	"excludes the starting image echoed as the %s after restart",
	async (role) => {
		const primary = role === "primary";
		const target = primary ? omni : omni11;
		const request = frameRequest(target);
		// The output can share the input path and differ only by its signed query.
		const input = primary ? frameUrl : resultUrl.replace("omni-result-fixture", "private-frame");
		request.draft.frames = [input];
		const { id } = await queueOnce(request);
		const api = await restart();
		const echo = primary ? input.replace("#crop", "") : input;
		const item = primary
			? { url: echo, fallback_url: resultUrl }
			: { url: resultUrl, fallback_url: echo };
		status = () => finished({ data: [item] });
		media = () => new Response(null, { status: 404 });
		now += 10_000;
		await api.jobs.refresh(id);
		await settle(api);
		expect(transfers).toBe(primary ? 0 : 1);
		expect(await storedLinks(id)).toMatchObject(primary ? [] : [{ role: "primary" }]);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			...(primary && { library: "unsupported" }),
			billing: { status: "settled", credits: checks[target].reads.at(-1)?.billing.credits },
		});
		expect(JSON.stringify(await imageJobStore(db).get(id))).not.toMatch(inputSecrets);
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	},
);

function replaceReviewKey() {
	return db.use((c) =>
		c.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)} WHERE singleton=1`),
	);
}

test("a replacement Review key holds image delivery after restart without hiding billing", async () => {
	const { id } = await queueOnce(frameRequest(omni11));
	await replaceReviewKey();
	const api = await restart();
	status = () => finished();
	now += 10_000;
	await api.jobs.refresh(id);
	await settle(api);
	expect(transfers).toBe(0);
	expect(await storedLinks(id)).toEqual([]);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing: { status: "settled", credits: checks[omni11].reads.at(-1)?.billing.credits },
	});
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
});

test("after restart a backup redirect stops before resolving the starting image host", async () => {
	const { id } = await queueOnce(frameRequest(omni11));
	const api = await restart();
	media = (path) =>
		path === resultPath ? new Response(null, { status: 404 }) : Response.redirect(frameUrl, 302);
	status = () =>
		finished({
			data: [{ url: resultUrl, fallback_url: `https://${cdnHost}${backupPath}`, format: "mp4" }],
		});
	now += 10_000;
	await api.jobs.refresh(id);
	await settle(api);
	expect(lookups).toEqual([cdnHost, cdnHost]);
	expect(transfers).toBe(2);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		billing: { status: "settled", credits: checks[omni11].reads.at(-1)?.billing.credits },
	});
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
});

test("1.1 image mode tries the same clip’s backup when the primary fails", async () => {
	const api = await queueOnce(frameRequest(omni11));
	const attempts: string[] = [];
	media = (path) => {
		attempts.push(path);
		return path === backupPath ? clip() : new Response(null, { status: 404 });
	};
	status = () =>
		finished({
			data: [{ url: resultUrl, fallback_url: `https://${cdnHost}${backupPath}`, format: "MP4" }],
		});
	await refreshAndSettle(api);
	expect(attempts).toEqual([resultPath, backupPath]);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
});

test.each([
	["Flash text", textRequest(omni, starts[omni]), { status: "settled", credits: "48" }],
	["1.1 image", frameRequest(omni11), { status: "pending" }],
] as const)(
	"%s holds a MOV before download and retains only the encrypted result link across restart",
	async (_, request, billing) => {
		const api = await queueOnce(request);
		status = () =>
			read(-1, {
				...(request.operationKey.operation === "first-frame-to-video" && {
					billing,
					image_urls: [frameUrl],
					message: `private-echo ${frameUrl}`,
				}),
				expires_at: Math.floor(now / 1000) + 1000,
				result: { type: "video", data: [{ url: resultUrl, format: "mov" }] },
			});
		await refreshAndSettle(api);
		const reopened = await restart();
		const jobs = await reopened.jobs.list();
		expect(jobs).toMatchObject([{ state: "completed", library: "unsupported", billing }]);
		const primary = { position: 1, role: "primary" } as const;
		const links = await storedLinks(api.id);
		expect(links).toMatchObject([{ ...primary, ciphertext: expect.any(String) }]);
		const history = JSON.stringify([jobs, links, await imageJobStore(db).get(api.id)]);
		expect(history).not.toMatch(inputSecrets);
		expect(history).not.toMatch(/cdn\.example|omni-result-fixture/);
		const store = resultLinkStore(db, () => now);
		const disclosed = await db.use((tx) =>
			tx.transaction((t) => store.disclose(t, api.id, primary)),
		);
		expect(disclosed?.url).toBe(resultUrl);
		await replaceReviewKey();
		await restart();
		const after = resultLinkStore(db, () => now);
		const image = request.operationKey.operation === "first-frame-to-video";
		const link = await db.use((tx) => tx.transaction((t) => after.disclose(t, api.id, primary)));
		expect(link?.url).toBe(image ? undefined : resultUrl);
		expect((await db.use((tx) => after.metadata(tx, [api.id]))).get(api.id)).toMatchObject([
			{ ...primary, state: image ? "unavailable" : "available" },
		]);
		expect(transfers).toBe(0);
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	},
);

test("each composer starts on its own values", () => {
	for (const target of [omni, omni11]) {
		for (const operation of ["text-to-video", "first-frame-to-video"] as const) {
			const row = videoQueueRowFor(key(target, operation));
			if (!row) throw new Error(`Missing ${target} ${operation}.`);
			expect(createDerivedVideoDraft(row).options as Record<string, unknown>).toEqual(
				starts[target],
			);
		}
	}
});

test.each([
	[omni, "11 seconds", { duration: 11 }],
	[omni, "2 seconds", { duration: 2 }],
	[omni, "1:1", { aspect_ratio: "1:1" }],
	[omni, "a resolution", { resolution: "720p" }],
	[omni, "metadata", { metadata: { temperature: 1 } }],
	[omni, "a string temperature", { "metadata.temperature": "1" }],
	[omni, "a seed", { seed: 7 }],
	[omni11, "4K at 16:9", { resolution: "4K" }],
	[omni11, "4K at 9:16", { resolution: "4K", aspect_ratio: "9:16" }],
	[omni11, "an omitted duration", { duration: undefined }],
	[omni11, "a forged D4 value", { disable_nsfw: true }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const options: Record<string, unknown> = { ...starts[target], ...edit };
	for (const [wire, value] of Object.entries(edit)) if (value === undefined) delete options[wire];
	const input = parseDerivedVideoRequest(textRequest(target, options), "review");
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test.each([omni, omni11])(
	"%s rejects task overrides, interaction IDs and media even alongside valid sampling",
	async (target) => {
		runtime = await open();
		const options = { ...starts[target], "metadata.temperature": 0, "metadata.topP": 0.5 };
		const { click } = await review(runtime, textRequest(target, options));
		for (const edit of [
			...["text_to_video", "image_to_video", "reference_to_video", "edit", "extend", ""].map(
				(task) => ({ "metadata.task": task }),
			),
			{ task: "text_to_video" },
			{ "metadata.previous_interaction_id": taskId },
			{ "metadata.previous_interaction_id": "siluet-example" },
			{ previous_interaction_id: "example" },
			{ "metadata.delivery": "uri" },
			{ "metadata.candidateCount": 1 },
			{ "metadata.candidate_count": 1 },
			{ "metadata.top_p": 0.5 },
			{ "metadata.generateAudio": true },
			{ "metadata.negativePrompt": "clouds" },
			{ "metadata.seed": 1 },
			{ metadata: {} },
			{ metadata: { task: "text_to_video" } },
			{ metadata: { previous_interaction_id: "example" } },
			{ image_urls: ["https://example.com/image.jpg"] },
			{ video_list: [{ video_url: "https://example.com/video.mp4" }] },
		]) {
			const changed = textRequest(target, { ...options, ...edit });
			const input = parseDerivedVideoRequest(changed, "review");
			if (input) expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
			const submit = parseDerivedVideoRequest(
				{ ...changed, token: click.token, acceptUnknown: true },
				"submit",
			);
			if (submit) expect(await runtime.queue.submit("owner", submit)).toEqual({ error: "invalid" });
		}
		expect(requests).toEqual([]);
	},
);

test.each(["16:9", "9:16"])(
	"Flash at %s requires an explicit 3–10 second duration",
	async (aspect_ratio) => {
		runtime = await open();
		let token: string | undefined;
		for (let duration = 3; duration <= 10; duration++) {
			const { reviewed } = await review(runtime, textRequest(omni, { duration, aspect_ratio }));
			expect(reviewed.preview).toMatchObject({ duration, aspect_ratio, resolution: "720p" });
			expect(reviewed.blockers).toEqual([]);
			token = reviewed.token;
		}
		const missing = textRequest(omni, { aspect_ratio });
		const input = parseDerivedVideoRequest(missing, "review");
		if (!input) throw new Error("Missing draft.");
		expect(await runtime.queue.review("owner", input)).toEqual({ error: "invalid" });
		// Removing duration after a valid Review cannot turn it into an automatic request.
		const changed = parseDerivedVideoRequest({ ...missing, token, acceptUnknown: true }, "submit");
		if (!changed) throw new Error("Missing claim.");
		expect(await runtime.queue.submit("owner", changed)).toEqual({ error: "invalid" });
		expect(requests).toEqual([]);
	},
);

test("1.1 queues 360p and 720p at 9:16", async () => {
	for (const resolution of ["360p", "720p"]) {
		rawPosts = [];
		const options = { duration: 3, resolution, aspect_ratio: "9:16" };
		await queueOnce(textRequest(omni11, options));
		expect(rawPosts).toEqual([
			JSON.stringify({ ...options, disable_nsfw: false, model: omni11, prompt }),
		]);
		await runtime?.close();
		runtime = undefined;
	}
});

test.each([omni, omni11])(
	"%s rejects an unused Review without the mode disclosure even if its body and pin match",
	async (target) => {
		runtime = await open(derivedVideoRows, (row, body) => {
			const words = derivedVideoWording(row, body);
			return {
				...words,
				output: words.output.replace(/Siluet sends the prompt.*?any input media\. /, ""),
			};
		});
		const { click, reviewed } = await review(runtime, textRequest(target, starts[target]));
		expect(reviewed.wording.output).not.toContain("infers the mode");
		await runtime.close();
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	},
);

test("a stale container note leaves each Gemini row Review-only", async () => {
	const edited = {
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			return row?.containerNote
				? ({
						...row,
						containerNote: { ...row.containerNote, statusGuide: "f".repeat(64) },
					} as typeof row)
				: row;
		},
	};
	for (const target of [omni, omni11]) {
		runtime = await open(edited);
		const { reviewed, click } = await review(runtime, textRequest(target, starts[target]));
		expect(reviewed.blockers).toEqual([containerNoteBlocker]);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await runtime.close();
		runtime = undefined;
	}
	expect(requests).toEqual([]);
});

// The historical text checks supply response shapes only. Exercise the seven D2 cases
// on the text sampling representative and on 1.1 for image mode.
const fractions = { temperature: 1.2345, topP: 0.6789 };
const samplingOptions = {
	"metadata.temperature": fractions.temperature,
	"metadata.topP": fractions.topP,
};
const edge = retimeClip(h264Aac(), 11, 2);
const editList = "moov/trak#0/edts/elst";
describe.each([
	["Flash text", textRequest(omni, { ...starts[omni], ...samplingOptions })],
	["1.1 image", frameRequest(omni11, { ...starts[omni11], ...samplingOptions })],
] as const)("%s", (_, sampling) => {
	const target = sampling.operationKey.model;
	const image = sampling.operationKey.operation === "first-frame-to-video";
	async function sampleOnce() {
		const api = await queueOnce(sampling);
		expect(posts).toEqual([
			{
				model: target,
				prompt,
				...starts[target],
				...(image ? { image_urls: [frameUrl] } : { resolution: "720p" }),
				disable_nsfw: false,
				metadata: { ...fractions, ...(image && { task: "image_to_video" }) },
			},
		]);
		return api;
	}

	test.each([
		["11 seconds", edge, "saved"],
		[
			"one tick over 11 seconds",
			setField(edge, editList, 8, payload(edge, editList).readUInt32BE(8) + 1),
			"unsupported",
		],
	] as const)("checks %s against the 10 s limit and 1 s allowance", async (_, bytes, library) => {
		const api = await sampleOnce();
		media = () => new Response(bytes, { headers: { "content-type": "video/mp4" } });
		status = () => finished();
		await refreshAndSettle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library,
			billing: { status: "settled", credits: checks[target].reads.at(-1)?.billing.credits },
		});
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	});

	test("sends the signed fractions once and saves without persisting the settings in Jobs", async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		const api = await sampleOnce();
		if (image) {
			expect(api.reviewed.preview).toMatchObject({
				metadata: posts[0].metadata,
				image_urls: api.reviewed.frames,
			});
			expect(JSON.stringify(api.reviewed)).not.toMatch(/private-frame|#crop/);
		} else expect(api.reviewed.preview as Record<string, unknown>).toEqual(posts[0]);
		expect(api.reviewed.wording.scalarOptions).toEqual([
			...(image ? [frameSelection[target]] : []),
			"Temperature 1.2345.",
			"Top P 0.6789.",
		]);
		expect((await jobRow(api.id))?.video_terms).not.toMatch(/1\.2345|0\.6789/);
		status = () => finished();
		await refreshAndSettle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
		expect(transfers).toBe(1);
		expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		expect(direct).not.toHaveBeenCalled();
	});

	test("confirms a filtering refusal without retry", async () => {
		submit = () =>
			Response.json(
				{
					error: {
						code: "invalid_request",
						type: "invalid_request_error",
						param: "disable_nsfw",
						message: "Unknown parameter",
					},
				},
				{ status: 400 },
			);
		const api = await sampleOnce();
		expect((await api.jobs.list())[0]).toMatchObject({ state: "rejected" });
		expect(await api.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
	});

	test("records an async-submit throttle", async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" } },
			);
		const api = await sampleOnce();
		expect((await api.jobs.list())[0]).toMatchObject({ throttled: true });
		const gate = await db.use((c) =>
			c.get<{ submit_after: number }>(
				sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
			),
		);
		expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30000);
		expect(reads).toEqual([]);
	});

	test("does not fetch an expired result", async () => {
		const api = await sampleOnce();
		status = () => finished({ expired: true });
		await refreshAndSettle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "expired" });
		expect(transfers).toBe(0);
	});

	test("retries a failed download only on the same task", async () => {
		media = () => new Response(null, { status: 404 });
		const api = await sampleOnce();
		status = () => finished();
		await refreshAndSettle(api);
		for (const wait of [30000, 120000]) {
			now += wait;
			api.autoSave.start();
			await settle(api);
		}
		expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
		media = clip;
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	});

	test.each(["lost", "accepted"])(
		"%s acknowledgement replays after restart and withdrawal",
		async (outcome) => {
			if (outcome === "lost") submit = () => new Response(null, { status: 502 });
			const api = await sampleOnce();
			if (outcome === "lost") {
				expect((await api.jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
				await api.jobs.lookup(api.id);
				await api.jobs.refresh(api.id);
			} else {
				expect((await api.jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
				await providerStore(db).remove("toapis");
			}
			const reopened = await restart({ ...derivedVideoRows, row: () => undefined });
			now += 60000;
			if (outcome === "lost") {
				await reopened.jobs.refresh(api.id);
				await reopened.jobs.lookup(api.id);
				expect((await reopened.jobs.list())[0]).toMatchObject({
					state: "unknown",
					canLookup: false,
				});
			}
			expect(await reopened.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
			expect(posts).toHaveLength(1);
			expect(reads).toEqual([]);
		},
	);

	test("binds consent, exact settings, the current host listing and a late descriptor withdrawal", async () => {
		let remaining = Infinity;
		runtime = await open({
			...derivedVideoRows,
			row: (key) => (--remaining < 0 ? undefined : derivedVideoRows.row(key)),
		});
		const { click } = await review(runtime, sampling);
		if (!image)
			expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
		expect(
			await runtime.queue.submit("owner", {
				...click,
				draft: { ...click.draft, options: { ...click.draft.options, "metadata.topP": 0 } },
			}),
		).toEqual({ error: "invalid" });
		remaining = 1;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		remaining = Infinity;
		await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET models=${JSON.stringify([target])},origin='https://toapis.com' WHERE scope='video'`,
			),
		);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	});
});

test("an unused pre-sampling Flash Review is stale even when both settings are still omitted", async () => {
	runtime = await open();
	const { reviewed, click } = await review(runtime, textRequest(omni, starts[omni]));
	const { scalarOptions, ...wording } = reviewed.wording;
	const row = derivedVideoRows.row(click.key);
	const sign = await reviewSigner(db);
	const terms = (digest: string, words: unknown) =>
		sign(
			"derived-video-terms-v1",
			"https://api.toapis.com",
			{ revision: 1, state: "listed", checkedAt: now, basis: "snapshot" },
			reviewed.quote,
			true,
			reviewed.preview,
			digest,
			row?.save,
			words,
			[],
		);
	expect(terms(row?.contract ?? "", reviewed.wording)).toBe(reviewed.token.split(".")[1]);
	const previous = terms("f60843d26bfc5c57f0f395e37e850aed9195caffe2b20bec02627a921834152e", {
		...wording,
		samePath: `Same request path as verified happyhorse-1.1 on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${pages[omni].sha256}). Siluet ran its check on toapis.com. New requests go to api.toapis.com. Siluet tested this model only with one paid check of its file format.`,
		output,
	});
	const id = crypto.randomUUID();
	const signature = sign(
		"derived-video-review-v1",
		id,
		previous,
		"owner",
		click.key,
		click.draft,
		1,
		0,
	);
	expect(
		await runtime.queue.submit("owner", { ...click, token: [id, previous, signature].join(".") }),
	).toMatchObject({ error: "stale" });
	expect(requests).toEqual([]);
});
