import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledPoyoFeed from "../../../../../pricing/v1/poyo.json";
import h3Feed from "../../../../../tests/fixtures/h3-rate.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { POST as queueVideo } from "../../../../routes/video/queue/+server";
import { POST as reviewVideo } from "../../../../routes/video/review/+server";
import { h3MaxOperation } from "../../../shared/media-catalog/registry";
import { decodePricingFeeds, type PricingFeeds } from "../../../shared/pricing/feeds";
import { parseVideo } from "../../../shared/video-studio/request";
import { imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import type { CheckFetch } from "../../providers/connection-check";
import { reviewManualTerms } from "../../providers/poyo/review-manuals";
import { createJobTracking } from "../jobs/tracking";
import {
	createVideoAccess,
	type PoyoVideoAccess,
	poyoAccessQuery,
} from "../providers/video-access";
import { contractReader } from "./contract";
import { reviewSigner } from "./review-signature";
import { createVideoQueue } from "./video";

let directory: string;
let db: Installation;
let now: number;
let jobs: ReturnType<typeof createJobTracking> | undefined;
const task = "h3_task";
const clip = "https://media.example.org/h3.mp4";

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	now = Date.parse("2026-11-22T00:00:00Z");
});
afterEach(async () => {
	jobs?.close();
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

function videoRequest(duration = 5, resolution = "768p", aspect_ratio = "16:9") {
	return {
		operationKey: h3MaxOperation.key,
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
		draft: { prompt: "A blue wheel turns", duration, resolution, aspect_ratio },
	};
}

function request(duration = 5, resolution = "768p", aspect_ratio = "16:9") {
	const parsed = parseVideo(videoRequest(duration, resolution, aspect_ratio));
	if (!parsed) throw new Error("Invalid H3 fixture.");
	return parsed;
}

type Calls = { posts: number; balances: number; reads: number; urls: string[] };

/** A Poyo-only studio: tracking, access and Video Queue over one installation. */
async function studio(fetch: CheckFetch, { feeds = async (): Promise<PricingFeeds> => ({}) } = {}) {
	const store = providerStore(db);
	const access = createVideoAccess(db, store);
	jobs = createJobTracking(db, store, { fetch, now: () => now, random: () => 0 });
	const tracker = jobs;
	const queue = await createVideoQueue(db, access, tracker.dispatchVideo, feeds, () => now);
	return { store, queue, jobs: tracker };
}

function poyo(calls: Calls, submit: () => Response | Promise<Response>, status?: () => Response) {
	return (async (url: string, init: RequestInit) => {
		calls.urls.push(url);
		if (url.endsWith("/api/user/balance")) {
			calls.balances++;
			return Response.json({ code: 200, data: { credits_amount: 100 - calls.posts } });
		}
		if (init.method === "POST") {
			calls.posts++;
			return submit();
		}
		calls.reads++;
		return (
			status?.() ??
			Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					credits_amount: 80,
					files: [{ file_type: "video", file_url: clip }],
				},
			})
		);
	}) as CheckFetch;
}
const calls = (): Calls => ({ posts: 0, balances: 0, reads: 0, urls: [] });
const accepted = () => Response.json({ code: 200, data: { task_id: task } });

async function reviewAndClick(
	queue: Awaited<ReturnType<typeof studio>>["queue"],
	input = request(),
) {
	const review = await queue.review("owner", input);
	return { review, click: { ...input, token: review.token, acceptTerms: true } };
}

test("replay after restart sends one POST", async () => {
	const seen = calls();
	const first = await studio(
		poyo(seen, () => {
			throw new Error("lost acknowledgement");
		}),
	);
	await first.store.save("poyo", "balance-only", now, false, 0);
	const { review, click } = await reviewAndClick(first.queue);
	expect(review.blockers).toEqual([]);
	expect(review.quote).toMatchObject({ status: "unknown" });
	const result = await first.queue.submit("owner", click);
	expect(result).toHaveProperty("jobId");
	expect(seen.posts).toBe(1);
	expect(await first.jobs.list()).toMatchObject([
		{ provider: "poyo", model: "h3-max", state: "unknown", canLookup: false },
	]);

	jobs?.close();
	await db.close();
	db = await openInstallation(directory);
	// After restart and feed expiry, the claimed Review still replays.
	now += 31 * 86_400_000;
	const restarted = await studio(poyo(seen, accepted));
	await restarted.jobs.resume();
	expect(await restarted.queue.submit("owner", click)).toEqual(result);
	await restarted.store.save("poyo", "replacement", now, false, 1);
	expect(await restarted.queue.submit("owner", click)).toEqual(result);
	expect(seen.posts).toBe(1);
	expect(seen.urls.every((url) => url.startsWith("https://api.poyo.ai/"))).toBe(true);
	expect((await imageJobStore(db).list())[0]).toMatchObject({
		provider: "poyo",
		business_id: null,
		video_poll_deadline: null,
		operation: "text-to-video",
	});
});

test("the H3 Max Queue route rejects an unused Review from before the manual re-pin and replays a claimed one", async () => {
	const seen = calls();
	const { store, queue } = await studio(poyo(seen, accepted));
	await store.save("poyo", "balance-only", now, false, 0);
	const post = <Event>(
		handler: (event: Event) => Response | Promise<Response>,
		path: string,
		body: object,
	) =>
		handler({
			request: new Request(`http://studio.test/video/${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: { owner: "owner", studio: { videoQueue: queue } },
		} as unknown as Event);
	const payload = videoRequest();
	const input = request();
	const reviewed = await post(reviewVideo, "review", payload);
	expect(reviewed.status).toBe(200);
	const review = (await reviewed.json()) as Awaited<ReturnType<typeof queue.review>>;
	if ("error" in review) throw new Error(review.error);
	expect(review.blockers).toEqual([]);
	const record = await db.use((database) => database.get<PoyoVideoAccess>(poyoAccessQuery));
	if (!record) throw new Error("Missing Poyo.ai access fixture.");
	const sign = await reviewSigner(db);
	// Reviews before the re-pin signed these terms without the manual evidence digest.
	const oldTerms = sign(
		"video-terms-v1",
		record.revision,
		record.state,
		record.checked_at,
		review.quote,
		review.disclosures,
		[],
		input.operation.save,
	);
	const oldReview = (id: string) => {
		const signature = sign(
			"video-review-v1",
			id,
			oldTerms,
			"owner",
			input.operation.key,
			input.body,
			1,
			0,
		);
		return { token: [id, oldTerms, signature].join("."), signature };
	};
	const submit = (token: string) =>
		post(queueVideo, "queue", { ...payload, token, acceptTerms: true });

	const waiting = oldReview(crypto.randomUUID());
	const stale = await submit(waiting.token);
	expect(stale.status).toBe(409);
	const refreshed = (await stale.json()) as { error: string; review: typeof review };
	expect(refreshed).toMatchObject({
		error: "stale",
		review: { quote: review.quote, disclosures: review.disclosures },
	});
	expect(await imageJobStore(db).list()).toEqual([]);
	expect(seen.urls).toEqual([]);

	const claimedId = crypto.randomUUID();
	const claimed = oldReview(claimedId);
	const binding = sign("video-accepted-v1", claimed.signature, true);
	await db.use((conn) =>
		conn.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,task_id,video_terms,save_seconds)
			VALUES(${claimedId},${binding},'poyo',${record.revision},'h3-max','text-to-video',${JSON.stringify(review.quote)},1,'completed',${now},${now},'pre_repin_task',${JSON.stringify(review.disclosures)},15)`),
	);
	const replay = await submit(claimed.token);
	expect(replay.status).toBe(200);
	expect(await replay.json()).toEqual({ jobId: claimedId });
	expect(seen.urls).toEqual([]);

	const fresh = await submit(refreshed.review.token);
	const job = await fresh.json();
	expect(job).toMatchObject({ jobId: expect.any(String) });
	expect(fresh.status).toBe(200);
	expect(await (await submit(refreshed.review.token)).json()).toEqual(job);
	expect(seen.posts).toBe(1);
	expect(await imageJobStore(db).list()).toHaveLength(2);
});

const gate = (until: number) =>
	db.use((c) => c.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider='poyo'`));

test("late cooldown → unsent, 0 POST, 0 after-balance", async () => {
	const seen = calls();
	let closeGate = true;
	const fetch = poyo(seen, accepted);
	const {
		store,
		queue,
		jobs: tracker,
	} = await studio(async (url, init) => {
		// The gate closes while the before-balance read is in flight.
		if (url.endsWith("/api/user/balance") && closeGate) {
			closeGate = false;
			await gate(now + 60_000);
		}
		return fetch(url, init);
	});
	await store.save("poyo", "balance-only", now, false, 0);
	const { click } = await reviewAndClick(queue);
	const result = await queue.submit("owner", click);
	expect(await queue.submit("owner", click)).toEqual(result);
	expect([seen.posts, seen.balances]).toEqual([0, 1]);
	expect(await tracker.list()).toMatchObject([
		{ state: "unsent", skipped: "cooldown", wallet: null, canLookup: false },
	]);
	expect((await imageJobStore(db).list())[0]).toMatchObject({ wallet_open: 0, wallet_after: null });
});

test("the claim honours a closed Poyo gate with 0 POST and keeps the Review token", async () => {
	const seen = calls();
	const { store, queue } = await studio(poyo(seen, accepted));
	await store.save("poyo", "balance-only", now, false, 0);
	const { click } = await reviewAndClick(queue);
	await gate(now + 1_000);
	expect(await queue.submit("owner", click)).toEqual({ error: "cooldown", until: now + 1_000 });
	expect(seen.balances + seen.posts).toBe(0);
	await gate(0);
	expect(await queue.submit("owner", click)).toHaveProperty("jobId");
	expect(seen.posts).toBe(1);
});

test("submit 429 closes the gate and the job stays uncertain without a Settings warning", async () => {
	const seen = calls();
	const limiter = () =>
		Response.json(
			{ code: 429, error: { type: "rate_limit_error", message: "fixture" } },
			{ status: 429, headers: { "Retry-After": "60" } },
		);
	const { store, queue, jobs: tracker } = await studio(poyo(seen, limiter));
	await store.save("poyo", "balance-only", now, false, 0);
	const first = await reviewAndClick(queue);
	const result = await queue.submit("owner", first.click);
	const fresh = await reviewAndClick(queue);
	expect(await queue.submit("owner", fresh.click)).toEqual({
		error: "cooldown",
		until: now + 60_000,
	});
	expect(await queue.submit("owner", first.click)).toEqual(result);
	expect(await tracker.list()).toMatchObject([
		{
			state: "unknown",
			canLookup: false,
			wallet: { status: "unavailable", reason: "uncertain" },
			message: expect.stringContaining("provider history"),
		},
	]);
	expect(await tracker.needsCredential("poyo")).toBe(false);
	expect(seen.posts).toBe(1);
});

test("403 permission refusal keeps the key and discards an after-read from a replaced revision", async () => {
	const seen = calls();
	const sampling = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const fetch = poyo(seen, () =>
		Response.json(
			{ code: 403, error: { type: "permission_denied_error", message: "sensitive prompt echo" } },
			{ status: 403 },
		),
	);
	const {
		store,
		queue,
		jobs: tracker,
	} = await studio(async (url, init) => {
		if (url.endsWith("/api/user/balance") && seen.balances === 1) {
			seen.balances++;
			sampling.resolve();
			await finish.promise;
			return Response.json({ code: 200, data: { credits_amount: 90, email: "a@example.test" } });
		}
		return fetch(url, init);
	});
	await store.save("poyo", "first", now, false, 0);
	const { click } = await reviewAndClick(queue);
	const queued = queue.submit("owner", click);
	await sampling.promise;
	try {
		expect(await store.credential("poyo", 1, "poyo-balance")).toEqual({
			key: "first",
			revision: 1,
		});
		await store.save("poyo", "replacement", now, false, 1);
	} finally {
		finish.resolve();
	}
	await queued;
	const [job] = await imageJobStore(db).list();
	expect(job).toMatchObject({
		rejection: "permission",
		state: "rejected",
		wallet_open: 0,
		wallet_after: null,
	});
	expect(JSON.stringify(job)).not.toContain("sensitive prompt echo");
	expect(JSON.stringify(job)).not.toContain("a@example.test");
	expect(await tracker.list()).toMatchObject([
		{
			message: "Poyo.ai refused this model for this key. The saved key is unchanged.",
			wallet: { status: "unavailable", reason: "missing" },
		},
	]);
	expect(seen.balances).toBe(2);
});

test("crash before the POST and after the POST both replay without another POST", async () => {
	for (const crash of ["before", "after"] as const) {
		const seen = calls();
		const posted = Promise.withResolvers<void>();
		const never = new Promise<Response>(() => {});
		let dispatching = Promise.resolve();
		const store = providerStore(db);
		const access = createVideoAccess(db, store);
		jobs = createJobTracking(db, store, {
			fetch: poyo(seen, () => {
				posted.resolve();
				return never;
			}),
			now: () => now,
			random: () => 0,
		});
		const tracker = jobs;
		const queue = await createVideoQueue(
			db,
			access,
			async (id, key, send) => {
				if (crash === "before") return;
				dispatching = tracker.dispatchVideo(id, key, send);
				await posted.promise;
			},
			async () => ({}),
			() => now,
		);
		await store.save("poyo", `key-${crash}`, now, false, crash === "before" ? 0 : 1);
		const { click } = await reviewAndClick(queue);
		const result = await queue.submit("owner", click);
		void dispatching;
		tracker.close();
		await db.close();
		db = await openInstallation(directory);
		const restarted = await studio(poyo(seen, accepted));
		await restarted.jobs.resume();
		expect(await restarted.queue.submit("owner", click)).toEqual(result);
		const job = (await restarted.jobs.list()).find(
			(entry) => "jobId" in result && entry.id === result.jobId,
		);
		expect(job).toMatchObject({ state: "unknown", canLookup: false, canRefresh: false });
		expect(seen.posts).toBe(crash === "before" ? 0 : 1);
		jobs?.close();
	}
	expect(await imageJobStore(db).needsCredential("poyo", now)).toBe(false);
});

test("Poyo H3 completion arms a save, and readForSave returns the video delivery", async () => {
	const seen = calls();
	const { store, queue, jobs: tracker } = await studio(poyo(seen, accepted));
	await store.save("poyo", "balance-only", now, false, 0);
	const { click } = await reviewAndClick(queue);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Queue refused.");
	now += 2_000;
	await tracker.refresh(result.jobId);
	expect(await tracker.list()).toMatchObject([
		{
			state: "completed",
			video: true,
			library: "waiting",
			billing: { status: "reported", credits: "80" },
			wallet: { status: "observed", before: "100", after: "99", delta: "-1" },
		},
	]);
	now += 5_000;
	expect(await tracker.readForSave(result.jobId)).toEqual({
		kind: "delivered",
		delivery: { url: clip, fallback: null },
	});
	expect(seen.urls.filter((url) => url.includes("/status/"))).toEqual(
		Array(2).fill(`https://api.poyo.ai/api/generate/status/${task}`),
	);
});

test("P-04: observed Poyo status 429 honours Retry-After and a save read waits for the same task", async () => {
	const seen = calls();
	let limited = false;
	const {
		store,
		queue,
		jobs: tracker,
	} = await studio(
		poyo(seen, accepted, () =>
			limited
				? Response.json({ code: 429 }, { headers: { "Retry-After": "11" } })
				: Response.json({
						code: 200,
						data: {
							task_id: task,
							status: "finished",
							files: [{ file_type: "video", file_url: clip }],
						},
					}),
		),
	);
	await store.save("poyo", "balance-only", now, false, 0);
	const { click } = await reviewAndClick(queue);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Queue refused.");
	now += 2_000;
	await tracker.refresh(result.jobId);
	now += 5_000;
	limited = true;
	expect(await tracker.readForSave(result.jobId)).toEqual({ kind: "failed" });
	expect(await tracker.list()).toMatchObject([{ library: "waiting", nextReadAt: now + 11_000 }]);
	expect(await tracker.readForSave(result.jobId)).toEqual({
		kind: "cooldown",
		until: now + 11_000,
	});
	expect(seen.reads).toBe(2);
	now += 11_000;
	limited = false;
	expect(await tracker.readForSave(result.jobId)).toEqual({
		kind: "delivered",
		delivery: { url: clip, fallback: null },
	});
	expect(seen.reads).toBe(3);
	expect(seen.posts).toBe(1);
});

test("P-03: three H3 jobs share Poyo's two reads per second", async () => {
	const seen = calls();
	let posts = 0;
	const {
		store,
		queue,
		jobs: tracker,
	} = await studio(
		poyo(
			seen,
			() => Response.json({ code: 200, data: { task_id: `clip_${++posts}` } }),
			() =>
				Response.json({ code: 200, data: { task_id: `clip_${seen.reads}`, status: "running" } }),
		),
	);
	await store.save("poyo", "balance-only", now, false, 0);
	const ids: string[] = [];
	for (let i = 0; i < 3; i++) {
		const { click } = await reviewAndClick(queue);
		const claimed = await queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error("Queue refused.");
		ids.push(claimed.jobId);
	}
	now += 2_000;
	await Promise.all(ids.map((id) => tracker.refresh(id)));
	expect(seen.reads).toBe(2);
	expect((await tracker.list()).filter((job) => job.nextReadAt === now + 1_000)).toHaveLength(1);
});

const knownFeeds =
	(rates: Record<string, unknown> = h3Feed.rates) =>
	async () =>
		decodePricingFeeds({ ...h3Feed, rates });

test("server Review and Queue for 5 s/768p carry one 80-credit quote", async () => {
	const seen = calls();
	const {
		store,
		queue,
		jobs: tracker,
	} = await studio(poyo(seen, accepted), {
		feeds: knownFeeds(),
	});
	await store.save("poyo", "balance-only", now, false, 0);
	const { review, click } = await reviewAndClick(queue);
	expect(review.quote).toMatchObject({
		status: "known",
		unit: "poyo_credit",
		perRequest: "80",
		revision: h3Feed.revision,
	});
	expect((await queue.review("owner", request())).token.split(".")[1]).toBe(
		review.token.split(".")[1],
	);
	expect(await queue.submit("owner", click)).toHaveProperty("jobId");
	expect(await tracker.list()).toMatchObject([{ quote: review.quote }]);
	expect((await imageJobStore(db).list())[0]).toMatchObject({ accepted_unknown: 0 });
	expect(seen.posts).toBe(1);
});

test.each([
	["withdrawn", { kind: "unavailable" }],
	["changed", { kind: "per-second-by-resolution", resolutions: { "480p": "10", "768p": "17" } }],
])("a rate %s between Review and Queue makes the Review stale with 0 POST", async (_, rate) => {
	const seen = calls();
	let rates: Record<string, unknown> = h3Feed.rates;
	const { store, queue } = await studio(poyo(seen, accepted), {
		feeds: async () => decodePricingFeeds({ ...h3Feed, rates }),
	});
	await store.save("poyo", "balance-only", now, false, 0);
	const { review, click } = await reviewAndClick(queue);
	expect(review.quote).toMatchObject({ status: "known", perRequest: "80" });
	rates = { ...h3Feed.rates, "h3-max": rate };
	expect(await queue.submit("owner", click)).toMatchObject({
		error: "stale",
		review: { token: expect.any(String) },
	});
	expect(seen.posts + seen.balances).toBe(0);
	const fresh = await reviewAndClick(queue);
	expect(fresh.review.quote.status === "known" ? fresh.review.quote.perRequest : "unknown").toBe(
		rate.kind === "unavailable" ? "unknown" : "85",
	);
	expect(await queue.submit("owner", fresh.click)).toHaveProperty("jobId");
	expect(seen.posts).toBe(1);
});

test("without an h3-max rate the server issues unknown terms that queue once only with consent", async () => {
	const seen = calls();
	const { "h3-max": _, ...withoutH3 } = h3Feed.rates;
	const { store, queue } = await studio(poyo(seen, accepted), { feeds: knownFeeds(withoutH3) });
	await store.save("poyo", "balance-only", now, false, 0);
	const { review, click } = await reviewAndClick(queue);
	expect(review.quote).toEqual({ status: "unknown", reason: "rate-unavailable", maxAttempts: 1 });
	expect(await queue.submit("owner", { ...click, acceptTerms: false })).toEqual({
		error: "invalid",
	});
	expect(seen.posts + seen.balances).toBe(0);
	const result = await queue.submit("owner", click);
	expect(await queue.submit("owner", click)).toEqual(result);
	expect((await imageJobStore(db).list())[0]).toMatchObject({ accepted_unknown: 1 });
	expect(seen.posts).toBe(1);
});

test("a feed quotes each resolution it carries and asks consent at one it lacks", async () => {
	// The bundle at 30fb3ca carries 1080p; a feed published before then did not.
	now = Date.parse(bundledPoyoFeed.sourceDate) + 3_600_000;
	const without1080p = {
		...bundledPoyoFeed,
		rates: {
			...bundledPoyoFeed.rates,
			"h3-max": { kind: "per-second-by-resolution", resolutions: { "480p": "10", "768p": "16" } },
		},
	};
	for (const [feed, quoted] of [
		[without1080p, ["480p", "768p"]],
		[bundledPoyoFeed, ["480p", "768p", "1080p"]],
		[h3Feed, ["480p", "768p", "1080p"]],
	] as const) {
		const quotes: readonly string[] = quoted;
		const seen = calls();
		const { store, queue } = await studio(poyo(seen, accepted), {
			feeds: async () => decodePricingFeeds(feed),
		});
		await store.save("poyo", "balance-only", now, false, 0);
		for (const resolution of ["480p", "768p", "1080p"]) {
			const { review, click } = await reviewAndClick(queue, request(5, resolution));
			expect(review.blockers).toEqual([]);
			if (quotes.includes(resolution)) {
				expect(review.quote).toMatchObject({ status: "known", revision: feed.revision });
				continue;
			}
			expect(review.quote).toMatchObject({ status: "unknown" });
			expect(await queue.submit("owner", { ...click, acceptTerms: false })).toEqual({
				error: "invalid",
			});
		}
		expect(seen.posts + seen.balances).toBe(0);
		jobs?.close();
		jobs = undefined;
	}
});

test("P-01: racing claims of one Review return one job and send one POST", async () => {
	const seen = calls();
	const { store, queue } = await studio(poyo(seen, accepted));
	await store.save("poyo", "balance-only", now, false, 0);
	const { click } = await reviewAndClick(queue);
	const results = await Promise.all([1, 2, 3].map(() => queue.submit("owner", click)));
	expect(new Set(results.map((result) => JSON.stringify(result))).size).toBe(1);
	expect(results[0]).toHaveProperty("jobId");
	expect(seen.posts).toBe(1);
	// A changed draft cannot reuse the claimed token.
	expect(
		await queue.submit("owner", { ...request(6), token: click.token, acceptTerms: true }),
	).toEqual({ error: "invalid" });
	expect(seen.posts).toBe(1);
});

test("after the quote expires a claimed Review replays its job and an unclaimed one is stale, with 0 more POSTs", async () => {
	const seen = calls();
	const { store, queue } = await studio(
		poyo(seen, () => {
			throw new Error("lost acknowledgement");
		}),
		{ feeds: knownFeeds() },
	);
	await store.save("poyo", "balance-only", now, false, 0);
	const claimed = await reviewAndClick(queue);
	const unclaimed = await reviewAndClick(queue);
	const result = await queue.submit("owner", claimed.click);
	expect(result).toHaveProperty("jobId");
	expect(seen.posts).toBe(1);
	if (claimed.review.quote.status !== "known") throw new Error("Expected a known quote.");
	now = Date.parse(claimed.review.quote.expiresAt);
	expect(await queue.submit("owner", claimed.click)).toEqual(result);
	expect(await queue.submit("owner", unclaimed.click)).toMatchObject({
		error: "stale",
		review: { token: expect.any(String) },
	});
	expect(seen.posts).toBe(1);
	expect(await imageJobStore(db).list()).toHaveLength(1);
});

const wideDisclosure =
	"Poyo.ai reports a 2,200 × 942 widescreen clip at 1080p. Gallery can save that size. A different clip above Gallery’s ordinary frame limits can still incur a charge and stays with Poyo.ai.";

test.each([
	["1080p", "16:9"],
	["768p", "21:9"],
	["1080p", "21:9"],
])("H3 Max %s %s binds the expected Review terms and claim", async (tier, ratio) => {
	const wide = tier === "1080p" && ratio === "21:9";
	const seen = calls();
	const { store, queue, jobs: tracker } = await studio(poyo(seen, accepted));
	await store.save("poyo", "balance-only", now, false, 0);
	const input = request(5, tier, ratio);
	const { review, click } = await reviewAndClick(queue, input);
	const disclosures = [
		`Selected output · ${tier} · ${ratio}`,
		...input.disclosures,
		...(wide ? [wideDisclosure] : []),
	];
	expect(review.disclosures).toEqual(disclosures);
	expect(review.preview).toMatchObject({ input: { resolution: tier, aspect_ratio: ratio } });
	expect(review.blockers).toEqual([]);
	const record = await db.use((database) => database.get<PoyoVideoAccess>(poyoAccessQuery));
	if (!record) throw new Error("Missing Poyo.ai access fixture.");
	const sign = await reviewSigner(db);
	const [id] = review.token.split(".");
	const digest = sign(
		"video-terms-v1",
		record.revision,
		record.state,
		record.checked_at,
		review.quote,
		disclosures,
		[],
		input.operation.save,
		...(wide ? ["h3-max-1080p-21x9-v1"] : []),
		...reviewManualTerms(input.operation.key),
	);
	expect(review.token).toBe(
		[
			id,
			digest,
			sign("video-review-v1", id, digest, "owner", input.operation.key, input.body, 1, 0),
		].join("."),
	);
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(seen.posts).toBe(1);

	const [job] = await imageJobStore(db).list();
	expect(job.save_seconds).toBe(15);
	expect(job.video_terms).toBe(JSON.stringify(disclosures));
	expect(contractReader(job.contract, "video", job.provider, job)).toBe(
		wide ? "current" : "shipped",
	);
	if (wide) {
		expect(JSON.parse(job.contract ?? "")).toMatchObject({
			v: 1,
			operationKey: h3MaxOperation.key,
			rowDigest: null,
			adapter: "poyo-video-v1",
			statusRoute: "GET /api/generate/status/{task_id}",
			result: { envelope: "poyo-video-v1", responseModel: "none" },
			frameAllowance: "h3-max-1080p-21x9-v1",
		});
	} else expect(job.contract).toBeNull();

	now += 2_000;
	await tracker.refresh(id);
	expect(seen.urls.some((url) => url.endsWith(`/api/generate/status/${task}`))).toBe(true);
	expect(await tracker.list()).toMatchObject([{ state: "completed", operation: "text-to-video" }]);
});

test.each(["720p", "1080p"] as const)(
	"unsigned Pro %s dispatch respects the trial boundary",
	async (resolution) => {
		const id = crypto.randomUUID();
		const model = "seedance-1.0-pro";
		await db.use((tx) =>
			tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline,operation)
				VALUES(${id},'binding','poyo',1,'{}','submitting',${now},${model},${now + 300000},'text-to-video')`),
		);
		const seen = calls();
		const { jobs, store } = await studio(poyo(seen, () => new Response(null, { status: 401 })));
		await store.save("poyo", "fixture-key", now, true, 0);
		await jobs.dispatchVideo(id, "fixture-key", {
			provider: "poyo",
			body: {
				model,
				input: { prompt: "harbour", duration: 5, resolution, enable_safety_checker: false },
			},
		});
		expect(seen.posts).toBe(resolution === "720p" ? 1 : 0);
		if (resolution === "1080p") {
			expect(seen.urls).toBeEmpty();
			expect((await imageJobStore(db).get(id))?.skipped).toBe("interrupted");
		}
	},
);
