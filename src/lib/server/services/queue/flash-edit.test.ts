import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { toapisFeed, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { flashEditOperation } from "../../../shared/media-catalog/registry";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { parseVideo } from "../../../shared/video-studio/request";
import { openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { flashEditAdmission, flashEditReviewEvidence } from "../../providers/toapis/flash-edit";
import { createVideoAccess } from "../providers/video-access";
import { contractReader, contractRecovery } from "./contract";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";
import { createVideoQueue, type VideoTarget } from "./video";

const source = "https://source.example.com/private/take.mp4?sig=flash-fixture#t=2";
const key = flashEditOperation.key;
const draft = {
	prompt: "Turn the afternoon into a blue-hour dusk.",
	resolution: "720p",
	generate_audio: true,
	frames: [{ role: "reference_video", url: source }],
};
function input(override: Record<string, unknown> = {}) {
	const value = parseVideo({
		operationKey: key,
		draft,
		count: 1,
		retryLimit: 0,
		acceptTerms: true,
		acceptUnknown: true,
		...override,
	});
	if (!value) throw new Error("Invalid Flash request fixture");
	return value;
}

let directory: string;
let db: Awaited<ReturnType<typeof openInstallation>>;
let now: number;
beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	now = Date.parse("2026-12-11T00:00:00Z");
});
afterEach(async () => {
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function fixture(qualified: boolean, feeds: PricingFeeds = {}) {
	const store = providerStore(db);
	await store.save("toapis", "fixture-key", now, false, 0);
	async function list(...models: string[]) {
		await db.use((c) =>
			c.run(sql`INSERT OR REPLACE INTO provider_inventory VALUES
				('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify(models)})`),
		);
	}
	await list(key.model);
	const sent: VideoTarget[] = [];
	const admission = { ...flashEditAdmission, qualified };
	const create = () =>
		createVideoQueue(
			db,
			createVideoAccess(db, providerStore(db)),
			async (_id, _key, target) => {
				sent.push(target);
			},
			async () => feeds,
			() => now,
			undefined,
			undefined,
			() => admission,
		);
	return { queue: await create(), store, sent, admission, list, create };
}

test("Flash production hold, exact list and both separate acceptances gate a new claim", async () => {
	const fixtureState = await fixture(false);
	const { queue, sent, admission, list } = fixtureState;
	const review = await queue.review("owner", input());
	expect(review.blockers).toContain(
		"Queue requires current reviewed Flash edit evidence and offline qualification.",
	);
	expect(review).toHaveProperty("terms");
	expect(review).toHaveProperty("acceptance");
	expect(await queue.submit("owner", input({ token: review.token }))).toMatchObject({
		error: "stale",
	});
	admission.qualified = true;
	await list("seedance-2-5", "seedance-2-5-flash-global");
	const absent = await queue.review("owner", input());
	expect(absent.access?.state).toBe("absent");
	expect(await queue.submit("owner", input({ token: absent.token }))).toMatchObject({
		error: "stale",
	});
	await list(key.model);
	const listed = await queue.review("owner", input());
	expect(listed.access?.state).toBe("listed");
	expect(listed.blockers).toEqual([]);
	for (const consent of ["acceptTerms", "acceptUnknown"] as const)
		expect(await queue.submit("owner", input({ token: listed.token, [consent]: false }))).toEqual({
			error: "invalid",
		});
	now += inventoryFreshMs;
	expect(await queue.submit("owner", input({ token: listed.token }))).toMatchObject({
		error: "stale",
	});
	expect(sent).toEqual([]);
});

test("changing the source URL or either count pin invalidates an unused Review, and the original Flash job replays", async () => {
	const { queue, create, sent, admission } = await fixture(true);
	const first = await queue.review("owner", input());
	for (const url of [source.replace("flash-fixture", "modified"), source.replace("#t=2", "#t=3")]) {
		const changed = input({
			token: first.token,
			draft: { ...draft, frames: [{ ...draft.frames[0], url }] },
		});
		expect(await queue.submit("owner", changed)).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);
	}
	const changedPins = {
		page: "0c09093c8d22bb895e06a7a73de17c4d56983785c2cefbd1ed9c8ede4da61b55",
		statusGuide: "f".repeat(64),
	};
	for (const part of ["page", "statusGuide"] as const) {
		admission[part] = changedPins[part];
		expect(await queue.submit("owner", input({ token: first.token }))).toMatchObject({
			error: "stale",
			review: { disclosures: [] },
		});
		expect(sent).toEqual([]);
		admission[part] = flashEditReviewEvidence[part];
	}
	const unused = await queue.review("owner", input());
	const claimed = await queue.submit("owner", input({ token: first.token }));
	expect(claimed).toEqual({ jobId: first.token.split(".")[0] });
	expect(sent).toEqual([
		{ provider: "toapis", body: input().body, business: expect.stringMatching(/^siluet-/) },
	]);
	const job = await db.use((c) =>
		c.get<{ contract: string; save_seconds: number }>(
			sql`SELECT contract, save_seconds FROM image_job`,
		),
	);
	expect(job?.save_seconds).toBe(15);
	expect(contractRecovery(job?.contract ?? null)).toMatchObject({
		mode: "business-id",
		flashEdit: true,
	});
	if (!job) throw new Error("Missing stored Flash claim");
	const storedKey = { model: key.model, operation: key.operation };
	expect(contractReader(job.contract, "video", "toapis", storedKey)).toBe("current");
	expect(
		contractReader(job.contract, "video", "toapis", { ...storedKey, operation: "text-to-video" }),
	).toBe("held");
	for (const change of [
		{ revision: "ordinary-toapis-video" },
		{ operationKey: { ...key, unreviewed: true } },
		{ recovery: "uncorrelated", submitObjects: ["generation.task"] },
	]) {
		const altered = JSON.stringify({ ...JSON.parse(job.contract), ...change });
		expect(contractReader(altered, "video", "toapis", storedKey)).toBe("held");
	}
	expect(JSON.stringify(job)).not.toContain("source.example.com");

	await db.close();
	db = await openInstallation(directory);
	admission.page = changedPins.page;
	admission.statusGuide = changedPins.statusGuide;
	admission.qualified = false;
	const restarted = await create();
	expect(await restarted.submit("owner", input({ token: unused.token }))).toMatchObject({
		error: "stale",
	});
	expect(await restarted.submit("owner", input({ token: first.token }))).toEqual(claimed);
	expect(sent).toHaveLength(1);
});

test("a fresh exact Flash unit rate leaves consent required and its expiry makes the Review stale", async () => {
	const observedAt = `${new Date(now - 30 * 86_400_000 + 1000).toISOString().slice(0, 19)}Z`;
	const feed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			observedAt,
			models: {
				...toapisSnapshot.models,
				[key.model]: { ...toapisSnapshot.models["seedance-2-5"], source: key.model },
			},
			rates: [
				...toapisSnapshot.rates,
				{ model: key.model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.25" },
			],
		}),
	);
	if (!feed) throw new Error("Invalid Flash test feed");
	const { queue, sent } = await fixture(true, { toapis: feed });
	const review = await queue.review("owner", input());
	expect(review.quote).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { usd: "3.25" },
	});
	expect(await queue.submit("owner", input({ token: review.token, acceptUnknown: false }))).toEqual(
		{ error: "invalid" },
	);
	now += 1000;
	expect(await queue.submit("owner", input({ token: review.token }))).toMatchObject({
		error: "stale",
		review: { quote: { status: "unknown", reason: "expired-feed" } },
	});
	expect(sent).toEqual([]);
});

test("rotating the listed credential stales an unused Flash Review", async () => {
	const { queue, store, sent } = await fixture(true);
	const review = await queue.review("owner", input());
	expect(review.blockers).toEqual([]);
	expect(await store.save("toapis", "fixture-key-rotated", now, false, 1)).toBe(true);
	expect(await queue.submit("owner", input({ token: review.token }))).toMatchObject({
		error: "stale",
		review: { access: { state: "unchecked" } },
	});
	expect(sent).toEqual([]);
});

test("pricing guide drift withdraws fresh Flash edit terms and preserves a claimed replay", async () => {
	const { queue, create, sent, admission } = await fixture(true);
	const textKey = { ...key, operation: "text-to-video" };
	const text = parseDerivedVideoRequest({
		operationKey: textKey,
		draft: {
			model: key.model,
			operation: textKey.operation,
			prompt: draft.prompt,
			options: {
				duration: 5,
				resolution: "720p",
				aspect_ratio: "16:9",
				generate_audio: true,
				watermark: false,
			},
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: true,
	});
	if (!text) throw new Error("Invalid Flash text fixture");
	const reviewText = async () => {
		const textQueue = await createDerivedVideoQueue(
			db,
			createVideoAccess(db, providerStore(db)),
			async (_id, _key, target) => {
				sent.push(target);
			},
			{ now: () => now, feeds: async () => ({}) },
		);
		const review = await textQueue.review("owner", text);
		if (!("token" in review)) throw new Error("Flash text Review unavailable");
		return review;
	};
	const originalText = await reviewText();
	expect(originalText.blockers).toEqual([]);
	const claimed = await queue.review("owner", input());
	const claimedResult = await queue.submit("owner", input({ token: claimed.token }));
	expect(claimedResult).toEqual({ jobId: claimed.token.split(".")[0] });
	const unused = await queue.review("owner", input());
	expect(unused.disclosures.join(" ")).toContain("applicable source duration and a 10% buffer");
	expect(unused).toHaveProperty("evidence");
	await db.close();
	db = await openInstallation(directory);

	admission.pricingGuide = "f".repeat(64);
	const restarted = await create();
	const fresh = await restarted.review("owner", input());
	const stale = await restarted.submit("owner", input({ token: unused.token }));
	const blocked = await restarted.submit("owner", input({ token: fresh.token }));
	expect(stale).toMatchObject({ error: "stale" });
	expect(blocked).toMatchObject({ error: "stale" });
	for (const review of [
		fresh,
		"review" in stale ? stale.review : null,
		"review" in blocked ? blocked.review : null,
	]) {
		expect(review).toMatchObject({
			blockers: ["Review needs the current ToAPIs Seedance pricing evidence."],
			disclosures: [],
		});
		for (const field of ["evidence", "terms", "acceptance"])
			expect(review).not.toHaveProperty(field);
	}
	expect(await restarted.submit("owner", input({ token: claimed.token }))).toEqual(claimedResult);
	const freshText = await reviewText();
	expect(freshText.token.split(".")[1]).toBe(originalText.token.split(".")[1]);
	expect(freshText.wording).toEqual(originalText.wording);
	expect(sent).toHaveLength(1);
});

test("a case variant uses the same canonical Flash Review signature and wire terms", async () => {
	const { queue, sent } = await fixture(true);
	const review = await queue.review("owner", input({ draft: { ...draft, resolution: "720P" } }));
	expect(review.preview).toMatchObject({ resolution: "720p" });
	expect(await queue.submit("owner", input({ token: review.token }))).toEqual({
		jobId: review.token.split(".")[0],
	});
	expect(sent).toEqual([
		{ provider: "toapis", body: input().body, business: expect.stringMatching(/^siluet-/) },
	]);
});
