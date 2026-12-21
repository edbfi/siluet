import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundled from "../../../../../pricing/v1/toapis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { decodeToapisPricingFeed, toapisRateExpiryMs } from "../../../shared/pricing/toapis-feed";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
	resolveQueueVideo,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import { reviewSigner } from "./review-signature";
import type { VideoTarget } from "./video";

const model = "seedance-2-mini";
const key = {
	provider: "toapis",
	model,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
};
const draft = {
	model,
	operation: key.operation,
	prompt: "A pier at sunrise",
	options: { resolution: "720p", duration: 8, aspect_ratio: "16:9", generate_audio: true },
};
const request = { operationKey: key, draft, count: 1, retryLimit: 0, acceptUnknown: false };
const now = Date.parse("2026-12-05T12:00:00Z");
let directory: string;
let db: Installation;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
});
afterEach(async () => {
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function listModel(checkedAt = now) {
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${checkedAt},'succeeded',${JSON.stringify([model])})`),
	);
}
function service(dispatched: VideoTarget[], options: DerivedVideoOptions = {}) {
	return createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		async (_id, _credential, target) => {
			dispatched.push(target);
		},
		{ now: () => now, feeds: async () => ({}), ...options },
	);
}
function parse(token?: string) {
	const input = parseDerivedVideoRequest(
		token ? { ...request, token, acceptUnknown: true } : request,
		token ? "submit" : "review",
	);
	if (!input) throw new Error("The catalog video parser refused the exact ToAPIs operation.");
	return input;
}

test("an unknown provider cannot resolve a ToAPIs route even with a matching row", () => {
	const live = parse();
	const row = derivedVideoRows.row(live.key);
	if (!row) throw new Error("Missing Mini contract.");
	const key = { ...live.key, provider: "unknown" as never };
	expect(
		resolveQueueVideo({ ...live, key }, { ...derivedVideoRows, row: () => ({ ...row, key }) }),
	).toBeNull();
});

test("a ToAPIs catalog Review uses the exact video inventory and rechecks it in the claim", async () => {
	const dispatched: VideoTarget[] = [];
	const queue = await service(dispatched);
	const blocked = await queue.review("owner", parse());
	if (!("token" in blocked)) throw new Error("Missing blocked Review.");
	expect(blocked.blockers.length).toBeGreaterThan(0);
	await listModel();
	const offered = await queue.review("owner", parse());
	if (!("token" in offered)) throw new Error("Missing listed Review.");
	expect(offered.blockers).toEqual([]);
	const live = parse();
	const resolved = resolveQueueVideo(live, derivedVideoRows);
	if (!resolved) throw new Error("Missing Mini contract.");
	const sign = await reviewSigner(db);
	const terms = sign(
		"derived-video-terms-v1",
		{ revision: 1, state: "listed", checkedAt: now, basis: "snapshot" },
		offered.quote,
		offered.requiresConsent,
		resolved.body,
		resolved.row.contract,
		resolved.row.save,
		offered.wording,
		offered.blockers,
	);
	const id = crypto.randomUUID();
	const signed = sign("derived-video-review-v1", id, terms, "owner", live.key, live.draft, 1, 0);
	expect(await queue.submit("owner", parse([id, terms, signed].join(".")))).toMatchObject({
		error: "stale",
	});
	await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
	expect(await queue.submit("owner", parse(offered.token))).toMatchObject({ error: "stale" });
	expect(dispatched).toEqual([]);
});

test("Mini still needs a fresh Review if the advertised unit rate expires during a feed read", async () => {
	const toapis = decodeToapisPricingFeed(bundled);
	if (!toapis) throw new Error("Missing bundled pricing");
	const expiry = toapisRateExpiryMs(toapis, model);
	let time = expiry - 1;
	await listModel(time);
	let submitting = false;
	const dispatched: VideoTarget[] = [];
	const queue = await service(dispatched, {
		now: () => time,
		feeds: async () => {
			if (submitting) time = expiry;
			return { toapis };
		},
	});
	const accepted = await queue.review("owner", parse());
	if (!("token" in accepted)) throw new Error("Missing first Review.");
	const claimed = await queue.submit("owner", parse(accepted.token));
	expect(claimed).toHaveProperty("jobId");
	const review = await queue.review("owner", parse());
	if (!("token" in review)) throw new Error("Missing Mini Review.");
	expect(review).toMatchObject({
		blockers: [],
		requiresConsent: true,
		quote: { status: "unknown", advertisedUnitRate: { expiresAt: new Date(expiry).toISOString() } },
	});
	submitting = true;
	expect(await queue.submit("owner", parse(review.token))).toMatchObject({
		error: "stale",
		review: {
			quote: { status: "unknown", reason: "expired-feed" },
			requiresConsent: true,
			acceptUnknown: false,
		},
	});
	expect(await queue.submit("owner", parse(accepted.token))).toEqual(claimed);
	expect(dispatched).toHaveLength(1);
});

test("a claimed Mini Review replays after restart and key removal without a second dispatch", async () => {
	await listModel();
	const dispatched: VideoTarget[] = [];
	const queue = await service(dispatched);
	const review = await queue.review("owner", parse());
	if (!("token" in review)) throw new Error("Missing Mini Review.");
	expect(review.blockers).toEqual([]);
	expect(review.requiresConsent).toBe(true);
	expect(review.wording.samePath).toContain(
		"Standard Seedance 2 Mini is the verified ToAPIs representative for optional seed and watermark on text-to-video.",
	);
	expect(review.wording.routing).toContain("Its availability and price are unknown.");
	expect(review.preview).toHaveProperty(
		"client_business_id",
		"[Siluet assigns a correlation ID at Queue]",
	);
	expect(review.wording.d4.join(" ")).toContain("eligible accounts and regions");
	const click = parse(review.token);
	expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Valid, consented Review was refused.");
	expect(dispatched).toHaveLength(1);
	const saved = await db.use((c) =>
		c.get<{ business_id: string; contract: string; save_seconds: number }>(
			sql`SELECT business_id,contract,save_seconds FROM image_job WHERE id=${result.jobId}`,
		),
	);
	if (!saved) throw new Error("Missing durable Mini claim.");
	expect(saved.business_id).toMatch(/^siluet-/);
	expect(saved.save_seconds).toBe(15);
	expect(JSON.parse(saved.contract)).toMatchObject({
		operationKey: key,
		adapter: "toapis-video-v1",
	});
	expect(saved.contract).not.toContain(draft.prompt);
	expect(dispatched[0]).toMatchObject({
		provider: "toapis",
		business: saved.business_id,
		body: {
			model,
			prompt: draft.prompt,
			...draft.options,
			disable_nsfw: false,
			return_last_frame: false,
		},
	});
	expect(dispatched[0].body).not.toHaveProperty("input");
	expect(dispatched[0].body).not.toHaveProperty("client_business_id");
	expect(dispatched[0].body).not.toHaveProperty("enable_safety_checker");
	expect(dispatched[0].body).not.toHaveProperty("output_format");
	await db.close();
	db = await openInstallation(directory);
	await providerStore(db).remove("toapis");
	const reopened = await service(dispatched);
	expect(await reopened.submit("owner", click)).toEqual(result);
	expect(dispatched).toHaveLength(1);
});

test("only the exact Mini text contract can review and only its reviewed options reach the body", async () => {
	const dispatched: VideoTarget[] = [];
	const queue = await service(dispatched);
	expect(
		parseDerivedVideoRequest({
			...request,
			operationKey: { ...key, route: "POST /v1/images/generations" },
		}),
	).toBeNull();
	expect(
		parseDerivedVideoRequest({ ...request, draft: { ...draft, model: "seedance-2-mini-global" } }),
	).toBeNull();
	for (const [model, options] of [
		["seedance-2-mini-global", draft.options],
		[draft.model, { ...draft.options, client_business_id: "injected" }],
		[draft.model, { ...draft.options, resolution: "1080p" }],
	] as const) {
		const parsed = parseDerivedVideoRequest({
			...request,
			operationKey: { ...key, model },
			draft: { ...draft, model, options },
		});
		if (!parsed) throw new Error("The parser should leave exact row validation to Review.");
		expect(await queue.review("owner", parsed)).toEqual({ error: "invalid" });
	}
	expect(dispatched).toEqual([]);
});

const operationKey = { ...key, operation: "video-reference-to-video" };
const videoReferences = [
	"http://first.example.com/a.mp4?sig=one#start",
	"https://second.example.com/b.mov?sig=two#middle",
	"https://third.example.com/c.mp4?sig=three#end",
];

test("the Mini video reference parser admits one to three ordered URL slots on its exact key", () => {
	const payload = (references: unknown) => ({
		...request,
		operationKey,
		draft: { ...draft, operation: operationKey.operation, references },
	});
	for (const count of [1, 2, 3]) {
		const references = videoReferences.slice(0, count);
		expect(parseDerivedVideoRequest(payload(references))?.draft.references).toEqual(references);
	}
	for (const references of [
		[],
		[...videoReferences, videoReferences[0]],
		Array(2),
		[videoReferences[0], { url: videoReferences[1] }],
	]) {
		expect(parseDerivedVideoRequest(payload(references))).toBeNull();
	}
	expect(
		parseDerivedVideoRequest({
			...payload(videoReferences),
			operationKey: key,
			draft: { ...draft, references: videoReferences },
		}),
	).toBeNull();
});

test("Mini web search requires the signed disclosure, current guide and fresh inventory", async () => {
	await listModel();
	const sent: VideoTarget[] = [];
	const rows = { ...derivedVideoRows };
	let withdraw = false;
	const queue = await service(sent, {
		rows,
		feeds: async () => {
			if (withdraw) rows.row = () => undefined;
			return {};
		},
	});
	const live = parse();
	live.draft.options.tools = "web_search";
	const offered = await queue.review("owner", live);
	if (!("token" in offered)) throw Error("Missing search Review");
	const click = { ...live, token: offered.token, acceptUnknown: true };
	const changed = await service(sent, {
		wording: (row, input) => {
			const wording = derivedVideoWording(row, input);
			return {
				...wording,
				scalarOptions: wording.scalarOptions?.filter((line) => !line.includes("external queries")),
			};
		},
	});
	expect(await changed.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { acceptUnknown: false },
	});
	withdraw = true;
	expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
	rows.row = derivedVideoRows.row;
	expect(await queue.review("owner", live)).toEqual({ error: "invalid" });
	withdraw = false;
	rows.row = derivedVideoRows.row;
	await db.use((c) => c.run(sql`UPDATE provider_inventory SET models='[]' WHERE scope='video'`));
	expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(sent).toEqual([]);
});

test("Mini web search never authorizes a frame or reference submission", async () => {
	await listModel();
	const sent: VideoTarget[] = [];
	const queue = await service(sent);
	const url = "https://example.org/still.jpg";
	for (const [operation, media] of [
		["first-frame-to-video", { frames: [url] }],
		["image-reference-to-video", { references: [url] }],
	] as const) {
		const input = parseDerivedVideoRequest({
			...request,
			operationKey: { ...key, operation },
			draft: { ...draft, operation, ...media, options: { ...draft.options, tools: "web_search" } },
		});
		if (!input) throw Error("Expected scalar options to reach Queue validation.");
		expect(await queue.review("owner", input)).toEqual({ error: "invalid" });
	}
	expect(sent).toEqual([]);
});
