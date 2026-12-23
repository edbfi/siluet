import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundled from "../../../../../pricing/v1/poyo.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { addC2PrefixSei, c2Hevc } from "../../../../../tests/fixtures/video/c2-hevc";
import {
	c2AutoFixture,
	c2ProductionRows,
} from "../../../../../tests/fixtures/video/c2-qualification";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import {
	type C2Qualification,
	c2Admission,
	c2Candidate,
	c2Key,
	c2Profile,
	c2Projection,
} from "../../providers/poyo/c2-qualification";
import december14 from "../../providers/poyo/seedance-2.5-c2.2026-12-14.json";
import december18 from "../../providers/poyo/seedance-2.5-c2.2026-12-18.json";
import december19 from "../../providers/poyo/seedance-2.5-c2.2026-12-19.json";
import december21 from "../../providers/poyo/seedance-2.5-c2.2026-12-21.json";
import december21Examples from "../../providers/poyo/seedance-2.5-c2.2026-12-21-examples.json";
import check from "../../providers/poyo/seedance-2.5-c2.check.json";
import { currentC2 as qualification } from "../../providers/poyo/video-queue";
import { inClaim } from "../file-edit/in-claim.fixture";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { createVideoAccess } from "../providers/video-access";
import { contractC2Colour } from "./c2-contract";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { reviewSigner } from "./review-signature";

const { held, fixed, qualified } = c2ProductionRows();
const fallback = { ...qualification, issuers: [c2Admission] };
let auto: ReturnType<typeof c2AutoFixture> | undefined;
const literal = c2Candidate(held, qualification.pins, true);
if (!literal) throw new Error("Missing C2 literal control.");
const contradiction = literal.contract;
const { pins, issuers } = qualification;
const prompt = "A blue balloon floating in the mountains.";
const draft = createDerivedVideoDraft(qualified, prompt);
const ordinary = createDerivedVideoDraft(held, prompt);
const request = (input = draft) => {
	const parsed = parseDerivedVideoRequest({
		draft: input,
		operationKey: c2Key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!parsed) throw new Error("Invalid C2 fixture.");
	return parsed;
};
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>>;
let current: C2Qualification | undefined;
let removed: boolean;
let feeds: PricingFeeds;
let now: number;
let posts: string[];
let responseData: Record<string, string>;
let fileFields: { format?: string | null; content_type?: string | null };
let downloads: number;
let media: Uint8Array<ArrayBuffer>;
let schemaOverride: ReturnType<typeof derivedVideoRows.schemas>;
let duringPricing: (() => void) | undefined;

async function open(production = false, afterWrite?: () => void) {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		fetch: async (url, init) => {
			if (init.method === "POST") {
				expect(url).toBe("https://api.poyo.ai/api/generate/submit");
				posts.push(String(init.body));
				return Response.json({ code: 200, data: { task_id: "c2-offline-task" } });
			}
			return Response.json({
				code: 200,
				data: {
					task_id: "c2-offline-task",
					status: "finished",
					credits_amount: 456,
					...responseData,
					files: [
						{ file_type: "video", file_url: "https://cdn.example.net/c2.mp4", ...fileFields },
					],
				},
			});
		},
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => saves.deliver(id, delivery),
	});
	const saves = createAutoSave(db, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				downloads++;
				return new Response(media);
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		afterWrite ? inClaim("run", afterWrite)(db) : db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => {
				duringPricing?.();
				return feeds;
			},
			rows: production
				? undefined
				: {
						...derivedVideoRows,
						schemas: (key) => schemaOverride ?? derivedVideoRows.schemas(key),
						row(key) {
							if (removed) return;
							if (current === qualification) return derivedVideoRows.row(key);
							if (auto && current === auto.qualification)
								return JSON.parse(canonicalJson(auto.qualified));
							// Match the shipped JSON key order in the signed Review terms.
							return JSON.parse(canonicalJson(c2Projection(held, current)));
						},
						get c2() {
							return current;
						},
					},
		},
	);
	await jobs.resume();
	saves.start();
	return {
		jobs,
		queue,
		saves,
		async close() {
			jobs.close();
			await saves.close();
			await db.close();
		},
	};
}

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	now = Date.parse(bundled.confirmedAt) + 1000;
	feeds = await loadStudioPricingFeeds(now, directory);
	posts = [];
	responseData = {};
	fileFields = {};
	downloads = 0;
	media = addC2PrefixSei(c2Hevc());
	current = qualification;
	auto = undefined;
	schemaOverride = undefined;
	duringPricing = undefined;
	removed = false;
	await providerStore(db).save("poyo", "offline-c2-key", now, false, 0);
	runtime = await open();
});
afterEach(async () => {
	await runtime.close();
	await rm(directory, { recursive: true, force: true });
});

async function review(input = draft) {
	const live = request(input);
	const result = await runtime.queue.review("owner", live);
	if (!("token" in result)) throw new Error(JSON.stringify(result));
	return { result, click: { ...live, token: result.token, acknowledgeD4: true } };
}

test("held and qualified defaults quote the actual selection and bind Review before the fixture POST", async () => {
	current = undefined;
	expect(await runtime.queue.review("owner", request())).toEqual({ error: "invalid" });
	const old = await review(ordinary);
	expect(old.result.quote).toMatchObject({ status: "known", perRequest: "252" });
	current = qualification;
	expect(await runtime.queue.submit("owner", old.click)).toMatchObject({ error: "stale" });
	const { result, click } = await review();
	expect(result).toMatchObject({
		quote: { status: "known", perRequest: "456" },
		requiresConsent: false,
		requiresAcknowledgement: true,
		blockers: [],
	});
	expect(result.preview).toEqual(buildDerivedVideoBody(qualified, draft));
	const wording = JSON.stringify(result.wording);
	for (const text of [
		"1080p",
		"16:9",
		"4 seconds",
		"audio off",
		"1,920 × 1,080",
		"HEVC Main 10",
		"BT.709",
		"AVC SDR",
		"30 seconds",
		"64 MiB",
		"play",
		"charge",
	])
		expect(wording).toContain(text);
	expect(JSON.stringify(result)).not.toContain(qualified.contract);
	for (const invalid of [
		{ ...click, acknowledgeD4: false },
		{ ...click, draft: { ...draft, prompt: "Another request" } },
	])
		expect(await runtime.queue.submit("owner", invalid)).toMatchObject({ error: "invalid" });
	expect(posts).toHaveLength(0);
	const sent = await runtime.queue.submit("owner", click);
	expect(sent).toHaveProperty("jobId");
	expect(posts).toEqual([JSON.stringify(buildDerivedVideoBody(qualified, draft))]);
	const [job] = await imageJobStore(db).list();
	expect(job.save_seconds).toBe(30);
	expect(JSON.stringify(job)).not.toContain(prompt);
	expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
		rowDigest: qualified.contract,
		c2: { profile: c2Profile, options: draft.options },
	});
});

for (const issue of ["missing", "stale", "incompatible"])
	test(`C2 asks for consent when pricing is ${issue}`, async () => {
		const previous = await review();
		if (issue === "missing") feeds = {};
		if (issue === "stale") now += pricingMaxAgeMs;
		if (issue === "incompatible" && feeds.poyoBasis)
			feeds = { ...feeds, poyoBasis: { ...feeds.poyoBasis, digests: {} } };
		expect(await runtime.queue.submit("owner", previous.click)).toMatchObject({ error: "stale" });
		const { result, click } = await review();
		expect(result).toMatchObject({ quote: { status: "unknown" }, requiresConsent: true });
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "invalid" });
		expect(posts).toHaveLength(0);
		expect(await runtime.queue.submit("owner", { ...click, acceptUnknown: true })).toHaveProperty(
			"jobId",
		);
		expect(posts).toHaveLength(1);
	});

test("a reviewed AVC contradiction admits only the literal body with ordinary D6", async () => {
	current = { ...qualification, contradiction };
	expect(await runtime.queue.review("owner", request())).toEqual({ error: "invalid" });
	const sample = { ...draft, prompt: "A red paper lantern sways gently in a quiet courtyard." };
	const { result, click } = await review(sample);
	expect(result.wording.save).toContain("H.264");
	expect(result.wording.routing).toContain("Only this exact request");
	expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
	const [job] = await imageJobStore(db).list();
	expect(JSON.parse(job.contract ?? "{}")).not.toHaveProperty("c2");
	expect(await finish(job.id)).toMatchObject({
		library: "unsupported",
		billing: { status: "reported", credits: "456" },
	});
	current = { ...current, pins: { ...pins, host: "a".repeat(64) } };
	expect(await runtime.queue.review("owner", request(sample))).toEqual({ error: "invalid" });
	expect(posts).toHaveLength(1);
});

async function claim() {
	const { click } = await review();
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	return { click, id: claimed.jobId };
}

async function finish(id: string) {
	now += 10000;
	await runtime.jobs.refresh(id);
	await runtime.saves.idle();
	return (await runtime.jobs.list()).find((job) => job.id === id);
}

test("a conflicting C2 status model pauses the job before delivery", async () => {
	const { id } = await claim();
	responseData = { model: "different-model" };
	await finish(id);
	expect((await imageJobStore(db).list())[0]?.pause_reason).toBe("unknown-status");
	expect(downloads).toBe(0);
});

test.each([
	{ format: "webm" },
	{ content_type: "video/webm" },
	{ format: null },
	{ content_type: null },
])("an invalid C2 file declaration %o retains billing without a download", async (fields) => {
	const { id } = await claim();
	fileFields = fields;
	expect(await finish(id)).toMatchObject({
		library: "unsupported",
		billing: { status: "reported", credits: "456" },
	});
	expect(downloads).toBe(0);
});

test.each([
	{ date: check.date, host: check.c2.pins.host, digest: check.admissionRowSha256 },
	{ date: december14.date, host: december14.host.sha256, digest: december14.admissionRowSha256 },
	{ date: december18.date, host: december18.host.sha256, digest: december18.admissionRowSha256 },
	{ date: december19.date, host: december19.host.sha256, digest: december19.admissionRowSha256 },
	{ date: december21.date, host: december21.host.sha256, digest: december21.admissionRowSha256 },
	{
		date: `${december21Examples.date} example prices`,
		host: december21Examples.host.sha256,
		digest: december21Examples.admissionRowSha256,
	},
])(
	"the Runware refresh stales unused $date Reviews but replays and saves claimed jobs after restart",
	async ({ host, digest }) => {
		current = {
			pins: { ...check.c2.pins, host },
			issuers: [{ digest, profile: c2Profile }],
		};
		const unused = await review();
		const { click, id } = await claim();
		const [job] = await imageJobStore(db).list();
		expect(JSON.parse(job.contract ?? "{}").rowDigest).toBe(digest);
		expect(posts).toHaveLength(1);
		await runtime.close();
		db = await openRuntimeInstallation(directory);
		runtime = await open(true);
		expect(await runtime.queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await finish(id)).toMatchObject({ library: "saved" });
		expect(await createGallery(db).get(id)).toMatchObject({
			codec: "hevc-main10",
			colour: "bt709",
		});
		expect(posts).toHaveLength(1);
	},
);

for (const change of ["re-pin", "contradiction", "row removal"])
	test(`a ${change} stales new claims while a prior job replays and saves after restart`, async () => {
		const unused = await review();
		const { click, id } = await claim();
		await runtime.close();
		if (change === "re-pin")
			current = { ...qualification, pins: { ...pins, maker: "c".repeat(64) } };
		if (change === "contradiction") current = { ...qualification, contradiction };
		if (change === "row removal") removed = true;
		db = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", unused.click)).toMatchObject({ error: "stale" });
		expect(await runtime.queue.review("owner", request())).toMatchObject({ error: "invalid" });
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(await finish(id)).toMatchObject({
			state: "completed",
			library: "saved",
			billing: { status: "reported", credits: "456" },
		});
		expect(await createGallery(db).list()).toMatchObject([
			{ jobId: id, codec: "hevc-main10", colour: "bt709" },
		]);
		await providerStore(db).remove("poyo");
		expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
	});

test("C2 allows ordinary AVC SDR under the original 30-second limit", async () => {
	media = h264Aac();
	const { id } = await claim();
	expect(await finish(id)).toMatchObject({ library: "saved" });
	const item = await createGallery(db).get(id);
	expect(item).toMatchObject({ available: true, mime: "video/mp4" });
	expect(item).not.toHaveProperty("codec");
	expect(item).not.toHaveProperty("colour");
});

test("losing C2 while Review reads prices issues no token", async () => {
	duringPricing = () => {
		current = undefined;
	};
	expect(await runtime.queue.review("owner", request())).toMatchObject({ error: "invalid" });
});

test("losing Auto calibration after the job insert rolls back even a fixed choice on that row", async () => {
	await runtime.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open(false, () => {
		current = fallback;
	});
	const { click } = await review();
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(posts).toBeEmpty();
	expect(await imageJobStore(db).list()).toBeEmpty();
});

test("C2 checks current evidence again inside first claim and requires the original credential", async () => {
	const { click } = await review();
	duringPricing = () => {
		current = undefined;
	};
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	duringPricing = undefined;
	current = qualification;
	await providerStore(db).remove("poyo");
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect((await review()).result.blockers.length).toBeGreaterThan(0);
	expect(posts).toHaveLength(0);
	expect(await imageJobStore(db).list()).toHaveLength(0);
});

test("the C2 seal authenticates the canonical body, accepted Review, job and historical allowance", async () => {
	const { id } = await claim();
	const [job] = await imageJobStore(db).list();
	const sign = await reviewSigner(db);
	const stored = JSON.parse(job.contract ?? "{}");
	const read = (changes: Partial<typeof job> & { binding?: string } = {}) =>
		contractC2Colour(sign, { ...job, ...changes }, issuers);
	expect(read()).toBe("bt709");
	expect(
		contractC2Colour(sign, job, [...issuers, { digest: "f".repeat(64), profile: c2Profile }]),
	).toBe("bt709");
	expect(contractC2Colour(sign, job)).toBe("bt709");
	expect(contractC2Colour(sign, job, [])).toBeUndefined();
	expect(
		contractC2Colour(sign, job, [{ digest: "e".repeat(64), profile: c2Profile }]),
	).toBeUndefined();
	for (const change of [
		{ id: crypto.randomUUID() },
		{ model: "seedance-2.5-flash" },
		{ provider: "toapis" as const },
		{ operation: "first-frame-to-video" },
		{ binding: "a".repeat(64) },
		{ save_seconds: 29 },
		{ revision: job.revision + 1 },
		{ contract: null },
		{ contract: "{" },
		{ contract: "null" },
	])
		expect(read(change)).toBeUndefined();
	for (const change of [
		{ adapter: "poyo-image-v1" },
		{ operationKey: { ...c2Key, route: "POST /another" } },
		{ rowDigest: "e".repeat(64) },
		{ revision: "another" },
		{ seal: null },
		{ c2: undefined },
		{ c2: { ...stored.c2, profile: "hlg" } },
		{ c2: { ...stored.c2, options: { ...draft.options, duration: 5 } } },
		{ c2: { ...stored.c2, request: "b".repeat(64) } },
	])
		expect(read({ contract: JSON.stringify({ ...stored, ...change }) })).toBeUndefined();

	now += 10000;
	const second = await review({ ...draft, prompt: "A different mountain" });
	const result = await runtime.queue.submit("owner", second.click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const other = await imageJobStore(db).get(result.jobId);
	if (!other?.contract) throw new Error("Missing second C2 contract.");
	expect(JSON.parse(other.contract).c2.request).not.toBe(stored.c2.request);
	await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=${other.contract} WHERE id=${id}`));
	expect(await finish(id)).toMatchObject({
		library: "unsupported",
		billing: { status: "reported", credits: "456" },
	});
	expect(await createGallery(db).list()).toHaveLength(0);
	expect(posts).toHaveLength(2);
});

test("production Queue seals the reviewed sample body and saves the observed SDR profile with no injected evidence", async () => {
	await runtime.close();
	db = await openRuntimeInstallation(directory);
	runtime = await open(true);
	const sample = createDerivedVideoDraft(qualified, check.request.body.input.prompt);
	const { click } = await review(sample);
	const result = await runtime.queue.submit("owner", click);
	if (!("jobId" in result)) throw Error("C2 claim failed.");
	const [job] = await imageJobStore(db).list();
	const sign = await reviewSigner(db);
	expect(posts).toEqual([JSON.stringify(buildDerivedVideoBody(qualified, sample))]);
	expect(JSON.parse(posts[0])).toEqual(check.request.body);
	expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
		rowDigest: qualified.contract,
		c2: {
			profile: c2Profile,
			options: sample.options,
			request: sign("c2-request-v1", job.id, canonicalJson(check.request.body)),
		},
	});
	expect(contractC2Colour(sign, job)).toBe("bt709");
	expect(await finish(job.id)).toMatchObject({
		library: "saved",
		billing: { status: "reported", credits: check.billedCredits },
	});
	expect(await createGallery(db).get(job.id)).toMatchObject({
		codec: "hevc-main10",
		colour: "bt709",
	});
	expect(await runtime.queue.submit("owner", click)).toEqual(result);
	expect(posts).toHaveLength(1);
});

for (const row of [held, qualified])
	test(`a 720p claim from the ${row === held ? "held" : "admitted"} row replays without a C2 allowance`, async () => {
		if (row === held) current = undefined;
		const { click } = await review(ordinary);
		const result = await runtime.queue.submit("owner", click);
		if (!("jobId" in result)) throw Error("Ordinary claim failed.");
		const [job] = await imageJobStore(db).list();
		expect(JSON.parse(job.contract ?? "{}")).toMatchObject({ rowDigest: row.contract });
		current = qualification;
		expect(await runtime.queue.submit("owner", click)).toEqual(result);
		expect(posts).toHaveLength(1);
		expect(contractC2Colour(await reviewSigner(db), job)).toBeUndefined();
		expect(await finish(job.id)).toMatchObject({ library: "unsupported" });
		expect(await createGallery(db).list()).toHaveLength(0);
	});

test.each([
	["480p", "112", "992 px per edge and 428,544 px"],
	["720p", "252", "1,470 px per edge and 927,408 px"],
])(
	"C2 Auto signs the inferred %s limits, price and D4 without a HEVC allowance",
	async (resolution, price, limits) => {
		current = fallback;
		const input = { ...draft, options: { ...draft.options, resolution, aspect_ratio: "auto" } };
		expect(await runtime.queue.review("owner", request(input))).toEqual({ error: "invalid" });
		current = qualification;
		const { result, click } = await review(input);
		expect(result.quote).toMatchObject({ status: "known", perRequest: price });
		expect(result.wording.framing).toContain(
			"Poyo.ai does not say how Auto picks the aspect ratio.",
		);
		expect(result.wording.framing).toContain("from the prompt");
		expect(result.wording.framing).toContain(limits);
		expect(result.wording.framing).toContain("BytePlus");
		expect(result.wording.framing).toContain("still charged");
		expect(result.wording.framing).not.toContain(" × ");
		expect(await runtime.queue.submit("owner", { ...click, acknowledgeD4: false })).toMatchObject({
			error: "invalid",
		});
		current = fallback;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		current = qualification;
		feeds = {};
		const unknown = await review(input);
		expect(unknown.result.requiresConsent).toBeTrue();
		expect(await runtime.queue.submit("owner", unknown.click)).toMatchObject({ error: "invalid" });
		expect(posts).toBeEmpty();
		const accepted = { ...unknown.click, acceptUnknown: true };
		const sent = await runtime.queue.submit("owner", accepted);
		expect(sent).toHaveProperty("jobId");
		expect(posts).toEqual([
			JSON.stringify({
				model: "seedance-2.5",
				input: { prompt, aspect_ratio: "auto", duration: 4, generate_audio: false, resolution },
			}),
		]);
		const [job] = await imageJobStore(db).list();
		expect(job.save_seconds).toBe(30);
		expect(contractC2Colour(await reviewSigner(db), job)).toBeUndefined();
		expect(job.video_terms).toContain(limits);
		removed = true;
		await providerStore(db).remove("poyo");
		expect(await runtime.queue.submit("owner", accepted)).toEqual(sent);
		expect(posts).toHaveLength(1);
	},
);

test("an expanded C2 claim still requires both exact input schemas", async () => {
	const input = {
		...draft,
		options: { ...draft.options, resolution: "720p", aspect_ratio: "auto" },
	};
	const { click } = await review(input);
	const original = derivedVideoRows.schemas(c2Key);
	if (!original?.rest) throw Error("Missing C2 schemas");
	for (const source of ["catalog", "rest"] as const) {
		const entry = original[source];
		if (!entry) throw Error("Missing C2 schema");
		for (const changed of [
			{ ...entry, sha256: "f".repeat(64) },
			{ ...entry, schema: { ...entry.schema, title: "Changed input" } },
		]) {
			schemaOverride = { ...original, [source]: changed };
			expect(await runtime.queue.review("owner", request(input))).toEqual({ error: "invalid" });
		}
	}
	schemaOverride = undefined;
	duringPricing = () => {
		schemaOverride = { ...original, rest: null };
	};
	expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(posts).toBeEmpty();
	expect(await imageJobStore(db).list()).toBeEmpty();
});

test("C2 refuses an expanded approval after fallback and keeps the original fixed choice", async () => {
	current = fallback;
	const original = await review();
	current = qualification;
	const candidate = await review();
	expect(candidate.result.wording).toEqual(original.result.wording);
	expect(candidate.result.preview).toEqual(original.result.preview);
	expect(candidate.result.quote).toEqual(original.result.quote);
	duringPricing = () => {
		current = fallback;
	};
	expect(await runtime.queue.submit("owner", candidate.click)).toMatchObject({ error: "stale" });
	expect(posts).toBeEmpty();
	expect(await runtime.queue.submit("owner", original.click)).toHaveProperty("jobId");
	const [job] = await imageJobStore(db).list();
	expect(JSON.parse(job.contract ?? "{}").rowDigest).toBe(fixed.contract);
	expect(contractC2Colour(await reviewSigner(db), job)).toBe("bt709");
	expect(posts).toEqual([
		JSON.stringify({
			model: "seedance-2.5",
			input: {
				prompt,
				aspect_ratio: "16:9",
				duration: 4,
				generate_audio: false,
				resolution: "1080p",
			},
		}),
	]);
});

test("an injected Auto row alone cannot authorize 1080p dispatch or Save in production", async () => {
	auto = c2AutoFixture();
	current = auto.qualification;
	const { click, id } = await claim();
	const [job] = await imageJobStore(db).list();
	expect(JSON.parse(job.contract ?? "{}").rowDigest).toBe(auto.qualified.contract);
	const sign = await reviewSigner(db);
	expect(contractC2Colour(sign, job, auto.qualification.issuers)).toBe("bt709");
	expect(contractC2Colour(sign, job)).toBeUndefined();
	expect(job.task_id).toBeNull();
	expect(posts).toBeEmpty();
	current = qualification;
	expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
	expect(posts).toBeEmpty();
});
