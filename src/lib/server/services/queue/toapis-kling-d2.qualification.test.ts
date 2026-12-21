// Rule 6 (batch 2): legacy Kling's seven D2 fixtures on its representative `kling-v3`, on the `mode`
// wire with business-ID recovery, the acknowledgement its paid check settled (`object: "video"`, a
// matching `task_id` and an empty `status`) and open-absent D4, then descriptor fixtures for
// `kling-v2-6` and `kling-3.0-turbo` (rule 6) and `kling-v3-omni` (rule 5). Each ID's
// acknowledgement and status reads are its own redacted paid-check responses, with the business ID
// Queue assigned; only the result link is replaced by a fixture CDN link. Offline fixtures only.
// The Flash starting frame uses the same D2 cases with a synthetic generation.task acknowledgement.
// On both 4.0 models, the text check’s video label exercises manual recovery for media.
// Omni uses the guide's paired example for D2. Rule 5 permits both labels on frames and references.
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
import { writePromptStorageIn } from "../../db/prompt-storage";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import { countNoteBlocker } from "../../providers/toapis/count-notes";
import turboCheck from "../../providers/toapis/kling-3.0-turbo.check.json";
import kling4Check from "../../providers/toapis/kling-4.0.check.json";
import flashCheck from "../../providers/toapis/kling-4.0-flash.check.json";
import v26Check from "../../providers/toapis/kling-v2-6.check.json";
import v3Check from "../../providers/toapis/kling-v3.check.json";
import omniCheck from "../../providers/toapis/kling-v3-omni.check.json";
import inventory from "../../providers/toapis/video-rows-inventory.json";
import { failed } from "../diagnostics/recorder.fixture";
import { redactEvent } from "../diagnostics/redaction";
import { buildReport, relatedEvents } from "../diagnostics/report";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadRunAgain } from "../prompts/run-again";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import { contractReferences } from "./contract";
import { distinctFrameOutput, frameInputProof } from "./contracts/frame-input";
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
import { reviewSigner } from "./review-signature";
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
const kling4 = "kling-4.0";
const recordings = { ...checks, [flash]: flashCheck, [kling4]: kling4Check };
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

const referenceMode = "image-reference-to-video";
const links = [
	...Array.from({ length: 9 }, (_, i) => `https://img.example.org/image?v=${i}`),
	httpFirst.replace(".org/", ".org./"),
];
function referenceRequest(
	target: typeof flash | typeof kling4 | typeof omni,
	options: Record<string, unknown>,
	references = links,
	text?: string,
) {
	const base = textRequest(target, options);
	return {
		...base,
		operationKey: { ...base.operationKey, operation: referenceMode },
		draft: {
			...base.draft,
			operation: referenceMode,
			references,
			prompt: text ?? base.draft.prompt,
		},
	};
}
const flashReferences = referenceRequest(flash, {
	duration: 20,
	aspect_ratio: "21:9",
	watermark: true,
});
const kling4References = referenceRequest(kling4, {
	duration: 30,
	resolution: "1080p",
	aspect_ratio: "9:16",
	watermark: true,
});
const referenceCases = [
	["Flash references", flashReferences],
	["Kling 4.0 references", kling4References],
] as const;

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

const omniReferences = referenceRequest(
	omni,
	modeStart,
	[...links.slice(0, 5), links[0], httpFirst],
	"Combine {{image_1}} {{image_2}} {{image_3}} {{image_4}} {{image_5}} {{image_6}} {{image_7}}",
);
const omniReferenceCase = ["Omni references", omniReferences] as const;
const mediaCases = [...frameCases, ...referenceCases, omniReferenceCase] as const;
const sharedMediaCases = [...frameCases, referenceCases[0], omniReferenceCase] as const;

const decimal = { "metadata.cfg_scale": 0.6789 };
function withNegative<T extends Request>(request: T) {
	return {
		...request,
		draft: {
			...request.draft,
			options: { ...request.draft.options, [negativeWire]: `  ${negative}  ` },
		},
	};
}

const legacyRequests = [
	textRequest(v3, starts[v3]),
	frameRequest(v3, start),
	frameRequest(v3, pair),
	textRequest(v26, starts[v26]),
	frameRequest(v26, start),
];
const negativeRequests = [...legacyRequests, textRequest(omni, starts[omni])].map(withNegative);

const fractional = (request: Request) => ({
	...request,
	draft: { ...request.draft, options: { ...request.draft.options, ...decimal } },
});
function representative(name: string, run: (request: Request) => Promise<void>) {
	for (const request of negativeRequests.filter(({ operationKey }) => operationKey.model === v3))
		test(`${request.operationKey.operation} · ${name}`, () => run(fractional(request)));
	for (const [label, request] of frameCases) test(`${label} · ${name}`, () => run(request));
}

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let sentinel: SentinelPrompts | undefined;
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
	submit = () =>
		model === flash || model === kling4
			? acknowledged({ object: "generation.task" })
			: acknowledged();
	status = () => recordedRead(0);
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await seedVideoAccess(db, credential, now, Object.keys(recordings));
});
afterEach(async () => {
	await sentinel?.close();
	sentinel = undefined;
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
		{ rows, now: () => now, feeds, prompts: sentinel?.claims },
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
	await sentinel?.close();
	sentinel = undefined;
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
			prompt: target === turbo ? prompt : "[Prompt hidden]",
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
		const watermark = "Watermark is off. ToAPIs does not document the watermark style.";
		if (target === turbo) expect(reviewed.wording.scalarOptions).toEqual([watermark]);
		else
			expect(reviewed.wording.scalarOptions).toEqual(
				expect.arrayContaining([
					"Negative prompt omitted. ToAPIs does not state a default.",
					watermark,
					`Prompt: ${prompt}`,
					...(target === omni ? [] : ["Prompt adherence omitted (default 0.5)."]),
				]),
			);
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
		await db.use((tx) => writePromptStorageIn(tx, false));
		sentinel = sentinelPrompts(db);
		const { id, click } = await queueOnce(request);
		await sentinel.expectNone([prompt, "violet streaks"]);
		const reopened = await restart();
		const { jobs, queue } = reopened;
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
		status = () => finished();
		now += 10_000;
		await jobs.refresh(id);
		await settle(reopened);
		expect((await jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
		expect(transfers).toEqual([resultPath]);
		expect(reads).toEqual([business, business, taskId]);
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
	},
);

const numericNegative = "9007199254740992";
const lossyId = "9007199254740993";

test.each([
	// Rule 6 settled `video` for kling-v3; `generation.task` is outside its submit rule.
	["object generation.task", { object: "generation.task" }],
	[
		"a repeated progress member and wrong label",
		() =>
			new Response(
				`{"progress":0,"progress":1,"object":"generation.task","id":"${taskId}","model":"${v3}"}`,
			),
	],
	["a different task_id", { task_id: "tsk_vid_other" }],
	[
		"an expanded negative number with a positive prompt",
		() => new Response('{"id":-1.23e2}'),
		"123",
	],
	[
		"a conflicting duplicate model",
		() => new Response(`{"object":"video","id":"${taskId}","model":"other","model":"${v3}"}`),
	],
	[
		"a numeric id that only matches after rounding and a nested echo",
		() =>
			new Response(
				`{"object":"video","id":${lossyId},"model":"${v3}","data":[{"id":${numericNegative}}]}`,
			),
	],
	[
		"a fraction that rounds to the negative prompt",
		() => new Response(`{"object":"video","id":8.4759210000000000001e7,"model":"${v3}"}`),
		"84759210",
	],
	[
		"an unrelated numeric id with an enormous exponent",
		() => new Response('{"id":7e9999999999999999999999999999999999}'),
	],
	[
		"an expanded integer starting with the normalized negative prompt",
		() => new Response('{"id":8475921e2}'),
		"84759\u0000210",
	],
	[
		"conflicting error codes on HTTP 400",
		() => new Response('{"error":{"code":"internal","code":"invalid_request"}}', { status: 400 }),
	],
	["an unrelated encoded identifier", { id: "tsk_vid_%256fther" }],
	["an incomplete numeric reply", () => new Response(`{"id":${numericNegative}`)],
	["kling-v3-omni's model", { model: omni }],
	["an error member", { error: { code: "internal" } }],
	// Rule 6's recorded criteria: A7 (amended) allows only the four states or "", and A8 no error
	// member at all.
	["an unexpected status", { status: "unexpected" }],
	["a null status", { status: null }],
	["a null error member", { error: null }],
] as const)(
	"an acknowledgement with %s is uncertain and recovers only by lookup",
	async (_, edit, ...[negative]) => {
		submit = typeof edit === "function" ? edit : () => acknowledged(edit);
		const { jobs, id } = await queueOnce(
			textRequest(v3, {
				...starts[v3],
				[negativeWire]: typeof negative === "string" ? negative : numericNegative,
			}),
		);
		expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		expect(reads).toEqual([]);
		now += 10_000;
		await jobs.lookup(id);
		expect(reads).toEqual([`siluet-${id}`]);
		expect((await jobs.list())[0]).toMatchObject({ state: "running", taskId });
		expect(posts).toHaveLength(1);
	},
);

const mainMarker = "CoBalt";
const negativeMarker = "VioLet";
const echoedMain = "tsk_vid_cobalt";
const echoedNegative = "video_violet";
const echoedIds = (id: string) => ({ id, task_id: id });
const v3Text = textRequest(v3, starts[v3]);
const fractionExcerpt = "123456789012345678901234.567";
const frameSecret = "PrivateFrame99";
const sensitivePair = frameRequest(v3, pair);
sensitivePair.draft.frames[1] = last.replace("sig=z", `sig=${frameSecret}`);
const echoedLink = `video_${frameSecret}`;
const sensitiveReferences = referenceRequest(
	omni,
	modeStart,
	[...omniReferences.draft.references.slice(0, 6), last.replace("sig=z", `sig=${frameSecret}`)],
	omniReferences.draft.prompt,
);
const mainIds = echoedIds(echoedMain);
const negativeIds = echoedIds(echoedNegative);

test.each([
	[
		"a numeric excerpt of a longer decimal prompt",
		v3Text,
		"0.123456789012345678901234",
		() => new Response('{"id":0.123456789012345678901234}'),
		"0.123456789012345678901234567890",
	],
	[
		"a numeric excerpt split by a decimal point before a large exponent",
		v3Text,
		"tsk_vid_123456789012345678901234",
		() => new Response('{"id":1.234567890123456789012345e2500}'),
		"Avoid 123456789012345678901234 in frame",
	],
	[
		"a fraction from longer prose",
		v3Text,
		fractionExcerpt,
		() => new Response(`{"id":${fractionExcerpt}}`),
		`avoid ${fractionExcerpt} units`,
	],
	[
		"an ending frame token",
		sensitivePair,
		frameSecret,
		() => acknowledged(echoedIds(frameSecret)),
		negativeMarker,
	],
	["a valid main-prompt echo", v3Text, echoedMain, () => acknowledged(mainIds)],
	["a space-padded id", v3Text, echoedNegative, () => acknowledged({ id: "video_violet " })],
	[
		"a percent-encoded task_id",
		v3Text,
		echoedNegative,
		() => acknowledged({ task_id: "video_v%69olet" }),
	],
	["a twice-encoded id", v3Text, echoedMain, () => acknowledged({ id: "tsk_vid_%5Cu0063obalt" })],
	[
		"an id beyond the decoding limit",
		v3Text,
		echoedMain,
		() => acknowledged({ id: "tsk_vid_%252563obalt" }),
	],
	[
		"a fraction containing the literal negative prompt",
		v3Text,
		"video_84759210",
		() => new Response('{"id":84759210.00000000001}'),
		"84759210",
	],
	[
		"an exponent containing the literal negative prompt",
		v3Text,
		"video_84759210",
		() => new Response('{"id":84759210e1}'),
		"84759210",
	],
	["a signed numeric zero", v3Text, "tsk_vid_-0", () => new Response('{"id":-0.0}'), "-0"],
	["a numeric id", v3Text, numericNegative, () => new Response(`{"id":${numericNegative}}`)],
	["a safe integer with an exponent", v3Text, "84759210", () => new Response('{"id":8475921e1}')],
	[
		"an exact decimal with a negative exponent",
		v3Text,
		"-0.008475921",
		() => new Response('{"task_id":-847592100E-11}'),
	],
	[
		"a negative exponent token",
		v3Text,
		"-78912345e-500",
		() => new Response('{"id":-78912345e-500}'),
	],
	[
		"a conflicting escaped numeric task_id on HTTP 502",
		v3Text,
		lossyId,
		() => new Response(`{"id":"${taskId}","task\\u005Fid" : ${lossyId}}`, { status: 502 }),
	],
	[
		"an exact integer above the safe range with an exponent",
		v3Text,
		lossyId,
		() => new Response('{"id":9.007199254740993e15}'),
	],
	[
		"a valid negative-prompt echo",
		frameRequest(v3, start),
		echoedNegative,
		() => acknowledged(negativeIds),
	],
	[
		"a legacy wrong label",
		frameRequest(v26, start),
		echoedNegative,
		() => acknowledged({ ...negativeIds, object: "generation.task" }),
	],
	[
		"a conflicting task_id",
		frameRequest(v3, pair),
		echoedNegative,
		() => acknowledged({ task_id: echoedNegative }),
	],
	[
		"a conflicting id",
		textRequest(v26, starts[v26]),
		echoedMain,
		() => acknowledged({ id: echoedMain }),
	],
	[
		"an error member",
		textRequest(omni, starts[omni]),
		echoedNegative,
		() => acknowledged({ ...negativeIds, error: { code: "internal" } }),
	],
	["Omni reference negative text", omniReferences, echoedNegative, () => acknowledged(negativeIds)],
	[
		"Omni reference seven query",
		sensitiveReferences,
		echoedLink,
		() => acknowledged(echoedIds(echoedLink)),
		negativeMarker,
	],
	["an HTTP error", v3Text, echoedNegative, () => acknowledged(negativeIds, 400)],
	[
		"an overwritten id",
		v3Text,
		echoedMain,
		() => new Response(`{"id":"${echoedMain}","id":"${taskId}","object":"video","model":"${v3}"}`),
	],
	[
		"an overwritten task_id on HTTP 502",
		v3Text,
		echoedNegative,
		() =>
			new Response(`{"task\\u005fid":"${echoedNegative}","task_id":"${taskId}","id":"${taskId}"}`, {
				status: 502,
			}),
	],
] as const)(
	"Kling withholds an echoed identifier in %s even after restart",
	async (_, request, candidate, reply, ...[text]) => {
		await db.use((tx) => writePromptStorageIn(tx, false));
		sentinel = sentinelPrompts(db);
		submit = reply;
		const negativeText =
			typeof text === "string"
				? text
				: candidate === echoedMain || candidate === echoedNegative
					? negativeMarker
					: candidate;
		const prompt = request.draft.operation === referenceMode ? request.draft.prompt : mainMarker;
		const { id, click, jobs } = await queueOnce({
			...request,
			draft: {
				...request.draft,
				prompt,
				options:
					request === v3Text && candidate === echoedMain
						? request.draft.options
						: { ...request.draft.options, [negativeWire]: negativeText },
			},
		});
		const [before] = await jobs.list();
		expect(posts[0].prompt).toBe(prompt);
		if (candidate !== echoedMain)
			expect(posts[0].metadata).toMatchObject({ negative_prompt: negativeText });
		await sentinel.expectNone([mainMarker, negativeMarker, candidate]);
		sentinel.expectQuiet([mainMarker, negativeMarker, candidate]);
		const reopened = await restart();
		status = () => recordedRead(0, echoedIds(candidate));
		now += 15_000;
		await reopened.jobs.lookup(id);
		expect(await reopened.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(requests).toEqual([`POST ${endpoint}`]);
		const stored = await imageJobStore(db).get(id);
		expect(stored).toMatchObject({
			state: "unknown",
			task_id: null,
			pause_reason: "private-task-id",
			read_token: null,
		});
		const [after] = await reopened.jobs.list();
		for (const job of [before, after]) {
			expect(job).toMatchObject({ state: "unknown", taskId: null, canLookup: false });
			expect(job.message).toMatch(/withheld/i);
			expect(job.message).toMatch(/may still be charged/i);
			expect(job.message).toMatch(/provider history/i);
		}
		const durable = JSON.stringify([before, after, stored]);
		expect(durable).not.toMatch(/cobalt|violet/i);
		expect(durable).not.toContain(candidate);
	},
);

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
test.each(["video", "generation.task"])(
	"kling-v3-omni text accepts a %s acknowledgement with a negative prompt",
	async (object) => {
		submit = () => acknowledged({ object });
		const request = withNegative(textRequest(omni, starts[omni]));
		request.draft.prompt = "Literal <<<image_9>>> and {{image_3}}";
		const { jobs } = await queueOnce(request);
		expect(posts[0]).toMatchObject({
			prompt: request.draft.prompt,
			metadata: { negative_prompt: negative },
		});
		expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		expect(posts).toHaveLength(1);
	},
);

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
	[v3, "caller-supplied metadata", { metadata: { negative_prompt: "blur" } }],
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
		prompt: "[Prompt hidden]",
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
	const request = withNegative(frameRequest(v3, operation));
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
	test(`${operation} keeps both links private and saves through the fallback after a failed primary transfer`, async () => {
		const primaryPath = "/cobalt-tide.mp4?sig=violet-streaks";
		const alternatePath = "/violet-streaks.mp4?sig=cobalt-tide";
		const url = `https://${cdnHost}${primaryPath}`;
		const fallback_url = `https://${cdnHost}${alternatePath}`;
		const marked = structuredClone(request);
		marked.draft.prompt = "cobalt-tide";
		marked.draft.options[negativeWire] = "violet-streaks";
		await db.use((tx) => writePromptStorageIn(tx, false));
		sentinel = sentinelPrompts(db);
		const api = await queueOnce(marked);
		now += 15000;
		const completed = finished({ data: [{ url, format: "mp4", fallback_url }] });
		status = () => completed.clone();
		media = () => (transfers.length === 1 ? new Response(null, { status: 404 }) : clip());
		await api.jobs.refresh(api.id);
		await settle(api);
		const jobs = await api.jobs.list();
		expect(jobs[0]).toMatchObject({ library: "saved" });
		expect(transfers).toEqual([primaryPath, alternatePath]);
		expect(await linksFor(api.id)).toHaveLength(2);
		// Status diagnostics are reserved. Exercise the registered excerpt with the same response.
		const { event } = redactEvent(
			failed({
				provider: "toapis",
				model: v3,
				operation,
				ids: { job: api.id, providerTask: taskId },
				http: { method: "GET", endpoint: `${endpoint}/{task_id}`, status: 200, ms: 12 },
				sensitive: { textHeld: false, verifiedIds: new Set([taskId]) },
				response: {
					body: await completed.text(),
					headers: { "x-request-id": "violet-streaks", "x-trace-id": "cobalt-tide" },
				},
			}),
			{ now, runtime: "runtime" },
		);
		if (!event) throw Error("Missing diagnostic event");
		const stored = { id: 1, ...event };
		const report = buildReport(stored, stored, relatedEvents(stored, stored, stored, [], 0), {
			now: () => now,
		});
		expect(report.text).toContain(taskId);
		expect(
			JSON.stringify([
				jobs,
				await imageJobStore(db).get(api.id),
				await linksFor(api.id),
				requests,
				event,
				report,
			]),
		).not.toMatch(/violet-streaks|cobalt-tide|sig=|cdn\.example/);
		await sentinel.expectNone(["violet-streaks", "cobalt-tide"]);
		sentinel.expectQuiet(["violet-streaks", "cobalt-tide"]);
		await restart();
		expect((await disclose(api.id))?.url).toBe(url);
		expect((await disclose(api.id, "alternate"))?.url).toBe(fallback_url);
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

for (const request of legacyRequests) {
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

test("Run again restores both Kling texts and adherence from a rejected pair without frame links", async () => {
	sentinel = sentinelPrompts(db);
	const request = withNegative(frameRequest(v3, pair));
	request.draft.options["metadata.cfg_scale"] = 0;
	submit = () =>
		Response.json(
			{ error: { code: "invalid_private_assets", message: `${prompt} ${negative}` } },
			{ status: 400 },
		);
	const { jobs, id } = await queueOnce(request);
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	await sentinel.expectOnlyInPrompts([prompt, "violet streaks"]);
	const saved = await loadRunAgain(
		{ jobs, prompts: sentinel.store },
		"video",
		new URLSearchParams({ from: id }),
	);
	if (!saved || !("draft" in saved)) throw Error("Missing stored Kling prompt.");
	expect(saved.prompt).toBe(prompt);
	expect(saved.draft.text).toEqual({ [negativeWire]: negative });
	expect(saved.draft.options).not.toHaveProperty(negativeWire);
	expect(JSON.stringify(saved.draft)).not.toMatch(/first\.example|second\.example/);
	expect(videoPrefill(saved.draft, saved.prompt)).toMatchObject({
		derived: request.operationKey,
		draft: { prompt },
		options: { ...request.draft.options, [negativeWire]: negative },
	});
	await sentinel.turnOffAndExpectNone([prompt, "violet streaks"]);
	sentinel.expectQuiet([prompt, "violet streaks"]);
	expect(requests).toEqual([`POST ${endpoint}`]);
});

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

for (const [label, original] of [
	["Omni", omniPair],
	["Kling v3", withNegative(frameRequest(v3, pair))],
] as const)
	test.each(["submit", "acceptance", "status"])(
		`${label} withholds both prompt echoes at %s`,
		async (phase) => {
			using errors = spyOn(console, "error");
			using warnings = spyOn(console, "warn");
			using logs = spyOn(console, "log");
			await db.use((tx) => writePromptStorageIn(tx, false));
			const request = structuredClone(original);
			request.draft.prompt += "cobalt-tide";
			const message = "private-echo cobalt-tide and violet streaks";
			if (phase === "submit")
				submit = () =>
					Response.json({ error: { code: "invalid_private_assets", message } }, { status: 400 });
			if (phase === "acceptance") submit = () => acknowledged({ message });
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
			expect(job.state).toBe(
				phase === "submit" ? "rejected" : phase === "status" ? "failed" : "waiting",
			);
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
			const scan = sentinelPrompts(db);
			try {
				await scan.expectNone(["private-echo", "cobalt-tide", "violet streaks"]);
			} finally {
				await scan.close();
			}
			expect(transfers).toEqual([]);
		},
	);

test.each(referenceCases)("%s enforce media limits", async (_, request) => {
	const standard = request.operationKey.model === kling4;
	runtime = await open();
	const { draft } = request;
	const { click } = await review(runtime, request);
	const edge = "https://images.example.org/".padEnd(2048, "a");
	for (const aspect_ratio of ["16:9", "9:16", "1:1", "21:9"]) {
		const options = {
			duration: 3,
			...(standard && { resolution: "720p" }),
			aspect_ratio,
			watermark: false,
		};
		const valid = {
			...request,
			draft: { ...draft, options, prompt: "🎈".repeat(8000), references: [edge] },
		};
		const { reviewed } = await review(runtime, valid);
		expect(reviewed.blockers).toEqual([]);
		expect(reviewed.preview).toMatchObject({
			...options,
			image_urls: ["[Reference image 1 URL hidden]"],
		});
	}
	for (const change of [
		{ prompt: "" },
		{ prompt: "a".repeat(8001) },
		{ frames: [first] },
		{ referenceVideo: first },
		{ referenceAudio: last },
		{ image_urls: [first] },
		{ references: [] },
		{ references: [...links, last] },
		{ references: [{ file: "local" }] },
		...[
			`${edge}é`,
			"https://user:pass@example.org/",
			"data:image/png;base64,abc",
			"http://localhost/frame",
		].map((link) => ({ references: [link] })),
		...[first, httpFirst, upgraded, first.replace(".org/", ".org./")].map((link) => ({
			references: [first, link],
		})),
		...[
			{ duration: 2 },
			{ duration: standard ? 31 : 21 },
			{ duration: 3.5 },
			{ aspect_ratio: undefined },
			{ aspect_ratio: "auto" },
			{ aspect_ratio: "adaptive" },
			{ aspect_ratio: "4:3" },
			{ audio: true },
			{ resolution: standard ? "4k" : "720p" },
			{ dynamic_range: "hdr" },
			{ keep_original_sound: false },
			{ video_urls: [last] },
			{ metadata: { keep_original_sound: true } },
			{ image_with_roles: [] },
		].map((value) => ({ options: { ...draft.options, ...value } })),
	]) {
		const changed = { ...draft, ...change };
		const parsed = parseDerivedVideoRequest({ ...request, draft: changed }, "review");
		expect(parsed && (await runtime.queue.review("owner", parsed))).not.toHaveProperty("token");
		const claim = parseDerivedVideoRequest({ ...click, draft: changed }, "submit");
		if (claim) expect(await runtime.queue.submit("owner", claim)).toHaveProperty("error");
	}
	expect(requests).toEqual([]);
});

test.each(referenceCases)("%s restore only current options", async (_, request) => {
	sentinel = sentinelPrompts(db);
	submit = () =>
		Response.json(
			{ error: { code: "invalid_private_assets", message: links.join(" ") } },
			{ status: 400 },
		);
	const { jobs, id } = await queueOnce(request);
	expect((await jobs.list())[0]).toMatchObject({
		state: "rejected",
		message: expect.stringMatching(/reference image/i),
	});
	const saved = await loadRunAgain(
		{ jobs, prompts: sentinel.store },
		"video",
		new URLSearchParams({ from: id }),
	);
	if (!saved || !("draft" in saved)) throw Error("Missing reference prompt.");
	expect(JSON.stringify(saved.draft)).not.toMatch(/example.org/);
	const restored = videoPrefill(saved.draft, saved.prompt);
	expect(restored).toMatchObject({
		derived: request.operationKey,
		draft: { prompt },
		options: request.draft.options,
	});
	expect(restored.draft).not.toHaveProperty("references");
	const page = inventory.text.find((entry) => entry.model === request.operationKey.model);
	if (!page) throw Error(request.operationKey.model);
	const digest = page.sha256;
	try {
		page.sha256 = "0".repeat(64);
		const held = videoPrefill(saved.draft, saved.prompt);
		expect(held).not.toHaveProperty("derived");
		expect(held).toMatchObject({
			draft: { prompt },
			message: expect.stringContaining("on hold"),
		});
	} finally {
		page.sha256 = digest;
	}
});

test("Omni references authenticate repeated positions and stop at seven", async () => {
	const sign = await reviewSigner(db);
	const {
		operationKey,
		draft: { references },
	} = omniReferences;
	const id = crypto.randomUUID();
	const proof = frameInputProof(sign, id, operationKey, references);
	const distinct = distinctFrameOutput(sign, id, operationKey, proof, 7);
	expect(distinct?.(resultUrl)).toBe(true);
	for (const url of references) expect(distinct?.(url)).toBe(false);
	expect(distinctFrameOutput(sign, id, operationKey, proof, 6)).toBeUndefined();

	const excess = frameInputProof(sign, id, operationKey, [...references, last]);
	expect(distinctFrameOutput(sign, id, operationKey, excess, 8)).toBeUndefined();
	expect(contractReferences(JSON.stringify({ operationKey, references: 8 }))).toBeUndefined();
});

test.each(["video", "generation.task"])(
	"Omni references accept %s under rule 5 and replay locally after restart",
	async (object) => {
		submit = () => acknowledged({ object });
		const { id, click } = await queueOnce(omniReferences);
		const { queue } = await restart();
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		const job = await imageJobStore(db).get(id);
		expect(job).toMatchObject({ task_id: taskId, business_id: `siluet-${id}`, save_seconds: 15 });
		const sign = await reviewSigner(db);
		const tags = [...links.slice(0, 5), links[0], upgraded].map((link) =>
			sign("toapis-frame-input-v1", id, link),
		);
		expect(contractReferences(job?.contract ?? null)).toBe(7);
		expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
			operationKey: omniReferences.operationKey,
			submitObjects: expect.arrayContaining(["video", "generation.task"]),
			container: "checked",
			imageInput: { tags },
		});
		expect(requests).toEqual([`POST ${endpoint}`]);
	},
);

test.each([undefined, 0, 9, 11])(
	"Flash reference count %p preserves billing but cannot authorize delivery",
	async (count) => {
		const { id } = await queueOnce(flashReferences);
		const contract = JSON.parse((await imageJobStore(db).get(id))?.contract ?? "{}");
		contract.references = count;
		await db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${id}`),
		);
		const api = await restart();
		expect(await completeFrame(api, id)).toMatchObject({
			library: "unsupported",
			retryable: false,
		});
		expect(await linksFor(id)).toEqual([]);
		expect(resolvedHosts).toEqual([]);
	},
);

test.each(referenceCases)("%s bind every link at unknown price", async (_, request) => {
	const standard = request.operationKey.model === kling4;
	runtime = await open();
	const { reviewed, click } = await review(runtime, request);
	if (standard) {
		expect(reviewed.wording).toMatchObject({
			samePath: expect.stringContaining(
				"Kling 4.0 · Reference images · 9:16 · 30 seconds · 1080p SDR",
			),
			routing: expect.stringMatching(
				/Seedance 2.5 Ext reference path.*Kling 4.0 references were not individually tested.*2026-12-09/,
			),
			evidence: {
				date: "2026-12-09",
				url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0/generation",
			},
			framing: expect.stringContaining("@image_1"),
			acceptance: unknownVideoPriceAcceptance,
		});
		expect(JSON.stringify(reviewed.wording)).not.toContain("Flash");
		expect(
			await runtime.queue.submit("owner", {
				...click,
				draft: { ...click.draft, options: { ...click.draft.options, resolution: "720p" } },
			}),
		).toEqual({ error: "invalid" });
	}
	expect(reviewed).toMatchObject({
		quote: { status: "unknown" },
		requiresConsent: true,
		requiresAcknowledgement: false,
		blockers: [],
		preview: { prompt: "[Prompt hidden]" },
		wording: { d4: [d4Disclosure("toapis")] },
	});
	expect(JSON.stringify(reviewed)).not.toMatch(/sig=|#crop|paper boat|image\?v=/);
	expect(reviewed.references).toEqual(
		links.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`),
	);
	expect(reviewed.preview).toMatchObject({
		image_urls: links.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
	});
	for (const [wire, value] of [
		["watermark", false],
		["aspect_ratio", "1:1"],
		["duration", 19],
	] as const)
		expect(
			await runtime.queue.submit("owner", {
				...click,
				draft: { ...click.draft, options: { ...click.draft.options, [wire]: value } },
			}),
		).toEqual({ error: "invalid" });
	for (const references of [
		links.toReversed(),
		links.slice(1),
		links.with(9, links[9].replace("#crop", "#other")),
	])
		expect(
			await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, references } }),
		).toEqual({ error: "invalid" });
	expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw Error("Missing reference claim.");
	const expected = {
		...(standard
			? { duration: 30, resolution: "1080p", aspect_ratio: "9:16", watermark: true }
			: { duration: 20, aspect_ratio: "21:9", watermark: true, resolution: "720p" }),
		dynamic_range: "sdr",
		disable_nsfw: false,
		model: standard ? kling4 : flash,
		prompt,
		image_urls: links,
		client_business_id: `siluet-${claim.jobId}`,
	};
	expect(posts).toEqual([expected]);
	expect(Object.keys(posts[0])).toEqual(Object.keys(expected));
	const job = await imageJobStore(db).get(claim.jobId);
	expect(job).toMatchObject({ task_id: taskId, save_seconds: standard ? 30 : 20 });
	expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
		references: 10,
		submitObjects: ["generation.task"],
		imageInput: { tags: links.map(() => expect.any(String)) },
	});
	expect(JSON.stringify(job)).not.toMatch(privateData);
	if (!standard)
		expect(await completeFrame(runtime, claim.jobId)).toMatchObject({ library: "saved" });
	else {
		const sign = await reviewSigner(db);
		const { imageInput } = JSON.parse(job?.contract ?? "{}");
		const verify = (key = request.operationKey, proof = imageInput) =>
			distinctFrameOutput(sign, claim.jobId, key, proof, 10);
		const distinct = verify();
		expect(distinct?.(resultUrl)).toBe(true);
		for (const url of links) expect(distinct?.(url)).toBe(false);
		expect(distinct?.(upgraded)).toBe(false);
		expect(distinct?.(`${upgraded}2`)).toBe(true);
		expect(verify(flashReferences.operationKey)).toBeUndefined();
		expect(verify({ ...request.operationKey, operation: "text-to-video" })).toBeUndefined();
		expect(
			verify(request.operationKey, { ...imageInput, tags: imageInput.tags.toReversed() }),
		).toBeUndefined();
	}
});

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

const negativeCases = negativeRequests.map(
	(request) =>
		[`${request.operationKey.model} ${request.operationKey.operation}`, request] as const,
);
test.each(negativeCases)(
	"%s does not attach a task from an ambiguous lookup",
	async (_, request) => {
		submit = () => new Response(null, { status: 502 });
		const { id } = await queueOnce(request);
		const api = await restart();
		const completion = await finished().text();
		const debug = '"debug":{"note":"a","note":"b"}';
		const conflicts = [
			'"id":"other"',
			`${debug},"client_business_id":"other"`,
			'"model_id":"other"',
			`"model_id":"other","model_id":"${model}"`,
		];
		for (const conflict of conflicts) {
			status = () => new Response(`{${conflict},${completion.slice(1)}`);
			now += 10_000;
			await api.jobs.lookup(id);
			expect(await imageJobStore(db).get(id)).toMatchObject({
				state: "unknown",
				task_id: null,
				billing: null,
			});
		}
		expect(await linksFor(id)).toEqual([]);
		expect(transfers).toEqual([]);
		const running = await recordedRead(0).text();
		status = () => new Response(`{${debug},${running.slice(1)}`);
		now += 10_000;
		await api.jobs.lookup(id);
		expect((await api.jobs.list())[0].taskId).toBe(recordings[model].acknowledgement.body.id);
		expect(reads).toEqual(Array(conflicts.length + 1).fill(business));
		expect(posts).toHaveLength(1);
	},
);

test.each(negativeCases)("%s signs both texts and requires fresh consent", async (_, request) => {
	runtime = await open();
	const { queue } = runtime;
	const qualifies = request.operationKey.model === v3;
	const { click, reviewed } = await review(runtime, qualifies ? fractional(request) : request);
	const choices = reviewed.wording.scalarOptions?.join(" ");
	expect(choices).toContain("Negative prompt: Avoid violet streaks <<<image_9>>> [URL hidden]");
	expect(choices).toContain(`Prompt: ${prompt}`);
	expect(choices).toMatch(/offline with kling-v3.*acceptance is unverified/i);
	expect(choices).toMatch(
		/Check submission cannot recover a withheld ID.*links may contain submitted text/,
	);
	expect(choices).not.toContain("sig=");
	if (request.operationKey.model === omni) expect(choices).toMatch(/infers.*inside metadata/);
	expect(reviewed).toMatchObject({
		requiresConsent: true,
		quote: { status: "unknown" },
		blockers: [],
	});
	const { draft } = click;
	const options = { ...draft.options };
	delete options[negativeWire];
	for (const change of [
		{ prompt: "Other prompt" },
		{ options },
		{ options: { ...options, [negativeWire]: "Avoid clouds" } },
	])
		expect(await queue.submit("owner", { ...click, draft: { ...draft, ...change } })).toEqual({
			error: "invalid",
		});
	expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(await runtime.jobs.list()).toEqual([]);
	expect(requests).toEqual([]);
	expect(reviewed.preview).toMatchObject({
		prompt: "[Prompt hidden]",
		metadata: { negative_prompt: "[Negative prompt hidden]" },
		client_business_id: "[Siluet assigns a correlation ID at Queue]",
	});
	expect(JSON.stringify(reviewed.preview)).not.toMatch(/violet streaks|sig=|#crop|paper boat/);
	// The v3 representatives also exercise successful acceptance with fractional adherence.
	if (!qualifies) return;
	expect(choices).toContain("Prompt adherence 0.6789.");
	expect(reviewed.preview).toMatchObject({ metadata: { cfg_scale: 0.6789 } });
	expect(reviewed.quote).toMatchObject({ reason: "unsupported-model" });
	const claim = await queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing Kling claim");
	expect(posts).toHaveLength(1);
	expect(posts[0].metadata).toEqual({ cfg_scale: 0.6789, negative_prompt: negative });
	expect(Object.hasOwn(posts[0], "metadata.cfg_scale")).toBe(false);
	const job = await imageJobStore(db).get(claim.jobId);
	expect(job?.video_terms).not.toContain("0.6789");
	expect(JSON.stringify([await runtime.jobs.list(), job])).not.toMatch(privateData);
	status = () => finished();
	now += 15000;
	await runtime.jobs.refresh(claim.jobId);
	await settle(runtime);
	expect((await runtime.jobs.list())[0]).toMatchObject({ state: "completed", library: "saved" });
});

const accessCases = [...mediaCases, ["Omni starting frame", omniStart] as const, ...negativeCases];
test.each(accessCases)(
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
						tx.run(
							sql`UPDATE provider_inventory SET models=${JSON.stringify([target === kling4 ? flash : kling4])} WHERE scope='video'`,
						),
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

for (const [label, request] of mediaCases)
	test.each([
		{ id: undefined },
		{ task_id: "tsk_vid_other" },
		{ model: request.operationKey.model === kling4 ? flash : kling4 },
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

test.each(mediaCases)(
	"%s · manual lookup attaches once by exact business ID after restart",
	async (_, request) => {
		// Kling 4.0 media cannot accept the recorded video label. Omni cannot accept it on an HTTP error.
		submit = () => acknowledged({}, request.operationKey.model === omni ? 502 : 200);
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
			{ model: request.operationKey.model === kling4 ? flash : kling4 },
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
	expect(tags).toHaveLength(contract.references ?? contract.frames.length);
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
		{
			state: "completed",
			billing:
				model === omni
					? omniBilling
					: model === kling4
						? { status: "settled", credits: "94.2", usd: "0.471" }
						: flashBilling,
		},
	]);
	expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
	expect(JSON.stringify([jobs, await imageJobStore(db).get(id), await linksFor(id)])).not.toMatch(
		privateData,
	);
	return jobs[0];
}

for (const [label, request] of sharedMediaCases)
	test.each([
		["zero clips", [], null],
		[
			"multiple clips despite conflicting item identity",
			[{ url: resultUrl, task_id: "tsk_vid_other" }, { url: upgraded }],
			null,
		],
		["a missing tag", [{ url: resultUrl }], "missing"],
		["an invalid tag", [{ url: resultUrl }], "invalid"],
		...("references" in request.draft || request.draft.frames.length > 1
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
	["Flash reference ten", flashReferences, upgraded],
	["Kling 4.0 reference ten", kling4References, upgraded],
	["Omni starting frame over HTTPS", omniPair, upgraded],
	["Omni ending frame", omniPair, last],
	["Omni reference seven", omniReferences, upgraded],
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
