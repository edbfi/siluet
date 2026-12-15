// Rule 3 and G11b: the four MiniMax H3 text rows and eight public frame modes
// use the Seedance wire with business-ID lookup. Each ID's
// acknowledgement and completion are its own redacted paid-check responses, with the business ID
// Queue assigned; the result link is a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveBackoff } from "../../db/save-intent";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import h3Check from "../../providers/toapis/MiniMax-H3.check.json";
import highspeedCheck from "../../providers/toapis/MiniMax-H3-Highspeed.check.json";
import liteCheck from "../../providers/toapis/MiniMax-H3-Lite.check.json";
import maxCheck from "../../providers/toapis/MiniMax-H3-Max.check.json";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import {
	checkedContainerDisclosure,
	unstatedCountDisclosure,
} from "./derived-video/review/toapis/disclosures";
import { h3MaxExpansionDisclosure } from "./derived-video/review/toapis/model-pages";

const credential = "fixture-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/h3.mp4?sig=h3-result-fixture";
const resultUrl = `https://${cdnHost}${resultPath}`;
const backup = `https://${cdnHost}/backup.mp4`;
let downloads: string[];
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
const checks = {
	"MiniMax-H3": h3Check,
	"MiniMax-H3-Highspeed": highspeedCheck,
	"MiniMax-H3-Lite": liteCheck,
	"MiniMax-H3-Max": maxCheck,
} as const;
type Model = keyof typeof checks;
const models = Object.keys(checks) as Model[];
// Each composer's starting values (G16): its largest admitted tier at 16:9, 5 s, no watermark.
const starts: Record<Model, Record<string, unknown>> = {
	"MiniMax-H3": { duration: 5, resolution: "768p", aspect_ratio: "16:9", watermark: false },
	"MiniMax-H3-Highspeed": {
		duration: 5,
		resolution: "768P",
		aspect_ratio: "16:9",
		watermark: false,
	},
	"MiniMax-H3-Lite": { duration: 5, resolution: "768P", aspect_ratio: "16:9", watermark: false },
	"MiniMax-H3-Max": { duration: 5, resolution: "1080P", aspect_ratio: "16:9", watermark: false },
};
const taskId = h3Check.acknowledgement.body.id;
type Request = ReturnType<typeof textRequest>;

const price = decodePricingFeeds(toapisFeed(toapisSnapshot));
let now: number;
let directory: string;
let db: RuntimeInstallation;
let sentinel: SentinelPrompts | undefined;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let rawPosts: string[];
let reads: string[];
let requests: string[];
let transfers: number;
let model: Model;
let business: string;
let submit: () => Response | Promise<Response>;
let status: () => Response;
let resolveHost: () => Promise<string>;
let media: () => Response | Promise<Response>;
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
/** The model's recorded acknowledgement, echoing the business ID Queue sent where it did. */
const acknowledged = () => {
	const body = checks[model].acknowledgement.body;
	return Response.json(
		"client_business_id" in body ? { ...body, client_business_id: business } : body,
	);
};
const recordedRead = (index: number, edit: Record<string, unknown> = {}) => {
	const { body, billing } = checks[model].reads.at(index) as (typeof h3Check.reads)[number];
	return Response.json({ ...body, client_business_id: business, billing, ...edit });
};
const finished = (data: unknown[] = [{ url: resultUrl, format: "mp4" }]) =>
	recordedRead(-1, {
		expires_at: Math.floor(now / 1000) + 1000,
		result: { type: "video", data },
	});

beforeEach(async () => {
	now = Date.parse("2026-12-10T12:00:00Z");
	posts = [];
	rawPosts = [];
	reads = [];
	requests = [];
	transfers = 0;
	downloads = [];
	model = "MiniMax-H3";
	business = "";
	submit = acknowledged;
	status = () => recordedRead(0);
	resolveHost = async () => "93.184.216.34";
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
	await sentinel?.close();
	sentinel = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(rows = derivedVideoRows, capture = false) {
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
		captureLimits: capture
			? { bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 }
			: undefined,
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: () => resolveHost(),
			request: async (url, init) => {
				transfers++;
				expect(new Headers(init.headers).get("host")).toBe(cdnHost);
				downloads.push(url.pathname + url.search);
				expect([resultPath, new URL(backup).pathname]).toContain(url.pathname + url.search);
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

async function queueOnce(
	draft: Request = textRequest("MiniMax-H3", starts["MiniMax-H3"]),
	capture = false,
) {
	runtime = await open(derivedVideoRows, capture);
	const { reviewed, click } = await review(runtime, draft);
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(`Missing claim: ${JSON.stringify(claim)}`);
	return { ...runtime, id: claim.jobId, click, reviewed };
}

async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

const pagePin = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";

test.each(models)(
	"%s sends its exact body under a business ID, binds its disclosures and saves its recorded completion",
	async (target) => {
		runtime = await open();
		const draft = textRequest(target, starts[target]);
		const { reviewed, click } = await review(runtime, draft);
		const body = { ...starts[target], disable_nsfw: false, model: target, prompt };
		expect(reviewed.preview as Record<string, unknown>).toEqual({
			...body,
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		expect(reviewed.wording).toMatchObject({
			samePath: `Same request path as verified Seedance 2 Mini on ToAPIs. Options from ToAPIs’ API reference read 2026-12-09 (${pagePin}). Siluet ran its check on toapis.com. New requests go to api.toapis.com. Siluet tested this model only with one paid check of its file format.`,
			d4: [seedreamEligibilityNote],
			output: `${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
			evidence: {
				url: "https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation",
				date: "2026-12-09",
				title: "MiniMax Hailuo H3 API reference",
			},
		});
		// The page documents no fallback; Max states its prompt expansion instead.
		expect(reviewed.wording.routing).toBe(
			target === "MiniMax-H3-Max" ? h3MaxExpansionDisclosure : undefined,
		);
		expect(reviewed.wording.save).toMatch(/H\.264\/AAC MP4 files up to 15 seconds.*1 second/);
		expect(reviewed.wording.scalarOptions).toEqual([
			...(target === "MiniMax-H3-Max" ? [] : ["Seed unset."]),
			"Watermark is off. ToAPIs does not document the watermark style.",
			...(target === "MiniMax-H3-Max"
				? ["Prompt expansion omitted (provider default balanced)."]
				: []),
		]);
		expect(reviewed).toMatchObject({
			requiresConsent: true,
			requiresAcknowledgement: false,
			blockers: [],
			quote: { status: "unknown" },
		});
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
		expect(job?.save_seconds).toBe(15);
		const contract = JSON.parse(job?.contract ?? "{}");
		expect(contract).toMatchObject({
			operationKey: key(target),
			result: { responseModel: target },
			formats: { sent: null, expected: "video/mp4" },
			container: "checked",
		});
		expect(contract).not.toHaveProperty("recovery");
		expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
			expect.arrayContaining([
				seedreamEligibilityNote,
				`${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
			]),
		);
		expect((await runtime.jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
		status = () => finished();
		now += 10_000;
		await runtime.jobs.refresh(claim.jobId);
		await settle(runtime);
		const credits = checks[target].reads.at(-1)?.billing.credits;
		expect((await runtime.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "settled", credits },
		});
		expect(reads).toEqual([taskId]);
		expect(transfers).toBe(1);
		expect(posts).toHaveLength(1);
	},
);

test.each(models)("%s accepts only its own model in the acknowledgement", async (target) => {
	submit = () =>
		Response.json({
			...h3Check.acknowledgement.body,
			model: target === "MiniMax-H3" ? "MiniMax-H3-Max" : "MiniMax-H3",
		});
	const { jobs } = await queueOnce(textRequest(target, starts[target]));
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	expect(posts).toHaveLength(1);
});

test("a lost H3 acknowledgement recovers only by the matching business ID, never resubmitted", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id, click, queue } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	status = () => recordedRead(0);
	now += 10_000;
	await jobs.lookup(id);
	expect(reads).toEqual([`siluet-${id}`]);
	expect((await jobs.list())[0]).toMatchObject({ taskId });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toHaveLength(1);
});

test.each([
	["mov", "mov"],
	["a blank format", ""],
])(
	"a business-ID row whose container rests on its check holds a %s result before download",
	async (_, format) => {
		const api = await queueOnce(textRequest("MiniMax-H3-Lite", starts["MiniMax-H3-Lite"]));
		now += 10_000;
		status = () => finished([{ url: resultUrl, format }]);
		await api.jobs.refresh(api.id);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "unsupported",
			billing: { status: "settled", credits: "10" },
		});
		expect(await api.jobs.readForSave(api.id)).toEqual({
			kind: "paused",
			note: "unsupported-video-result",
		});
		expect(transfers).toBe(0);
		expect(await createGallery(db).list()).toHaveLength(0);
	},
);

test("a two-clip H3 result is held: nothing downloads or saves", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () =>
		finished([
			{ url: resultUrl, format: "mp4" },
			{ url: `${resultUrl}&second`, format: "mp4" },
		]);
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "unsupported" });
	expect(transfers).toBe(0);
});

test("each composer starts on its largest admitted tier at 16:9, 5 s and no watermark", () => {
	for (const target of models) {
		const row = derivedVideoRows.row(key(target) as never);
		if (!row) throw new Error(`Missing ${target}.`);
		expect(createDerivedVideoDraft(row).options as Record<string, unknown>).toEqual(starts[target]);
	}
});

test.each([
	["MiniMax-H3", "2K", { resolution: "2K" }],
	["MiniMax-H3", "adaptive", { aspect_ratio: "adaptive" }],
	["MiniMax-H3", "3 seconds", { duration: 3 }],
	["MiniMax-H3", "16 seconds", { duration: 16 }],
	["MiniMax-H3", "a fractional seed", { seed: 1.5 }],
	["MiniMax-H3", "an extra object", { metadata: { extra: { prompt_expansion_mode: "disabled" } } }],
	["MiniMax-H3-Lite", "1080P", { resolution: "1080P" }],
	["MiniMax-H3-Max", "4 seconds", { duration: 4 }],
	["MiniMax-H3-Max", "a seed", { seed: 7 }],
	["MiniMax-H3-Max", "1080P at 21:9", { aspect_ratio: "21:9" }],
	["MiniMax-H3-Max", "a watermark at 1080P", { watermark: true }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		textRequest(target, { ...starts[target], ...edit }),
		"review",
	);
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test.each([
	["768P", "4:3", true],
	["1080P", "4:3", false],
	["1080P", "3:4", false],
] as const)(
	"Max queues %s at %s with watermark %j",
	async (resolution, aspect_ratio, watermark) => {
		const options = { ...starts["MiniMax-H3-Max"], resolution, aspect_ratio, watermark };
		const { id } = await queueOnce(textRequest("MiniMax-H3-Max", options));
		expect(rawPosts).toEqual([
			JSON.stringify({
				...options,
				disable_nsfw: false,
				model: "MiniMax-H3-Max",
				prompt,
				client_business_id: `siluet-${id}`,
			}),
		]);
	},
);

test("H3 takes a seed and a 7,000-character prompt, and refuses 7,001", async () => {
	runtime = await open();
	const long = "a".repeat(7000);
	const ok = parseDerivedVideoRequest(
		{
			...textRequest("MiniMax-H3", { ...starts["MiniMax-H3"], seed: 42 }),
			draft: {
				model: "MiniMax-H3",
				operation: "text-to-video",
				prompt: long,
				options: { ...starts["MiniMax-H3"], seed: 42 },
			},
		},
		"review",
	);
	const reviewed = ok && (await runtime.queue.review("owner", ok));
	expect(reviewed).toHaveProperty("token");
	expect(reviewed && "preview" in reviewed && reviewed.preview).toMatchObject({
		seed: 42,
		prompt: long,
	});
	const over = parseDerivedVideoRequest(
		{
			...textRequest("MiniMax-H3", starts["MiniMax-H3"]),
			draft: {
				model: "MiniMax-H3",
				operation: "text-to-video",
				prompt: `${long}a`,
				options: starts["MiniMax-H3"],
			},
		},
		"review",
	);
	expect(over && (await runtime.queue.review("owner", over))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("a stale container note leaves each H3 row Review-only", async () => {
	const edited = {
		...derivedVideoRows,
		row: (queueKey: Parameters<typeof derivedVideoRows.row>[0]) => {
			const row = derivedVideoRows.row(queueKey);
			return row?.containerNote
				? ({
						...row,
						containerNote: { ...row.containerNote, record: "0".repeat(64) },
					} as typeof row)
				: row;
		},
	};
	for (const target of models) {
		runtime = await open(edited);
		const { reviewed, click } = await review(runtime, textRequest(target, starts[target]));
		expect(reviewed.blockers).toEqual([containerNoteBlocker]);
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		await runtime.close();
		runtime = undefined;
	}
	expect(requests).toEqual([]);
});

// G11b: replay each exact ID's text envelopes through its public-frame contract.
// The paid check establishes only the container. Every frame transaction is offline.
const first = "https://first.example.org/a.jpg?sig=x%2B+Y#crop";
const last = "https://second.example.org/b.jpg?sig=z";
const privateData = /first\.example|second\.example|sig=|#crop|private-echo/;
for (const [operation, frames] of [
	["first-frame-to-video", [first]],
	["first-and-last-frame-to-video", [first, last]],
] as const) {
	function frameRequest(target: Model = "MiniMax-H3") {
		const options = {
			duration: 5,
			resolution: target === "MiniMax-H3" ? "768p" : "768P",
			watermark: true,
			...(target !== "MiniMax-H3-Max" && { seed: -1 }),
		};
		const request = textRequest(target, options);
		return {
			...request,
			operationKey: { ...request.operationKey, operation },
			draft: { ...request.draft, operation, frames: frames.map((url) => ` ${url} `) },
		};
	}
	test.each(models)(
		`%s ${operation} signs the charge and Save risk and submits only the reviewed roles`,
		async (target) => {
			const request = frameRequest(target);
			const { id, reviewed, click, queue, jobs } = await queueOnce(request);
			expect(reviewed).toMatchObject({
				access: { state: "listed" },
				quote: { status: "unknown", reason: "unsupported-model" },
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: false,
				blockers: [],
			});
			expect(reviewed.frames).toEqual(
				["Starting frame · first.example.org", "Ending frame · second.example.org"].slice(
					0,
					frames.length,
				),
			);
			expect(reviewed.preview).not.toHaveProperty("metadata");
			expect(reviewed.preview).toMatchObject({
				prompt: "[Prompt hidden]",
				image_with_roles: reviewed.frames.map((url, i) => ({
					url,
					role: i === 0 ? "first_frame" : "last_frame",
				})),
			});
			expect(JSON.stringify(reviewed)).not.toMatch(/sig=|#crop|a\.jpg|b\.jpg/);
			const { wording } = reviewed;
			expect(wording.samePath).toContain(pagePin);
			expect(wording.samePath).toContain("MiniMax-H3");
			expect(wording.samePath).toContain(operation);
			expect(wording.samePath).toContain("2026-12-14");
			expect(wording.samePath).toContain("api.toapis.com");
			expect(wording.samePath).toContain("December 9");
			if (target === "MiniMax-H3-Max")
				expect(wording.samePath).toContain("not tested individually with ToAPIs");
			else
				expect(wording.samePath.includes("not tested individually")).toBe(target !== "MiniMax-H3");
			expect(wording.routing).toBe(
				target === "MiniMax-H3-Max" ? h3MaxExpansionDisclosure : undefined,
			);
			expect(wording.scalarOptions?.join(" ")).toContain("Watermark is on");
			if (target !== "MiniMax-H3-Max")
				expect(wording.scalarOptions?.join(" ")).toMatch(
					/no repeatability guarantee.*no special meaning for seed -1/,
				);
			expect(wording.d4).toEqual([seedreamEligibilityNote]);
			expect(wording.output).toContain("ToAPIs does not state how many clips");
			expect(wording.output).toContain(checkedContainerDisclosure);
			expect(wording.save).toMatch(/15 seconds.*1 second.*64 MiB.*1,920.*2,073,600/);
			expect(wording.references?.join(" ")).toMatch(/30 MB.*256.*5,760.*2:5.*5:2/);
			expect(wording.selection).toBe(
				target === "MiniMax-H3" ? "Selected output · 768p" : "Selected output · 768P",
			);
			expect(wording.framing).not.toContain("Selected output");
			expect(wording.framing).not.toMatch(/×|margin|dimensions/);
			expect(wording.framing?.includes("matching shapes")).toBe(frames.length === 2);
			expect(posts).toEqual([
				{
					model: target,
					...request.draft.options,
					prompt,
					disable_nsfw: false,
					client_business_id: `siluet-${id}`,
					image_with_roles: frames.map((url, i) => ({
						url,
						role: i === 0 ? "first_frame" : "last_frame",
					})),
				},
			]);
			const job = await db.use((c) =>
				c.get<{ video_terms: string }>(sql`SELECT * FROM image_job WHERE id=${id}`),
			);
			expect(JSON.stringify(job)).not.toMatch(privateData);
			expect(JSON.parse(job?.video_terms ?? "[]")).toEqual(
				expect.arrayContaining([wording.selection, wording.framing, wording.output, wording.save]),
			);
			now += 10000;
			status = () => finished();
			await jobs.refresh(id);
			await runtime?.autoSave.idle();
			expect((await jobs.list())[0]).toMatchObject({ library: "saved", state: "completed" });
			expect(await queue.submit("owner", click)).toEqual({ jobId: id });
			expect(requests).toEqual([`POST ${endpoint}`, `GET ${endpoint}/${taskId}`]);
		},
	);

	test(`H3 ${operation} rejects changed terms, models and credentials without transfer`, async () => {
		runtime = await open();
		const { click } = await review(runtime, frameRequest());
		const send = runtime.queue.submit;
		const { jobs } = runtime;
		expect(await send("owner", { ...click, acceptUnknown: false })).toEqual({ error: "invalid" });
		for (const draft of [
			{ ...click.draft, prompt: "   " },
			{ ...click.draft, options: { ...click.draft.options, watermark: false } },
			{ ...click.draft, options: { ...click.draft.options, duration: 7 } },
			{ ...click.draft, frames: frames.map((url) => `${url}&changed`) },
			{ ...click.draft, frames: frames.length === 2 ? [last, first] : [first, last] },
			{ ...click.draft, options: { ...click.draft.options, aspect_ratio: "adaptive" } },
		])
			expect(await send("owner", { ...click, draft })).toHaveProperty("error");
		const candidate = derivedVideoRows.row(click.key);
		if (!candidate) throw Error("Missing frame contract");
		const queueFor = (options: DerivedVideoOptions) =>
			createDerivedVideoQueue(db, createVideoAccess(db, providerStore(db)), jobs.dispatchVideo, {
				...options,
				now: () => now,
				feeds: async () => price,
			});
		const changed = await queueFor({
			wording: (...args) => ({ ...derivedVideoWording(...args), framing: "Other framing" }),
		});
		expect(await changed.submit("owner", click)).toMatchObject({ error: "stale" });
		// A missing descriptor or a lost count note after validation still blocks the claim.
		for (const next of [undefined, { ...candidate, countNote: null }]) {
			let reads = 0;
			const withdrawn = await queueFor({
				rows: { ...derivedVideoRows, row: () => (reads++ === 0 ? candidate : next) },
			});
			expect(await withdrawn.submit("owner", click)).toMatchObject({ error: "stale" });
		}
		now += inventoryFreshMs;
		expect(await send("owner", click)).toMatchObject({ error: "stale" });
		now -= inventoryFreshMs;
		for (const [origin, listed] of [
			["https://api.toapis.com", ["MiniMax-H3-Max"]],
			["https://toapis.com", models],
		] as const) {
			await db.use((c) =>
				c.run(
					sql`UPDATE provider_inventory SET models=${JSON.stringify(listed)},origin=${origin} WHERE scope='video'`,
				),
			);
			expect(await send("owner", click)).toMatchObject({ error: "stale" });
			const refreshed = await review(runtime, frameRequest());
			expect(refreshed.reviewed.blockers.length).toBeGreaterThan(0);
		}
		await db.use((c) =>
			c.run(
				sql`UPDATE provider_inventory SET models=${JSON.stringify(models)},origin='https://api.toapis.com' WHERE scope='video'`,
			),
		);
		await providerStore(db).save("toapis", "rotated", now, false, 1);
		expect(await send("owner", click)).toMatchObject({ error: "stale" });
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
	});
	test.each([true, false])(
		`H3 ${operation} confirms a private asset refusal only without conflicting task evidence (conflict %p)`,
		async (conflict) => {
			submit = () =>
				Response.json(
					{
						error: { code: "invalid_private_assets", message: first },
						...(conflict && { id: taskId }),
					},
					{ status: 400 },
				);
			const { jobs } = await queueOnce(frameRequest());
			const job = (await jobs.list())[0];
			expect(job).toMatchObject({ state: conflict ? "unknown" : "rejected", canLookup: conflict });
			expect(JSON.stringify(job)).not.toMatch(privateData);
			expect(requests).toEqual([`POST ${endpoint}`]);
		},
	);
	test.each(["lost", "video"])(
		`H3 ${operation} recovers %s by exact business ID across restart and replay`,
		async (outcome) => {
			submit = () =>
				outcome === "lost"
					? new Response(null, { status: 502 })
					: Response.json({
							...h3Check.acknowledgement.body,
							object: "video",
							client_business_id: business,
						});
			const claimed = await queueOnce(frameRequest());
			expect((await claimed.jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
			await claimed.close();
			await db.close();
			db = await openRuntimeInstallation(directory);
			runtime = await open({ ...derivedVideoRows, row: () => undefined });
			const { jobs, queue } = runtime;
			expect(await queue.submit("owner", claimed.click)).toEqual({ jobId: claimed.id });
			for (const client_business_id of [undefined, "other", business]) {
				now += 15000;
				status = () => recordedRead(0, { client_business_id });
				await jobs.lookup(claimed.id);
				expect((await jobs.list())[0].state).toBe(
					client_business_id === business ? "running" : "unknown",
				);
			}
			expect(reads).toEqual([business, business, business]);
			now += 15000;
			status = () => recordedRead(0, { object: "video" });
			await jobs.refresh(claimed.id);
			expect((await jobs.list())[0]).toMatchObject({ tracking: "paused" });
			now += 15000;
			status = () => finished([{ url: resultUrl, format: null }]);
			await jobs.refresh(claimed.id);
			await runtime.autoSave.idle();
			expect((await jobs.list())[0]).toMatchObject({ library: "saved" });
			expect(posts).toHaveLength(1);
		},
	);
	test(`H3 ${operation} checks the listing and evidence after asynchronous pricing`, async () => {
		runtime = await open();
		const { click } = await review(runtime, frameRequest());
		const pin = sources.pages.catalog;
		const previous = pin.sha256;
		const expires = now + inventoryFreshMs;
		for (const change of ["inventory", "catalog"]) {
			const queue = await createDerivedVideoQueue(
				db,
				createVideoAccess(db, providerStore(db)),
				runtime.jobs.dispatchVideo,
				{
					now: () => now,
					feeds: async () => {
						if (change === "inventory") now = expires;
						else pin.sha256 = "0".repeat(64);
						return price;
					},
				},
			);
			try {
				now = expires - 1;
				expect(await queue.review("owner", click)).toMatchObject({
					blockers: [
						expect.stringContaining(change === "inventory" ? "24 hours" : "current evidence"),
					],
				});
				now = expires - 1;
				pin.sha256 = previous;
				expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
			} finally {
				pin.sha256 = previous;
			}
		}
		expect(await runtime.jobs.list()).toEqual([]);
		expect(requests).toEqual([]);
		expect(transfers).toBe(0);
	});

	test(`H3 ${operation} attaches one lookup and pauses on a conflicting late acknowledgement`, async () => {
		const sent = Promise.withResolvers<void>();
		const ack = Promise.withResolvers<Response>();
		submit = () => {
			sent.resolve();
			return ack.promise;
		};
		runtime = await open();
		const { click } = await review(runtime, frameRequest());
		const submitting = runtime.queue.submit("owner", click);
		await sent.promise;
		const id = business.slice("siluet-".length);
		const second = await openInstallation(directory);
		const other = createJobTracking(second, providerStore(second), {
			now: () => now,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				expect(url).toBe(`${endpoint}/${business}`);
				expect(init.method).toBe("GET");
				reads.push(business);
				return recordedRead(0);
			},
		});
		try {
			now += 6000;
			await runtime.jobs.lookup(id);
			expect(reads).toEqual([]);
			await other.resume();
			now += 6000;
			await Promise.all([other.lookup(id), runtime.jobs.lookup(id)]);
			expect(reads).toEqual([business]);
			ack.resolve(
				Response.json({
					...h3Check.acknowledgement.body,
					id: "conflict",
					client_business_id: business,
				}),
			);
			expect(await submitting).toEqual({ jobId: id });
			expect((await runtime.jobs.list())[0]).toMatchObject({ taskId, tracking: "paused" });
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			expect(posts).toHaveLength(1);
		} finally {
			ack.resolve(acknowledged());
			await submitting;
			await other.close();
			await second.close();
		}
	});

	test(`H3 ${operation} leaves unclassified quota uncertain and cannot read with a replacement key`, async () => {
		submit = () =>
			Response.json({ error: { code: "insufficient_quota", message: first } }, { status: 429 });
		const api = await queueOnce(frameRequest());
		expect((await api.jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
		await providerStore(db).save("toapis", "replacement", now, false, 1);
		now += 15000;
		await api.jobs.lookup(api.id);
		expect(reads).toEqual([]);
		expect(posts).toHaveLength(1);
		expect(JSON.stringify(await api.jobs.list())).not.toMatch(privateData);
	});

	test(`H3 ${operation} keeps a status cooldown across restart`, async () => {
		const api = await queueOnce(frameRequest());
		now += 15000;
		status = () => new Response(null, { status: 429, headers: { "Retry-After": "60" } });
		await api.jobs.refresh(api.id);
		await api.close();
		await db.close();
		db = await openRuntimeInstallation(directory);
		runtime = await open();
		status = () => finished();
		now += 30000;
		await runtime.jobs.refresh(api.id);
		expect(reads).toEqual([taskId]);
		now += 31000;
		await runtime.jobs.refresh(api.id);
		await settle(runtime);
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	});

	test.each([false, true])(
		`H3 ${operation} applies the 15 s Save cap plus rounding (one tick over %p)`,
		async (over) => {
			const request = frameRequest();
			request.draft.options.duration = 4;
			const api = await queueOnce(request);
			const job = await imageJobStore(db).get(api.id);
			expect(job?.save_seconds).toBe(15);
			expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
				frames: frames.length === 1 ? ["start"] : ["start", "end"],
				operationKey: request.operationKey,
				container: "checked",
			});
			const edge = retimeClip(h264Aac(), 16, 2);
			const edit = "moov/trak#0/edts/elst";
			const bytes = over ? setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1) : edge;
			media = () =>
				downloads.length === 1 ? new Response(null, { status: 404 }) : new Response(bytes);
			status = () => finished([{ format: "MP4", url: resultUrl, fallback_url: backup }]);
			now += 15000;
			await api.jobs.refresh(api.id);
			await settle(api);
			expect(downloads).toEqual([resultPath, new URL(backup).pathname]);
			expect((await api.jobs.list())[0]).toMatchObject({
				library: over ? "unsupported" : "saved",
				billing: { status: "settled", credits: "32" },
				retryable: false,
			});
			if (over) expect(await createGallery(db).list()).toHaveLength(0);
		},
	);

	test(`H3 ${operation} honors submission throttling`, async () => {
		submit = () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "X-RateLimit-Category": "async_submit", "Retry-After": "30" } },
			);
		const api = await queueOnce(frameRequest());
		expect((await api.jobs.list())[0]).toMatchObject({ throttled: true, submitAfter: now + 30000 });
		expect(
			await api.queue.submit("owner", (await review(api, frameRequest())).click),
		).toHaveProperty("error", "cooldown");
		expect(requests).toEqual([`POST ${endpoint}`]);
	});
	test(`H3 ${operation} respects expiry without losing billing`, async () => {
		const api = await queueOnce(frameRequest());
		now += 15000;
		status = () =>
			recordedRead(-1, {
				expires_at: now / 1000 - 1,
				result: { type: "video", data: [{ url: resultUrl }] },
			});
		await api.jobs.refresh(api.id);
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "expired",
			billing: { status: "settled" },
		});
		expect(transfers).toBe(0);
	});
	test(`H3 ${operation} keeps the charge after failed primary and fallback transfers`, async () => {
		const api = await queueOnce(frameRequest());
		media = () => new Response(null, { status: 404 });
		now += 15000;
		status = () => finished([{ url: resultUrl, fallback_url: backup }]);
		await api.jobs.refresh(api.id);
		await api.autoSave.idle();
		for (const delay of saveBackoff) {
			now += delay;
			api.autoSave.recheck();
			await api.autoSave.idle();
		}
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "failed",
			billing: { status: "settled" },
		});
		expect(downloads).toEqual(
			Array(3)
				.fill([resultPath, new URL(backup).pathname])
				.flat(),
		);
		expect(posts).toHaveLength(1);
	});

	// Both Standard frame modes share the same result and billing reader.
	if (operation !== "first-frame-to-video") continue;

	test.each([
		["missing", { format: "mp4" }],
		["unusable", { format: "MP4", url: "http://cdn.example.net/h3.mp4", fallback_url: backup }],
	] as const)(`H3 ${operation} offers Retry when the primary link is %s`, async (_, item) => {
		const api = await queueOnce(frameRequest());
		now += 15000;
		status = () => finished([item]);
		await api.jobs.refresh(api.id);
		await api.autoSave.idle();
		expect((await api.jobs.list())[0]).toMatchObject({
			state: "completed",
			library: "failed",
			billing: { status: "settled", credits: "32" },
			retryable: true,
		});
		expect(transfers).toBe(0);
		expect(await createGallery(db).list()).toHaveLength(0);
		expect(reads).toEqual([taskId]);

		now += 15000;
		status = () => finished();
		expect(await api.autoSave.retry(api.id)).toBe(true);
		await settle(api);
		expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
		expect(downloads).toEqual([resultPath]);
		expect(reads).toEqual([taskId, taskId]);
		expect(posts).toHaveLength(1);
	});
	test.each([
		["HEVC", () => Bun.file("tests/fixtures/video/c2-main10-bt709.mp4")],
		["1664 × 1248 pixels", () => Bun.file("tests/fixtures/video/seedance-2-4x3.mp4")],
		["2200 × 942 pixels", () => Bun.file("tests/fixtures/video/h3-max-widescreen.mp4")],
	] as const)(`H3 ${operation} rejects a billed MP4 at %s`, async (_, bytes) => {
		const api = await queueOnce(frameRequest());
		media = () => new Response(bytes(), { headers: { "content-type": "video/mp4" } });
		now += 15000;
		status = () => finished();
		await api.jobs.refresh(api.id);
		await api.autoSave.idle();
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "unsupported",
			billing: { status: "settled", credits: "32" },
			retryable: false,
		});
		expect(downloads).toEqual([resultPath]);
		expect(await createGallery(db).list()).toHaveLength(0);
	});

	test.each([false, true])(
		"H3 skips fallback when Refresh expires the result during the primary GET (capture %p)",
		async (capture) => {
			const api = await queueOnce(frameRequest(), capture);
			const primary = Promise.withResolvers<Response>();
			const started = Promise.withResolvers<void>();
			media = () => {
				started.resolve();
				return downloads.length === 1 ? primary.promise : clip();
			};
			status = () => finished([{ url: resultUrl, fallback_url: backup }]);
			now += 15000;
			await api.jobs.refresh(api.id);
			await started.promise;
			try {
				now += 15000;
				status = () => recordedRead(-1, { expires_at: now / 1000 - 1 });
				await api.jobs.refresh(api.id);
				expect(reads).toEqual([taskId, taskId]);
			} finally {
				primary.resolve(new Response(null, { status: 404 }));
			}
			await api.autoSave.idle();
			expect(downloads).toEqual([resultPath]);
			expect((await api.jobs.list())[0]).toMatchObject({ library: "expired", retryable: false });
			expect(await imageJobStore(db).get(api.id)).toMatchObject({
				save_due: null,
				save_tries: 0,
				save_hold: null,
			});
		},
	);

	test("H3 skips the first GET when Refresh rejects the result during DNS", async () => {
		const api = await queueOnce(frameRequest());
		const started = Promise.withResolvers<void>();
		const address = Promise.withResolvers<string>();
		resolveHost = () => {
			started.resolve();
			return address.promise;
		};
		status = () => finished([{ url: resultUrl, fallback_url: backup }]);
		now += 15000;
		await api.jobs.refresh(api.id);
		await started.promise;
		try {
			now += 15000;
			status = () => finished([{ url: resultUrl }, null]);
			await api.jobs.refresh(api.id);
		} finally {
			address.resolve("93.184.216.34");
		}
		await api.autoSave.idle();
		expect(downloads).toEqual([]);
		expect(await imageJobStore(db).get(api.id)).toMatchObject({
			save_hold: "unsupported",
			save_tries: 0,
			save_attempt: null,
		});
	});

	test("H3 uses a renewed link for Save when the previous one expires during transfer", async () => {
		const api = await queueOnce(frameRequest());
		const started = Promise.withResolvers<void>();
		const primary = Promise.withResolvers<Response>();
		media = () => {
			started.resolve();
			return downloads.length === 1 ? primary.promise : clip();
		};
		now += 15000;
		status = () =>
			recordedRead(-1, {
				expires_at: now / 1000 + 1,
				result: { type: "video", data: [{ url: resultUrl }] },
			});
		await api.jobs.refresh(api.id);
		await started.promise;
		try {
			now += 15000;
			status = () => finished([{ url: backup }]);
			await api.jobs.refresh(api.id);
		} finally {
			primary.resolve(new Response(null, { status: 404 }));
		}
		await api.autoSave.idle();
		expect(downloads).toEqual([resultPath, new URL(backup).pathname]);
		expect(await imageJobStore(db).get(api.id)).toMatchObject({
			save_hold: null,
			save_tries: 0,
			save_attempt: null,
		});
	});

	test("H3 expiry during a failed lookup on the last Save try takes precedence over failure", async () => {
		const api = await queueOnce(frameRequest());
		media = () => new Response(null, { status: 404 });
		now += 15000;
		const expires = now + saveBackoff[0] + saveBackoff[1] + 1000;
		status = () =>
			recordedRead(-1, {
				expires_at: expires / 1000,
				result: { type: "video", data: [{ url: resultUrl }] },
			});
		await api.jobs.refresh(api.id);
		await settle(api);
		now += saveBackoff[0];
		api.autoSave.recheck();
		await api.autoSave.idle();
		now += saveBackoff[1];
		resolveHost = async () => {
			now = expires;
			throw new Error("lookup failed");
		};
		api.autoSave.recheck();
		await api.autoSave.idle();
		expect(now).toBe(expires);
		expect(downloads).toEqual([resultPath, resultPath]);
		expect(await imageJobStore(db).get(api.id)).toMatchObject({
			save_due: null,
			save_tries: 2,
			save_hold: null,
			save_attempt: null,
		});
		expect((await api.jobs.list())[0]).toMatchObject({ library: "expired", retryable: false });
	});

	test.each(["handoff", "retry"])("H3 stops before an expired fallback on %s", async (path) => {
		const api = await queueOnce(frameRequest());
		now += 15000;
		if (path === "retry") {
			status = () => finished([{}]);
			await api.jobs.refresh(api.id);
			await api.autoSave.idle();
			now += 15000;
		}
		status = () =>
			recordedRead(-1, {
				expires_at: now / 1000 + 1,
				result: { type: "video", data: [{ url: resultUrl, fallback_url: backup }] },
			});
		media = () => {
			now += 1000;
			return downloads.length === 1 ? new Response(null, { status: 404 }) : clip();
		};
		if (path === "retry") expect(await api.autoSave.retry(api.id)).toBe(true);
		else await api.jobs.refresh(api.id);
		await settle(api);
		expect(downloads).toEqual([resultPath]);
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "expired",
			billing: { status: "settled", credits: "32" },
			retryable: false,
		});
		expect(await imageJobStore(db).get(api.id)).toMatchObject({
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(posts).toHaveLength(1);
	});
	test.each([
		["wrong type", { type: "image", data: [{ url: resultUrl }] }],
		["malformed second item", { type: "video", data: [{ url: resultUrl }, null] }],
		["non-object entry", { type: "video", data: [null] }],
		["missing link with invalid format", { type: "video", data: [{ format: "mov" }] }],
		["padded MP4", { type: "video", data: [{ url: resultUrl, format: " mp4 " }] }],
		["MOV", { type: "video", data: [{ url: resultUrl, format: "mov" }] }],
		["invalid format", { type: "video", data: [{ url: resultUrl, format: 9 }] }],
		["empty result", { type: "video", data: [] }],
	] as const)(`H3 ${operation} refuses %s before download`, async (_, result) => {
		const api = await queueOnce(frameRequest());
		now += 15000;
		status = () => recordedRead(-1, { expires_at: now / 1000 + 1000, result });
		await api.jobs.refresh(api.id);
		await api.autoSave.idle();
		expect((await api.jobs.list())[0]).toMatchObject({
			library: "unsupported",
			billing: { status: "settled" },
			retryable: false,
		});
		expect(transfers).toBe(0);
	});
	test.each([
		[undefined, "unknown"],
		[{ status: "settled", credits: "3" }, "settled"],
		[{ status: "settled", cost_usd: "0.25" }, "settled"],
		[{ status: "refunded", credits: "0" }, "unknown"],
		[{ status: "refunded", credits: "1", cost_usd: "0" }, "unknown"],
		[{ status: "refunded", credits: "0", cost_usd: "0.00" }, "refunded"],
	] as const)(
		`H3 ${operation} preserves only confirmed refunds (%p)`,
		async (billing, expected) => {
			const api = await queueOnce(frameRequest());
			now += 15000;
			status = () =>
				recordedRead(0, {
					status: "failed",
					error: { message: first },
					usage: { output_seconds: 5 },
					billing,
				});
			await api.jobs.refresh(api.id);
			const job = (await api.jobs.list())[0];
			expect(job).toMatchObject({ state: "failed", billing: { status: expected } });
			expect(JSON.stringify(job)).not.toMatch(privateData);
			expect(transfers).toBe(0);
		},
	);
}

// Generation 166–205. These are offline checks of the inferred wire shape.
// The recorded Max request omitted metadata and cannot establish acceptance.
// Unclaimed omission Reviews issued by tree df6dfc10 with this fixture’s
// synthetic signing key, owner, listing, clock and unchanged wire bodies.
const oldReviews = {
	"text-to-video":
		"9e8e8782-213c-4f03-a0c6-252e298a6753.bf59d265227c6066969a43d5b97e2f590a733784926e471376a99136e00e346d.6721ac0a16a41ba6c2c827f9c9a8703d996ac2b5dc409ee7e82ced7b09d5d83f",
	"first-frame-to-video":
		"cfa99a67-90a7-4d47-877c-0d26d3fee608.5303fd8fe8b607d3e65fdb5597de70e29b988cbaaa1842d64dd724848af3c6c1.44b1891dbe9c1efd9733578537fcdcd037a2f2ac37703a87a30f6e33a33d12df",
	"first-and-last-frame-to-video":
		"d663552c-ede7-4d6c-a852-8db3a57e541f.41b453beae6063121eaf6820a09ab09e1cd25cf6561a6d2ada1e2baa58b2ce69.aea7f3c07a4f549d0113d2593813a3aaf427f2614869d89130e96710b1837c32",
};
const maxModel = "MiniMax-H3-Max";
const expansion = "metadata.extra.prompt_expansion_mode";
for (const [operation, frames] of [
	["text-to-video", []],
	["first-frame-to-video", [first]],
	["first-and-last-frame-to-video", [first, last]],
] as const) {
	const options = {
		duration: 5,
		resolution: frames.length ? "768P" : "1080P",
		...(frames.length === 0 && { aspect_ratio: "16:9" }),
		watermark: false,
	};
	function request(extra: Record<string, unknown> = { [expansion]: "quality" }) {
		const base = textRequest(maxModel, { ...options, ...extra });
		return {
			...base,
			operationKey: { ...base.operationKey, operation },
			draft: { ...base.draft, operation, ...(frames.length && { frames }) },
		};
	}
	test(`Max ${operation} keeps expansion only in prompts and revalidates it on Run again`, async () => {
		sentinel = sentinelPrompts(db);
		submit = () =>
			Response.json({ error: { code: "invalid_request", message: prompt } }, { status: 400 });
		const issued = await queueOnce(request());
		const markers = [prompt, expansion, '"quality"'];
		await sentinel.expectOnlyInPrompts(markers);
		const saved = await sentinel.store.read(issued.id);
		if (!saved?.prompt) throw Error("Missing Max prompt");
		const draft = JSON.parse(saved.draft);
		expect(draft.options).toEqual({ ...options, [expansion]: "quality" });
		expect(saved.draft).not.toMatch(/sig=|acceptUnknown|token/);
		expect(videoPrefill(draft, prompt).options).toEqual(draft.options);
		for (const changed of [
			{ ...draft, options: { ...options, [expansion]: "Quality" } },
			{ ...draft, model: "MiniMax-H3-Lite" },
		])
			expect(videoPrefill(changed, prompt).options?.[expansion]).toBeUndefined();
		await sentinel.turnOffAndExpectNone(markers);
		const { click } = await review(issued, request());
		expect(await issued.queue.submit("owner", click)).toHaveProperty("jobId");
		await sentinel.expectNone(markers);
		sentinel.expectQuiet(markers);
		expect(posts).toHaveLength(2);
	});
	test(`Max ${operation} invalidates the unused pre-expansion Review even on omission`, async () => {
		await db.use((c) =>
			c.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)} WHERE singleton=1`),
		);
		runtime = await open();
		const { click } = await review(runtime, request({}));
		expect(
			await runtime.queue.submit("owner", { ...click, token: oldReviews[operation] }),
		).toMatchObject({
			error: "stale",
			review: { blockers: [], acceptUnknown: false, requiresConsent: true },
		});
		expect(requests).toEqual([]);
	});
	test(`Max ${operation} checks current D4 again at final claim`, async () => {
		let remaining = Infinity;
		runtime = await open({
			...derivedVideoRows,
			row: (key) => {
				const row = derivedVideoRows.row(key);
				return row && --remaining < 0 ? { ...row, fixed: { disable_nsfw: true } } : row;
			},
		});
		const { click } = await review(runtime, request());
		remaining = 1;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	});
	test(`Max ${operation} rejects malformed options and stale or changed consent without transfer`, async () => {
		runtime = await open();
		for (const extra of [
			{ metadata: {} },
			{ metadata: { extra: { prompt_expansion_mode: "quality" } } },
			{ "metadata.extra": {} },
			{ "metadata.extra.seed": 0 },
			{ "extra.prompt_expansion_mode": "quality" },
			{ prompt_expansion_mode: "quality" },
			{ "metadata.prompt_expansion_mode": "quality" },
			{ "metadata.extra.callback_url": first },
			{ seed: 0 },
			{ disable_nsfw: true },
			...["", null, 0, true, [], {}, "Quality", "auto", "quality "].map((value) => ({
				[expansion]: value,
			})),
		]) {
			const forged = parseDerivedVideoRequest(request(extra), "review");
			if (forged) expect(await runtime.queue.review("owner", forged)).toEqual({ error: "invalid" });
		}
		const { click } = await review(runtime, request({}));
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const draft = { ...click.draft, options: { ...click.draft.options, [expansion]: "balanced" } };
		expect(await runtime.queue.submit("owner", { ...click, draft })).toEqual({ error: "invalid" });
		now += inventoryFreshMs;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(requests).toEqual([]);
	});
	test.each(["disabled", "balanced", "quality"])(
		`Max ${operation} reviews and sends %s once`,
		async (mode) => {
			const { id, reviewed, click, queue, jobs } = await queueOnce(request({ [expansion]: mode }));
			expect(reviewed.wording.scalarOptions).toContainEqual(
				expect.stringContaining(`Prompt expansion set to ${mode}`),
			);
			expect(reviewed.wording.routing).toMatch(
				/MiniMax-Hailuo-02.*not tested individually.*nested extra.*false.*unknown.*Input review.*second review/,
			);
			const metadata = { extra: { prompt_expansion_mode: mode } };
			expect(reviewed.preview).toMatchObject({ metadata, disable_nsfw: false });
			expect(posts).toEqual([
				{
					model: maxModel,
					prompt,
					...options,
					metadata,
					disable_nsfw: false,
					client_business_id: `siluet-${id}`,
					...(frames.length && {
						image_with_roles: frames.map((url, i) => ({
							url,
							role: i === 0 ? "first_frame" : "last_frame",
						})),
					}),
				},
			]);
			const stored = await db.use((c) => c.get(sql`SELECT * FROM image_job WHERE id=${id}`));
			expect(JSON.stringify([stored, await jobs.list()])).not.toMatch(
				/prompt_expansion_mode|Prompt expansion (set|omitted)|private-first|sig=/,
			);
			expect(await queue.submit("owner", click)).toEqual({ jobId: id });
			expect(requests).toEqual([`POST ${endpoint}`]);
		},
	);
	test(`Max ${operation} looks up an uncertain task after restart and replays after a re-pin`, async () => {
		submit = () => new Response(null, { status: 502 });
		const api = await queueOnce(request());
		expect(await api.jobs.list()).toMatchObject([{ state: "unknown", canLookup: true }]);
		await api.close();
		await db.close();
		db = await openRuntimeInstallation(directory);
		runtime = await open({ ...derivedVideoRows, row: () => undefined });
		expect(await runtime.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
		now += 15000;
		await runtime.jobs.lookup(api.id);
		expect(reads).toEqual([`siluet-${api.id}`]);
		expect(await runtime.jobs.list()).toMatchObject([{ taskId }]);
		expect(posts).toHaveLength(1);
	});
	test.each(["refused", "throttled", "expired", "failed"])(
		`Max ${operation} preserves the setting on %s without resubmitting`,
		async (outcome) => {
			if (outcome === "refused")
				submit = () =>
					Response.json(
						{
							error: {
								code: "invalid_request",
								type: "invalid_request_error",
								param: "disable_nsfw",
								message: "Field refused",
							},
						},
						{ status: 400 },
					);
			if (outcome === "throttled")
				submit = () =>
					Response.json(
						{ error: { code: "rate_limit_exceeded" } },
						{
							status: 429,
							headers: { "X-RateLimit-Category": "async_submit", "Retry-After": "30" },
						},
					);
			const api = await queueOnce(request());
			if (outcome === "refused")
				expect(await api.jobs.list()).toMatchObject([{ state: "rejected" }]);
			else if (outcome === "throttled")
				expect(await api.jobs.list()).toMatchObject([{ throttled: true }]);
			else {
				now += 15000;
				status = () =>
					outcome === "expired"
						? recordedRead(-1, {
								expires_at: now / 1000 - 1,
								result: { type: "video", data: [{ url: resultUrl }] },
							})
						: finished();
				media = () => new Response(null, { status: 404 });
				await api.jobs.refresh(api.id);
				await api.autoSave.idle();
				for (const delay of saveBackoff) {
					now += delay;
					api.autoSave.recheck();
					await api.autoSave.idle();
				}
				expect(await api.jobs.list()).toMatchObject([
					{ library: outcome, billing: { status: "settled" } },
				]);
			}
			expect(await api.queue.submit("owner", api.click)).toEqual({ jobId: api.id });
			expect(posts).toHaveLength(1);
			expect(posts[0]).toMatchObject({
				disable_nsfw: false,
				metadata: { extra: { prompt_expansion_mode: "quality" } },
			});
		},
	);
}
