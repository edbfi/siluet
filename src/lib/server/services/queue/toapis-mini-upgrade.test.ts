import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import {
	claimedMiniClient,
	unclaimedMiniClient,
} from "../../../../../tests/fixtures/toapis-mini-upgrade-client";
import { decodePricingFeeds } from "../../../shared/pricing/feeds";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import type { VideoTarget } from "./video";

const owner = "old-mini-fixture-owner";
const credential = "synthetic-mini-video-credential";
const now = Date.parse("2026-12-06T12:00:00Z");
const observedAt = "2026-12-05T12:00:00Z";
const model = "seedance-2-mini";
const pageAge = toapisSnapshot.conversion;
// The capture used one rate per model. The feed decoder also requires the two shipped models.
const pricing = decodePricingFeeds(
	toapisFeed({
		provider: "toapis",
		observedAt,
		creditsPerUsd: "200",
		conversion: pageAge,
		models: {
			"doubao-seedream-5-5": {
				...toapisSnapshot.models["doubao-seedream-5-5"],
				references: { covered: 0 },
			},
			"seedance-2-5": toapisSnapshot.models["seedance-2-5"],
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		gaps: {},
		rates: [
			{ model: "doubao-seedream-5-5", tier: { resolution: "1K" }, usd: "0.01" },
			{ model: "seedance-2-5", tier: { resolution: "720p", has_video_input: "true" }, usd: "2" },
			{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "1.12345" },
		],
	}),
);
const oldQuote = {
	status: "unknown",
	reason: "token-usage-unknown",
	maxAttempts: 1,
	advertisedUnitRate: {
		unit: "million-total-tokens",
		usd: "1.12345",
		approximateCredits: "224.69",
		sourceDate: observedAt,
		source: {
			url: "https://toapis.com/model-guide/seedance-2-mini",
			scope: "public-advertised",
			region: "global-site",
			tier: null,
			publishedAt: null,
			cacheAgeSeconds: null,
		},
		creditsPerUsd: "200",
		conversionSourceUrl: "https://toapis.com/pricing",
		conversionCacheAgeSeconds: null,
		expiresAt: "2027-01-04T12:00:00.000Z",
	},
};

// Captured from the old build after acknowledgement. No draft or link is stored in this row.
const oldJob = {
	id: "49f2f193-6025-4db4-bf44-e85a394c8165",
	binding: "fac49e3b6265c6e8909f8e764f5ae7ba15e77ab1e6bdbe2c2906617a3930fa25",
	businessId: "siluet-49f2f193-6025-4db4-bf44-e85a394c8165",
	taskId: "task_synthetic_mini_replay",
	contract: {
		v: 1,
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-reference-to-video",
		},
		revision: "e7b6367ad6160c40da12209ff64bbfe8966defd653b04507e5e8938857a19c54",
		rowDigest: "5873e6b835e414e0269a057122ac2d0a9d7ab80500cd1e005bf2e270fc82dc4a",
		adapter: "toapis-video-v1",
		statusRoute: "GET /v1/videos/generations/{task_id}",
		result: { envelope: "toapis-video-v1", responseModel: model },
		formats: { sent: null, expected: "video/mp4" },
		references: 1,
	},
};

let directory: string;
let db: Installation;
let dispatched: VideoTarget[];
beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	dispatched = [];
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use(async (c) => {
		await c.run(sql`UPDATE image_review_key SET secret=${"56".repeat(32)} WHERE singleton=1`);
		await c.run(sql`INSERT INTO provider_inventory VALUES
			('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([model])})`);
	});
});
afterEach(async () => {
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

function queue(rows = derivedVideoRows) {
	return createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		async (_id, _credential, target) => {
			dispatched.push(target);
		},
		{ rows, now: () => now, feeds: async () => pricing },
	);
}

function parseClick(client: typeof claimedMiniClient) {
	const click = parseDerivedVideoRequest(client, "submit");
	if (!click) throw new Error("The Mini Queue parser refused an original client request.");
	return click;
}

test("a claimed one-link Mini Review replays after restart without the credential or catalog row", async () => {
	await db.use((c) =>
		c.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,
			state,created_at,poll_deadline,business_id,save_seconds,contract,submission_recorded_at,
			task_id,video_poll_deadline,next_read_at)
		VALUES(${oldJob.id},${oldJob.binding},'toapis',1,${model},'video-reference-to-video',
			${JSON.stringify(oldQuote)},1,'waiting',${now},${now + 300_000},${oldJob.businessId},15,
			${JSON.stringify(oldJob.contract)},${now},${oldJob.taskId},${now + 600_000},${now + 5_000})`),
	);
	await providerStore(db).remove("toapis");
	await db.close();
	db = await openInstallation(directory);
	const store = providerStore(db);
	expect(await store.credential("toapis", 1, "toapis-video")).toBeNull();
	let providerCalls = 0;
	const jobs = createJobTracking(db, store, {
		now: () => now,
		scheduleRead: () => () => {},
		fetch: async () => {
			providerCalls++;
			throw new Error("The stored job should not reach the provider.");
		},
	});
	try {
		await jobs.resume();
		expect(await jobs.list()).toMatchObject([{ id: oldJob.id, references: ["Video reference"] }]);
		const withoutRows = await queue({ row: () => undefined, schemas: () => undefined });
		expect(await withoutRows.submit(owner, parseClick(claimedMiniClient))).toEqual({
			jobId: oldJob.id,
		});
		expect(dispatched).toEqual([]);
		expect(providerCalls).toBe(0);
	} finally {
		await jobs.close();
	}
});

test("an unclaimed one-link Mini Review requires the updated terms and renewed consent", async () => {
	const current = await queue();
	const click = parseClick(unclaimedMiniClient);
	// The exact signed request was accepted in a separate installation on the old build with
	// this owner, credential revision, clock, access evidence and pricing feed.
	const stale = await current.submit(owner, click);
	expect(stale).toMatchObject({ error: "stale" });
	expect(dispatched).toEqual([]);
	expect(await db.use((c) => c.all(sql`SELECT id FROM image_job`))).toEqual([]);
	if (!("review" in stale) || !("token" in stale.review))
		throw new Error("The old Review should return the updated terms.");
	const { review } = stale;
	expect(review).toMatchObject({
		quote: oldQuote,
		access: {
			state: "listed",
			text: "ToAPIs listed seedance-2-mini for this key at 2026-12-06 12:00:00 UTC.",
		},
		acceptUnknown: false,
		requiresConsent: true,
		blockers: [],
	});
	expect(review.token.split(".")[1]).not.toBe(unclaimedMiniClient.token.split(".")[1]);
	expect(derivedVideoRows.row(click.key)?.contract).not.toBe(oldJob.contract.rowDigest);
	const fresh = parseClick({ ...unclaimedMiniClient, token: review.token, acceptUnknown: false });
	expect(await current.submit(owner, fresh)).toEqual({ error: "invalid" });
	expect(dispatched).toEqual([]);
	expect(await current.submit(owner, { ...fresh, acceptUnknown: true })).toEqual({
		jobId: review.token.split(".")[0],
	});
	expect(dispatched).toHaveLength(1);
});
