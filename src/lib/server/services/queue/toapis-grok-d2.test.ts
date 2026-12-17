// The Grok D2 fixtures use the redacted acknowledgement and status reads from the December 9
// text check. Frame inputs, image references and CDN links are synthetic. Offline only.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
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
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { unknownVideoPriceAcceptance } from "../../../shared/video-studio/seedance-review";
import { imageJobStore, jobPollDeadline } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import grokCheck from "../../providers/toapis/grok-video-1.5.check.json";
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
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";
import { grokDurationNote } from "./derived-video/review/toapis/model-pages";
import { resolveQueueVideo } from "./derived-video/rows";
import { jobRow, reviewVideo, seedVideoAccess, settle } from "./toapis-video.fixture";

const credential = "fixture-grok-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/grok.mp4?sig=grok-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const grok = "grok-video-1.5";
const prompt = "A paper boat drifts across a still pond at dawn.";

// The recorded responses: the acknowledgement, then queued, in-progress and completed reads.
const recorded = grokCheck;
const taskId = recorded.acknowledgement.body.id;
const recordedRead = (index: number) => {
	const { body, usage, billing } = recorded.reads[index] as (typeof recorded.reads)[number] & {
		usage?: unknown;
	};
	return { ...body, ...(usage !== undefined && { usage }), billing };
};
const completedIndex = recorded.reads.length - 1;
const inProgressIndex = recorded.reads.findIndex(({ body }) => body.status === "in_progress");

const key = (
	model: string,
	operation:
		| "text-to-video"
		| "first-frame-to-video"
		| "first-and-last-frame-to-video"
		| "image-reference-to-video" = "text-to-video",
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
// The composer's starting values (G16): 1080p at 16:9 and the page's 8 s.
const start = { duration: 8, resolution: "1080p", aspect_ratio: "16:9" } as const;
const grokRequest = textRequest(grok, start);
type Request = ReturnType<typeof textRequest>;

const first = "http://dawn.example.org/pond.jpg?sig=private-start%2B1#light";
const last = "https://dusk.example.org/boat.png?sig=private-end%2F2#dark";
const inputSecrets =
	/dawn\.example|dusk\.example|lake\d\.example|sky\.jpg|private-sky|#cloud|pond\.jpg|boat\.png|private-start|private-end|#light|#dark|private-echo/;
function frameRequest(paired: boolean) {
	const operationKey = key(grok, paired ? "first-and-last-frame-to-video" : "first-frame-to-video");
	const frames = paired ? [first, last] : [first];
	return {
		...grokRequest,
		operationKey,
		draft: {
			...grokRequest.draft,
			operation: operationKey.operation,
			frames: frames.map((link) => `  ${link}  `),
		},
	};
}
const single = frameRequest(false);
const pair = frameRequest(true);
const referenceOptions = { ...start, resolution: "720p" };
const links = [
	first,
	...Array.from(
		{ length: 5 },
		(_, i) => `https://lake${i}.example.org/sky.jpg?sig=private-sky${i}#cloud`,
	),
	last,
];
function referenceRequest(references: string[]) {
	const operationKey = key(grok, "image-reference-to-video");
	return {
		...grokRequest,
		operationKey,
		draft: {
			...grokRequest.draft,
			operation: operationKey.operation,
			options: referenceOptions,
			references: references.map((link) => `  ${link}  `),
		},
	};
}
const repeated = [first, last, first, ...links.slice(1, 5)];
const references = referenceRequest(repeated);
const imageRequests = [
	["paired frames", pair],
	["ordered references", references],
] as const;
const lifecycle = [["text", grokRequest], ...imageRequests] as const;
const billing = { status: "settled", credits: "2.04", usd: "0.0102" };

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
let resolvedHosts: string[];
let model: string;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const acknowledgement = (edit: Record<string, unknown> = {}) =>
	Response.json({ ...recorded.acknowledgement.body, model, ...edit });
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
	read(completedIndex, {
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
	resolvedHosts = [];
	model = grok;
	submit = () => acknowledgement();
	status = () => read(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await seedVideoAccess(db, credential, now, [grok]);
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
			resolve: async (host) => {
				resolvedHosts.push(host);
				return "93.184.216.34";
			},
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
		{ rows, now: () => now, feeds },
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

function review(api: Awaited<ReturnType<typeof open>>, draft: Request) {
	model = draft.operationKey.model;
	return reviewVideo(api.queue, draft);
}

async function queueOnce(draft: Request = grokRequest) {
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

const storedLinks = (id: string) =>
	db.use((tx) => tx.all(sql`SELECT * FROM job_result_link WHERE job_id=${id}`));

async function refresh(api: Awaited<ReturnType<typeof open>>, id: string) {
	now += 10_000;
	await api.jobs.refresh(id);
	await settle(api);
}

const wording = {
	samePath:
		"grok-video-1.5 is the verified ToAPIs representative for text-to-video with an explicit generation mode and no request lookup, reading the clip by its task ID. Options from ToAPIs’ API reference read 2026-12-09 (d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089). Siluet ran its check on toapis.com. New requests go to api.toapis.com.",
	routing: uncorrelatedDisclosure,
	d4: [seedreamEligibilityNote],
	output: `${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
	evidence: {
		url: "https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation",
		date: "2026-12-09",
		title: "Grok Video 1.5 API reference",
	},
};
const sentBody = (options: Record<string, unknown> = start) => ({
	...options,
	video_generation_mode: "text_to_video",
	disable_nsfw: false,
	model: grok,
	prompt,
});

const frameBody = (paired: boolean) => ({
	...sentBody(),
	video_generation_mode: "first_frame_image_to_video",
	image: first,
	...(paired && { last_frame: last }),
});

const referenceBody = (images: string[]) => ({
	...sentBody(referenceOptions),
	video_generation_mode: "reference_images_to_video",
	reference_images: images,
});

// 1. Acceptance.
test("grok-video-1.5 sends its text-mode body once without a business ID, reads only its task ID and saves the clip", async () => {
	runtime = await open();
	const { reviewed, click } = await review(runtime, grokRequest);
	expect(reviewed.preview as Record<string, unknown>).toEqual(sentBody());
	expect(reviewed.wording).toMatchObject(wording);
	expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 15 seconds.*1 second/);
	// The page's 15 s is the most any account gets: "the available maximum depends on the selected
	// mode and account tier" (78). Save keeps 15 s; Review states the account's lower limit apart.
	expect(reviewed.wording.save).toContain(grokDurationNote);
	expect(reviewed.wording).not.toHaveProperty("scalarOptions");
	expect(reviewed).toMatchObject({
		requiresConsent: true,
		acceptUnknown: false,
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
	// The check's body shape at this cell: no business, callback or trace field.
	expect(rawPosts).toEqual([JSON.stringify(sentBody())]);
	const job = await jobRow(db, claim.jobId);
	expect(job).toMatchObject({ business_id: null, video_poll_deadline: null, task_id: taskId });
	expect(job?.save_seconds).toBe(15);
	expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
		expect.arrayContaining([
			seedreamEligibilityNote,
			uncorrelatedDisclosure,
			`${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
		]),
	);
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		operationKey: key(grok),
		result: { responseModel: grok },
		formats: { sent: null, expected: "video/mp4" },
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		container: "checked",
	});
	expect((await runtime.jobs.list())[0]).toMatchObject({
		state: "waiting",
		taskId,
		canLookup: false,
	});
	await verifySave(runtime, claim.jobId);
});

test("frame and reference requests match the generation guide with the fixed D4 setting", () => {
	for (const request of [single, pair]) {
		const paired = request === pair;
		// Generation guide lines 132–149 and 170–183, plus the fixed D4 field.
		const example = {
			prompt: paired
				? "The camera glides from the first scene into the last"
				: "A cinematic product shot with a slow camera push-in",
			frames: [
				"https://example.com/first-frame.jpg",
				...(paired ? ["https://example.com/last-frame.jpg"] : []),
			],
			options: { duration: paired ? 6 : 8, resolution: "720p", aspect_ratio: "16:9" },
		};
		const parsed = parseDerivedVideoRequest(
			{ ...request, draft: { ...request.draft, ...example } },
			"review",
		);
		expect<unknown>(parsed && resolveQueueVideo(parsed, derivedVideoRows)?.body).toEqual({
			model: "grok-video-1.5",
			video_generation_mode: "first_frame_image_to_video",
			prompt: example.prompt,
			image: example.frames[0],
			...(paired && { last_frame: example.frames[1] }),
			...example.options,
			disable_nsfw: false,
		});
	}

	// Generation guide lines 153–168, plus the fixed D4 field.
	const example = ["https://example.com/reference-a.jpg", "https://example.com/reference-b.jpg"];
	const guide = referenceRequest(example);
	guide.draft.prompt = "A cinematic product shot with a slow camera push-in";
	const parsed = parseDerivedVideoRequest(guide, "review");
	expect<unknown>(parsed && resolveQueueVideo(parsed, derivedVideoRows)?.body).toEqual({
		model: "grok-video-1.5",
		prompt: guide.draft.prompt,
		video_generation_mode: "reference_images_to_video",
		reference_images: example,
		duration: 8,
		resolution: "720p",
		aspect_ratio: "16:9",
		disable_nsfw: false,
	});
});

test("one through seven references keep their order and repeats in explicit reference mode", () => {
	for (let count = 1; count <= 7; count++) {
		const images = repeated.slice(0, count);
		const input = parseDerivedVideoRequest(referenceRequest(images), "review");
		expect<unknown>(input && resolveQueueVideo(input, derivedVideoRows)?.body).toEqual(
			referenceBody(images),
		);
	}
});

function signedLinkEdits(draft: typeof pair.draft | typeof references.draft) {
	if ("references" in draft) {
		const links = draft.references;
		return [
			{ references: [links[1], links[0], ...links.slice(2)] },
			{ references: links.slice(1) },
			{ references: links.with(2, links[2].replace("private-start", "changed")) },
			{ references: links.with(6, links[6].replace("#cloud", "#other")) },
		];
	}
	const { frames } = draft;
	const edits = [{ frames: frames.map((link) => link.replace("private-start", "changed")) }];
	if (frames.length === 2)
		edits.push(
			{ frames: frames.map((link) => link.replace("private-end", "changed")) },
			{ frames: frames.map((link) => link.replace("#dark", "#other")) },
			{ frames: [...frames].reverse() },
		);
	return edits;
}

for (const request of [single, pair, references]) {
	const paired = request === pair;
	const { operation } = request.operationKey;
	test(`${operation} scopes the offline and MP4 checks and asks for one fresh approval`, async () => {
		runtime = await open();
		const { reviewed } = await review(runtime, request);
		expect(reviewed).toMatchObject({
			requiresConsent: true,
			acceptUnknown: false,
			requiresAcknowledgement: false,
			quote: { status: "unknown" },
			blockers: [],
			wording: {
				acceptance: unknownVideoPriceAcceptance,
				d4: wording.d4,
				output: expect.stringContaining(wording.output),
				routing: expect.stringContaining(uncorrelatedDisclosure),
				evidence: wording.evidence,
			},
		});
		expect(reviewed).not.toHaveProperty("requiresTerms");
		const { samePath, framing, save, scalarOptions } = reviewed.wording;
		expect(samePath).toContain(recorded.page.sha256);
		if (request === references) {
			expect(samePath).toMatch(/reference/i);
			const guidance = [
				reviewed.wording.selection,
				framing,
				...(scalarOptions ?? []),
				...(reviewed.wording.references ?? []),
			].join(" ");
			expect(guidance).toContain("720p · 16:9");
			expect(guidance).toMatch(/7 reference images/i);
			expect(guidance).toMatch(/repeat/i);
			expect(guidance).toMatch(/order/i);
			expect(guidance).toMatch(/starting frame|first frame/i);
		} else {
			expect(reviewed.wording.selection).toBe("Selected output · 1080p · 16:9");
			expect(samePath).toMatch(/starting and ending frames|paired frames/i);
			expect(/individually|separate|alone/i.test(samePath)).toBe(!paired);
		}
		expect(samePath).toMatch(/offline/i);
		expect(samePath).toMatch(/MP4.*text|text.*MP4/);
		expect(samePath).toContain(" toapis.com");
		expect(samePath).toContain("New requests go to api.toapis.com.");
		expect(save).toContain(grokDurationNote);
		expect(save).toMatch(/15 seconds.*1 second/);
		expect([framing, ...(scalarOptions ?? [])].join(" ")).toContain("8 seconds");
		expect(framing).toMatch(/(complete|full).*link/i);
		expect(framing).toMatch(/JPEG.*PNG.*WebP.*ICO.*25 MiB.*8.*512/);
		expect(framing).toMatch(/mode.*content/);
		expect(framing).toMatch(/account/i);
		expect(/ending frame.*reject|reject.*ending frame/i.test(framing ?? "")).toBe(paired);
		expect(JSON.stringify(reviewed.wording)).not.toMatch(/Seedance|20 minutes|2\.04|0\.0102/);

		expect(requests).toEqual([]);
	});

	test(`${operation} signs the complete links, masks the preview and sends only the selected inputs`, async () => {
		using direct = spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
		runtime = await open();
		const { click, reviewed } = await review(runtime, request);
		const { samePath, framing } = reviewed.wording;
		const body = request === references ? referenceBody(repeated) : frameBody(paired);
		const labels =
			request === references
				? repeated.map((_, i) => `Reference image ${i + 1}`)
				: ["Starting frame · dawn.example.org", "Ending frame · dusk.example.org"].slice(
						0,
						paired ? 2 : 1,
					);
		if (request === references) {
			expect(reviewed.references).toEqual(
				labels.map((label, i) => `${label} · ${new URL(repeated[i]).hostname}`),
			);
			expect(reviewed.frames).toEqual([]);
		} else expect(reviewed.frames).toEqual(labels);
		expect(reviewed.preview as Record<string, unknown>).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			...(request === references
				? { reference_images: labels.map((label) => `[${label} URL hidden]`) }
				: { image: labels[0], ...(paired && { last_frame: labels[1] }) }),
		});
		expect(JSON.stringify(reviewed)).not.toMatch(
			/pond\.jpg|boat\.png|sky\.jpg|private-|#light|#dark|#cloud/,
		);
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		for (const edit of [
			...signedLinkEdits(request.draft),
			{ options: { ...request.draft.options, duration: 7 } },
		]) {
			expect(
				await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, ...edit } }),
			).toEqual({ error: "invalid" });
		}
		expect(requests).toEqual([]);
		const claim = await runtime.queue.submit("owner", click);
		if (!("jobId" in claim)) throw new Error("Missing image claim.");
		expect(posts).toEqual([body]);
		expect(requests).toEqual([`POST ${endpoint}`]);
		const job = await jobRow(db, claim.jobId);
		expect(job).toMatchObject({
			business_id: null,
			video_poll_deadline: null,
			task_id: taskId,
			save_seconds: 15,
		});
		const contract = JSON.parse(job?.contract ?? "{}");
		if (request === references) expect(contract).not.toHaveProperty("frames");
		expect(contract).toMatchObject({
			operationKey: request.operationKey,
			...(request === references
				? { references: 7 }
				: { frames: paired ? ["start", "end"] : ["start"] }),
			imageInput: { tags: labels.map(() => expect.any(String)), binding: expect.any(String) },
			result: { responseModel: grok },
			recovery: "uncorrelated",
			submitObjects: ["generation.task"],
			container: "checked",
		});
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				samePath,
				framing,
				seedreamEligibilityNote,
				reviewed.wording.routing,
				reviewed.wording.output,
			]),
		);
		if (request !== single) await verifySave(runtime, claim.jobId);
		const jobs = await runtime.jobs.list();
		if (request === references) expect(jobs[0].references).toEqual(labels);
		expect(JSON.stringify([jobs, await imageJobStore(db).get(claim.jobId)])).not.toMatch(
			inputSecrets,
		);
		expect(resolvedHosts).toEqual(request === single ? [] : [cdnHost]);
		expect(direct).not.toHaveBeenCalled();
	});

	test(`${operation} requires fresh exact-model access at Review and claim`, async () => {
		let withdraw = false;
		runtime = await open(derivedVideoRows, async () => {
			if (withdraw) {
				withdraw = false;
				await db.use((tx) =>
					tx.run(
						sql`UPDATE provider_inventory SET models='["grok-video-1.0"]' WHERE scope='video'`,
					),
				);
			}
			return price;
		});
		const { click } = await review(runtime, request);
		now += inventoryFreshMs;
		for (const state of ["stale", "absent"]) {
			if (state === "absent") {
				now -= inventoryFreshMs;
				// Supersede the fresh listing during Review’s asynchronous price read.
				withdraw = true;
			}
			const { reviewed } = await review(runtime, request);
			expect(reviewed.access).toMatchObject({ state });
			expect(reviewed.blockers.length).toBeGreaterThan(0);
			expect(await runtime.queue.submit("owner", click)).toMatchObject({
				error: "stale",
				review: { access: { state }, acceptUnknown: false },
			});
		}
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(requests).toEqual([]);
	});

	test(`${operation} pauses before delivery on conflicting status or clip identity`, async () => {
		const api = await queueOnce(request);
		const result = { type: "video", data: [{ url: resultUrl }] };
		for (const edit of [
			{ model: "grok-video-1.0" },
			{ task_id: "tsk_vid_other" },
			{ result: { ...result, data: [{ url: resultUrl, task_id: "tsk_vid_other" }] } },
		]) {
			status = () => read(completedIndex, { result, ...edit });
			now += 15_000;
			await api.jobs.refresh(api.id);
			expect(await imageJobStore(db).get(api.id)).toMatchObject({
				state: "waiting",
				pause_reason: "unknown-status",
			});
		}
		expect(requests).toEqual([`POST ${endpoint}`, ...Array(3).fill(`GET ${endpoint}/${taskId}`)]);
		expect(await storedLinks(api.id)).toEqual([]);
		expect(transfers).toBe(0);
	});
}

async function verifySave(api: Awaited<ReturnType<typeof open>>, id: string) {
	// The recorded reads, in order: queued, in progress, then the settled completion.
	for (const response of [() => read(0), () => read(inProgressIndex), () => finished()]) {
		status = response;
		now += 10_000;
		await api.jobs.refresh(id);
	}
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "saved",
		billing,
	});
	expect(await createGallery(db).list()).toHaveLength(1);
	expect(requests).toEqual([`POST ${endpoint}`, ...Array(3).fill(`GET ${endpoint}/${taskId}`)]);
	expect(readKeys).toEqual(Array(3).fill(`Bearer ${credential}`));
	expect(transfers).toBe(1);
	expect(posts).toHaveLength(1);
}

test("the first status span runs 600 s from the durable acknowledgement", async () => {
	const { id } = await queueOnce();
	const job = await jobRow(db, id);
	expect(
		jobPollDeadline({
			business_id: job?.business_id ?? null,
			video_terms: job?.video_terms ?? null,
			video_poll_deadline: job?.video_poll_deadline ?? null,
			poll_deadline: null,
			submission_recorded_at: job?.submission_recorded_at ?? null,
			task_id: job?.task_id ?? null,
		}),
	).toBe(now + 600_000);
});

// 2. Confirmed rejection.
test.each(lifecycle)(
	"%s confirms a rejection and replays without a second POST",
	async (_, request) => {
		using errors = spyOn(console, "error");
		using warnings = spyOn(console, "warn");
		using logs = spyOn(console, "log");
		const refusal =
			request === references
				? {
						code: "invalid_private_assets",
						param: "reference_images",
						message: `private-echo ${repeated.join(" ")}`,
					}
				: {
						code: "invalid_request",
						type: "invalid_request_error",
						param: request === pair ? "last_frame" : "video_generation_mode",
						message:
							request === pair
								? `private-echo ${first} ${last}`
								: "Mode does not match the media fields",
					};
		submit = () => Response.json({ error: refusal }, { status: 400 });
		const { jobs, queue, id, click } = await queueOnce(request);
		const [job] = await jobs.list();
		expect(job.state).toBe("rejected");
		if (request === references) {
			expect(job.message).toMatch(/refused .*reference image/i);
			expect(job.message).not.toMatch(/reference image \d|frame/i);
			expect(posts).toEqual([referenceBody(repeated)]);
		} else expect(posts).toEqual([request === pair ? frameBody(true) : sentBody()]);
		const messages = [errors, warnings, logs].flatMap((log) => log.mock.calls);
		expect(
			JSON.stringify([await jobs.list(), await imageJobStore(db).get(id), messages]),
		).not.toMatch(inputSecrets);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

// 3. Uncertain submission, with decision 2's lost acknowledgement.
test.each(lifecycle)(
	"%s keeps a lost acknowledgement uncertain across restart and replay",
	async (_, request) => {
		submit = () => new Response(null, { status: 502 });
		const { jobs, id, click } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		now += 10_000;
		await jobs.lookup(id);
		await jobs.refresh(id);
		const reopened = await restart();
		now += 60_000;
		await reopened.jobs.refresh(id);
		await reopened.jobs.lookup(id);
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
		expect((await reopened.jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		expect(await jobRow(db, id)).toMatchObject({ business_id: null, task_id: null });
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
	},
);

test("a task-free frame refusal names neither input and does not retry without the ending frame", async () => {
	submit = () =>
		Response.json(
			{
				error: { code: "invalid_private_assets", message: `private-echo ${last}` },
			},
			{ status: 400 },
		);
	const api = await queueOnce(pair);
	const [job] = await api.jobs.list();
	expect(job.state).toBe("rejected");
	expect(job.message).toContain("refused a frame");
	expect(JSON.stringify([job, await imageJobStore(db).get(api.id)])).not.toMatch(inputSecrets);
	expect(await api.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
	expect(requests).toEqual([`POST ${endpoint}`]);
	expect(transfers).toBe(0);
});

test.each([
	// The page documents only generation.task on submit (193).
	["object video", { object: "video" }, grokRequest],
	["no object", { object: undefined }, grokRequest],
	["another model", { model: "grok-video-1.0" }, grokRequest],
	["no task ID", { id: undefined }, grokRequest],
	["a different task_id", { task_id: "tsk_vid_other" }, grokRequest],
	["another model for a starting frame", { model: "grok-video-1.0" }, single],
	["a conflicting task_id for paired frames", { task_id: "tsk_vid_other" }, pair],
	["a video object for paired frames", { object: "video" }, pair],
])(
	"an acknowledgement with %s is uncertain: zero reads and zero resubmissions",
	async (_, edit, request) => {
		submit = () => acknowledgement(edit);
		const { jobs, id, click, queue } = await queueOnce(request);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: false });
		now += 10_000;
		await jobs.refresh(id);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
	},
);

test("reads stay under the submitting credential revision: a rotated key reads nothing", async () => {
	const api = await queueOnce();
	expect(await providerStore(db).save("toapis", "fixture-rotated-key", now, false, 1)).toBe(true);
	now += 10_000;
	status = () => finished();
	await api.jobs.refresh(api.id);
	await settle(api);
	expect(reads).toEqual([]);
	expect(readKeys).toEqual([]);
	expect(transfers).toBe(0);
	expect(posts).toHaveLength(1);
});

// 4. Throttling.
test.each(lifecycle)(
	"%s records a provider cooldown when submission is throttled",
	async (_, request) => {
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
	},
);

// 5. Expiry.
test.each(lifecycle)("%s skips downloads for expired results", async (_, request) => {
	const api = await queueOnce(request);
	status = () => finished({ expired: true });
	await refresh(api, api.id);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(reads).toEqual([taskId]);
});

// 6. Failed download.
test.each(lifecycle)(
	"%s retries a failed download on the same task and saves once reachable",
	async (_, request) => {
		media = () => new Response(null, { status: 404 });
		const api = await queueOnce(request);
		status = () => finished();
		await refresh(api, api.id);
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
	},
);

const editedRows = (change: Record<string, unknown>) => ({
	...derivedVideoRows,
	row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
		const row = derivedVideoRows.row(queueKey);
		return row ? ({ ...row, ...change } as typeof row) : row;
	},
});

// 7. Replay across restart.
test.each(lifecycle)(
	"%s replays only the prior claim after restart and evidence withdrawal",
	async (_, request) => {
		const claimed = await queueOnce(request);
		const { id, click, jobs } = claimed;
		const unused = await review(claimed, request);
		expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		// Text loses both the credential and row. Image inputs lose only their count evidence.
		if (request === grokRequest) await providerStore(db).remove("toapis");
		const reopened = await restart(
			request !== grokRequest
				? editedRows({ countNote: null })
				: { row: () => undefined, schemas: () => undefined },
		);
		const { queue } = reopened;
		if (request !== grokRequest)
			expect((await review(reopened, request)).reviewed.blockers.length).toBeGreaterThan(0);
		expect(await queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toEqual([expect.not.objectContaining({ client_business_id: expect.anything() })]);
		expect(reads).toEqual([]);
		expect(transfers).toBe(0);
	},
);

test("the composer starts on 1080p 16:9 and 8 s", () => {
	const row = videoQueueRowFor(key(grok));
	if (!row) throw new Error(`Missing ${grok}.`);
	expect(createDerivedVideoDraft(row).options).toEqual(start);
});

test.each([
	["1080p at 21:9", { aspect_ratio: "21:9" }],
	["16 seconds", { duration: 16 }],
	["0 seconds", { duration: 0 }],
	["an undocumented ratio", { aspect_ratio: "5:4" }],
	["an undocumented tier", { resolution: "4k" }],
	["another generation mode", { video_generation_mode: "first_frame_image_to_video" }],
	["a first frame", { image: "https://example.com/first.jpg" }],
	["reference images", { reference_images: ["https://example.com/a.jpg"] }],
	["a forged D4 value", { disable_nsfw: true }],
	["a seed", { seed: 7 }],
])("refuses %s with zero POSTs", async (_, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(textRequest(grok, { ...start, ...edit }), "review");
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test.each([
	["1080p at 16:9", { options: start }],
	["720p at 21:9", { options: { ...referenceOptions, aspect_ratio: "21:9" } }],
	["no images", { references: [] }],
	["eight images", { references: [...links, first] }],
])("ordered references refuse %s at Review and Queue without dispatch", async (_, edit) => {
	runtime = await open();
	const { click } = await review(runtime, references);
	const draft = { ...references.draft, ...edit };
	const input = parseDerivedVideoRequest({ ...references, draft }, "review");
	if (input) expect(await runtime.queue.review("owner", input)).not.toHaveProperty("token");
	expect(
		await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, ...edit } }),
	).toEqual({ error: "invalid" });
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(requests).toEqual([]);
});

test("21:9 queues below 1080p", async () => {
	const options = { ...start, aspect_ratio: "21:9", resolution: "720p", duration: 1 };
	await queueOnce(textRequest(grok, options));
	expect(rawPosts).toEqual([JSON.stringify(sentBody(options))]);
});

test("a two-clip result is held: nothing downloads or saves, and its billing is kept", async () => {
	const api = await queueOnce();
	status = () =>
		finished({
			data: [
				{ url: resultUrl, format: "mp4" },
				{ url: `${resultUrl}&second`, format: "mp4" },
			],
		});
	await expectHeld(api, api.id);
});

test.each([
	["mov", "mov"],
	["a blank format", ""],
])("a %s result is held before download, with its billing kept", async (_, format) => {
	const api = await queueOnce();
	status = () => finished({ data: [{ url: resultUrl, format }] });
	await refresh(api, api.id);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing,
	});
	expect(transfers).toBe(0);
});

test("a stale container or count note leaves the row Review-only", async () => {
	const row = derivedVideoRows.row(key(grok));
	if (!row?.containerNote || !row.countNote) throw new Error("Missing Grok's notes.");
	for (const change of [
		{ containerNote: { ...row.containerNote, record: "0".repeat(64) } },
		{ containerNote: null },
		{ countNote: { ...row.countNote, statusGuide: "f".repeat(64) } },
	]) {
		runtime = await open(editedRows(change));
		const { reviewed, click } = await review(runtime, grokRequest);
		expect(reviewed.blockers).toContain(
			"containerNote" in change ? containerNoteBlocker : countNoteBlocker,
		);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await runtime.close();
		runtime = undefined;
	}
	expect(requests).toEqual([]);
});

async function expectHeld(api: Awaited<ReturnType<typeof open>>, id: string) {
	await refresh(api, id);
	expect((await api.jobs.list())[0]).toMatchObject({
		state: "completed",
		library: "unsupported",
		billing,
	});
	expect(await storedLinks(id)).toEqual([]);
	expect(await createGallery(db).list()).toHaveLength(0);
	expect(resolvedHosts).toEqual([]);
	expect(transfers).toBe(0);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
}

async function expectEncryptedLinks(id: string, urls: { primary: string; alternate?: string }) {
	const rows = await storedLinks(id);
	expect(JSON.stringify(rows)).not.toMatch(inputSecrets);
	expect(rows).toHaveLength(Object.keys(urls).length);
	expect(JSON.stringify([rows, await imageJobStore(db).get(id)])).not.toMatch(
		/cdn\.example|grok-result-fixture|private-backup/,
	);
	const store = resultLinkStore(db, () => now);
	for (const role of ["primary", "alternate"] as const) {
		const url = urls[role];
		if (!url) continue;
		const slot = { position: 1, role };
		expect(rows).toContainEqual(
			expect.objectContaining({ ...slot, ciphertext: expect.any(String) }),
		);
		const disclosed = await db.use((tx) => tx.transaction((t) => store.disclose(t, id, slot)));
		expect(disclosed?.url).toBe(url);
	}
}

const upgraded = first.replace("http:", "https:").split("#")[0];
// Use seven distinct links so a match in another slot cannot hide a missed comparison.
const distinct = referenceRequest(links);
for (const [request, label, echo] of [
	[pair, "HTTP starting frame over HTTPS", upgraded],
	[pair, "HTTPS ending frame", last.split("#")[0]],
	...links.map(
		(link, i) =>
			[
				distinct,
				`reference image ${i + 1}`,
				link.replace("http:", "https:").split("#")[0],
			] as const,
	),
] as const) {
	test.each(["primary", "fallback"])(
		`exclude the ${label} echoed as %s after restart`,
		async (role) => {
			const { id } = await queueOnce(request);
			const api = await restart();
			const primary = role === "primary";
			const item = primary
				? { url: echo, fallback_url: resultUrl }
				: { url: resultUrl, fallback_url: echo };
			status = () => finished({ data: [item] });
			// A failed, distinct primary would normally trigger a second request.
			media = () => new Response(null, { status: 404 });
			if (primary) await expectHeld(api, id);
			else {
				await refresh(api, id);
				expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", billing });
				expect(resolvedHosts).toEqual([cdnHost]);
				expect(transfers).toBe(1);
				expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
				await expectEncryptedLinks(id, { primary: resultUrl });
			}
			expect(
				JSON.stringify([
					await api.jobs.list(),
					await imageJobStore(db).get(id),
					await storedLinks(id),
				]),
			).not.toMatch(inputSecrets);
		},
	);
}

test("after restart a redirect to the upgraded seventh reference stops before resolving its host", async () => {
	const { id } = await queueOnce(referenceRequest(links.toReversed()));
	const api = await restart();
	status = () => finished();
	media = () => Response.redirect(upgraded, 302);
	await refresh(api, id);
	expect(resolvedHosts).toEqual([cdnHost]);
	expect(transfers).toBe(1);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", billing });
	expect(await createGallery(db).list()).toEqual([]);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	await expectEncryptedLinks(id, { primary: resultUrl });
});

test.each([
	["starting-only", single],
	["ordered references", references],
] as const)(
	"%s MOV keeps an encrypted result with pending billing and discards provider echoes",
	async (_, request) => {
		const api = await queueOnce(request);
		// Same path as the input, but the result has its own signed query.
		const output = upgraded.replace("private-start", "grok-result-fixture");
		status = () =>
			read(completedIndex, {
				expires_at: Math.floor(now / 1000) + 1000,
				billing: { status: "pending" },
				message: `private-echo ${first}`,
				...(request === single ? { image: first } : { reference_images: repeated }),
				result: { type: "video", data: [{ url: output, format: "mov" }] },
			});
		await refresh(api, api.id);
		const reopened = await restart();
		const jobs = await reopened.jobs.list();
		expect(jobs).toMatchObject([
			{ state: "completed", library: "unsupported", billing: { status: "pending" } },
		]);
		expect(JSON.stringify([jobs, await imageJobStore(db).get(api.id)])).not.toMatch(inputSecrets);
		expect(transfers).toBe(0);
		await expectEncryptedLinks(api.id, { primary: output });
	},
);

const edge = retimeClip(h264Aac(), 16, 2);
const editList = "moov/trak#0/edts/elst";
for (const [label, request] of imageRequests) {
	test.each([
		["no clips", []],
		[
			"multiple items including a conflicting task",
			[{ url: resultUrl, task_id: "tsk_vid_other" }, { url: `${resultUrl}&second` }],
		],
	] as const)(`${label} keep billing but no delivery for %s`, async (_, data) => {
		const api = await queueOnce(request);
		status = () => finished({ data: [...data] });
		await expectHeld(api, api.id);
	});

	const corruptions = ["a missing tag", "reordered tags"];
	if (request === references) corruptions.push("a mismatched count", "no count");
	test.each(corruptions)(
		`${label} with %s withhold a distinct result after restart`,
		async (change) => {
			const { id } = await queueOnce(request);
			const contract = JSON.parse((await jobRow(db, id))?.contract ?? "{}");
			const tags: string[] = contract.imageInput?.tags;
			expect(tags).toHaveLength(request === pair ? 2 : 7);
			expect(tags[0]).not.toBe(tags[1]);
			if (change === "a missing tag") tags.splice(request === pair ? 1 : 2, 1);
			else if (change === "a mismatched count") contract.references--;
			else if (change === "no count") delete contract.references;
			else {
				// For references, leave both ends intact to exercise the middle of the signed list.
				const i = request === pair ? 0 : 3;
				[tags[i], tags[i + 1]] = [tags[i + 1], tags[i]];
			}
			await db.use((tx) =>
				tx.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${id}`),
			);
			const api = await restart();
			status = () => finished();
			await expectHeld(api, id);
		},
	);

	test.each([
		["16 seconds", edge, "saved"],
		[
			"one tick over 16 seconds",
			setField(edge, editList, 8, payload(edge, editList).readUInt32BE(8) + 1),
			"unsupported",
		],
	] as const)(
		`${label} check %s and keep both encrypted links after restart`,
		async (_, bytes, library) => {
			const api = await queueOnce(request);
			const backup = `https://${cdnHost}/backup.mp4?sig=private-backup`;
			status = () => finished({ data: [{ url: resultUrl, fallback_url: backup, format: "mp4" }] });
			media = () => new Response(bytes, { headers: { "content-type": "video/mp4" } });
			await refresh(api, api.id);
			const reopened = await restart();
			expect((await reopened.jobs.list())[0]).toMatchObject({
				state: "completed",
				library,
				billing,
			});
			expect(await createGallery(db).list()).toHaveLength(library === "saved" ? 1 : 0);
			expect(transfers).toBe(1);
			expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
			await expectEncryptedLinks(api.id, { primary: resultUrl, alternate: backup });
		},
	);
}
