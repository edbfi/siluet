// Rule 3: descriptor fixtures for the four MiniMax H3 text rows on the Seedance wire with
// business-ID lookup, contract-covered beside the verified Seedance 2 Mini. Each ID's
// acknowledgement and completion are its own redacted paid-check responses, with the business ID
// Queue assigned; the result link is a fixture CDN link. Offline fixtures only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { containerNoteBlocker } from "../../providers/toapis/container-notes";
import h3Check from "../../providers/toapis/MiniMax-H3.check.json";
import highspeedCheck from "../../providers/toapis/MiniMax-H3-Highspeed.check.json";
import liteCheck from "../../providers/toapis/MiniMax-H3-Lite.check.json";
import maxCheck from "../../providers/toapis/MiniMax-H3-Max.check.json";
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
import { h3MaxExpansionDisclosure } from "./derived-video/review/toapis/model-pages";

const credential = "fixture-h3-key";
const endpoint = "https://api.toapis.com/v1/videos/generations";
const cdnHost = "cdn.example.net";
const resultPath = "/h3.mp4?sig=h3-result-fixture";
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
	model = "MiniMax-H3";
	business = "";
	submit = acknowledged;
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

async function queueOnce(draft: Request = textRequest("MiniMax-H3", starts["MiniMax-H3"])) {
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
	["MiniMax-H3-Max", "1080P at 4:3", { aspect_ratio: "4:3" }],
	["MiniMax-H3-Max", "1080P at 3:4", { aspect_ratio: "3:4" }],
	["MiniMax-H3-Max", "a watermark at 1080P", { watermark: true }],
	["MiniMax-H3-Max", "the expansion mode", { "metadata.extra.prompt_expansion_mode": "disabled" }],
	["MiniMax-H3-Max", "a forged D4 value", { disable_nsfw: true }],
] as const)("%s refuses %s with zero POSTs", async (target, _, edit) => {
	runtime = await open();
	const input = parseDerivedVideoRequest(
		textRequest(target, { ...starts[target], ...edit }),
		"review",
	);
	expect(input && (await runtime.queue.review("owner", input))).not.toHaveProperty("token");
	expect(requests).toEqual([]);
});

test("Max queues a watermark below 1080P, and 4:3 at 768P", async () => {
	const options = {
		...starts["MiniMax-H3-Max"],
		resolution: "768P",
		aspect_ratio: "4:3",
		watermark: true,
	};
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
});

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
