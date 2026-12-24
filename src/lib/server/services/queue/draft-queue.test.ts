import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { qwenNegativePromptKey } from "../../../shared/image-studio/qwen-negative-prompt";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import {
	flashEditOperation,
	h3MaxOperation,
	seedanceKeyframeOperations,
} from "../../../shared/media-catalog/registry";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { inventoryFreshMs, staleText } from "../../../shared/providers/inventory";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { claimDraftMember, draftMembers } from "../../db/draft-batch";
import { type Installation, openInstallation } from "../../db/installation";
import * as gate from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { flashEditAdmission } from "../../providers/toapis/flash-edit";
import { createDraftBatches } from "../file-edit/draft-batches";
import { createJobTracking } from "../jobs/tracking";
import { createInventory } from "../providers/inventory";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue } from "./derived-video";
import { queueAction } from "./http";
import { createSubmissionQueue } from "./submission";
import { throttleAfterCommit } from "./submit-hold.fixture";
import { createVideoQueue } from "./video";
import { videoAction } from "./video-http";

let db: Installation;
let jobs: ReturnType<typeof createJobTracking>;
let studio: {
	queue: Awaited<ReturnType<typeof createSubmissionQueue>>;
	derivedVideoQueue: Awaited<ReturnType<typeof createDerivedVideoQueue>>;
	videoQueue: Awaited<ReturnType<typeof createVideoQueue>>;
};
let posts: unknown[];
let beforeBalance: (() => Promise<void>) | undefined;
let batches: ReturnType<typeof createDraftBatches>;
const batch = { composer: crypto.randomUUID(), revision: 0, attachments: [] };
const video = {
	draft: { prompt: "A still lake at dawn", duration: 5, resolution: "768p", aspect_ratio: "16:9" },
	operationKey: h3MaxOperation.key,
	count: 1,
	retryLimit: 0,
	acceptTerms: false,
	batch,
};
const now = () => 1_800_000_000_000;
beforeEach(async () => {
	db = await openInstallation(await createOwnerDirectory());
	const store = providerStore(db);
	await store.save("poyo", "fixture", now(), true, 0);
	posts = [];
	beforeBalance = undefined;
	jobs = createJobTracking(db, store, {
		now,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			if (url.endsWith("/api/user/balance")) {
				await beforeBalance?.();
				return Response.json({ code: 200, data: { credits_amount: 100 } });
			}
			if (init.method !== "POST") throw new Error("Unexpected read");
			posts.push(JSON.parse(String(init.body)));
			return Response.json({ code: 200, data: { task_id: `task_${posts.length}` } });
		},
	});
	batches = createDraftBatches(10, now);
	const drafts = { batches, runtime: "runtime" };
	studio = {
		queue: await createSubmissionQueue(
			db,
			store.credential,
			jobs,
			async () => ({}),
			now,
			undefined,
			undefined,
			{ drafts },
		),
		derivedVideoQueue: await createDerivedVideoQueue(
			db,
			createVideoAccess(db, store),
			jobs.dispatchVideo,
			{ now, feeds: async () => ({}), drafts },
		),
		videoQueue: await createVideoQueue(
			db,
			createVideoAccess(db, store),
			jobs.dispatchVideo,
			async () => ({}),
			now,
			undefined,
			undefined,
			undefined,
			drafts,
		),
	};
});
afterEach(async () => {
	await jobs.close();
	batches.shutdown();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

async function request(
	action: "review" | "submit",
	body: object,
	session = "session",
	status = 200,
	handler = videoAction,
) {
	const event = {
		request: new Request("http://studio.test/video", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
		locals: { owner: "owner", session: { username: "owner", digest: session }, studio },
	} as unknown as RequestEvent;
	const response = await handler(event, action);
	expect(response.status).toBe(status);
	return response.json();
}

test("independent text video Reviews join once each, including racing replay", async () => {
	const first = await request("review", video);
	expect(first.batch).toMatchObject({
		position: 1,
		status: [],
		terms: { slots: [], revision: 0, requiresUploadConsent: false },
	});
	const second = await request("review", video);
	expect(second.batch).toEqual(first.batch);
	const submit = (token: string) =>
		request("submit", {
			...video,
			token,
			acceptTerms: true,
			batch: { ...batch, terms: first.batch.terms, acceptUploadCost: false },
		});
	const [a, replay, b] = await Promise.all([
		submit(first.token),
		submit(first.token),
		submit(second.token),
	]);
	expect(a).toEqual(replay);
	expect(a.jobId).not.toBe(b.jobId);
	// Either fresh Review may win. The durable job inserts determine claim order.
	const inserted = await db.use((tx) =>
		tx.all<{ id: string }>(sql`SELECT id FROM image_job ORDER BY rowid`),
	);
	expect(inserted.map(({ id }) => id).sort()).toEqual([a.jobId, b.jobId].sort());
	expect(await db.use((tx) => draftMembers(tx, first.batch.terms.batch))).toEqual(
		inserted.map(({ id }, index) => ({ job_id: id, position: index + 1 })),
	);
	expect(posts).toHaveLength(2);
	expect((await request("review", video)).batch.position).toBe(3);
	expect(
		await db.use((tx) =>
			tx.all(
				sql`SELECT live,handoff_at,state,file_phase,file_dispatch_place FROM draft_member JOIN image_job ON id=job_id`,
			),
		),
	).toEqual(
		Array(2).fill({
			live: 0,
			handoff_at: now(),
			state: "waiting",
			file_phase: null,
			file_dispatch_place: 0,
		}),
	);
});

test.each([
	["h3-max", "Review"],
	["h3-max", "cleaning read"],
	["h3-max", "Queue"],
	["h3-max", "membership"],
	["grok-imagine-video-1.5", "membership"],
	["wan3.0-reference-to-video", "membership"],
] as const)("%s linked price expires during %s", async (model, phase) => {
	const grok = model === "grok-imagine-video-1.5";
	const known = model === "h3-max" || grok;
	const operation = known ? "first-frame-to-video" : "reference-to-video";
	const input = {
		operationKey: { ...h3MaxOperation.key, model, operation },
		draft: {
			model,
			operation,
			prompt: "Clouds pass",
			...(known
				? {
						frames: ["https://images.example.com/cloud.jpg"],
						options: { resolution: grok ? "720p" : "768p", duration: 5 },
					}
				: {
						referenceVideo: "https://motion.example.org/cloud.mov",
						options: {
							resolution: "720p",
							duration: 5,
							aspect_ratio: "16:9",
							audio: true,
							seed: 0,
						},
					}),
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		batch,
	};
	const expiry = Date.parse(poyo.confirmedAt) + pricingMaxAgeMs;
	let time = expiry - 1;
	let submitting = false;
	const prepare = batches.prepare;
	batches.prepare = (...args) => {
		const plan = prepare(...args);
		// Expire while the transaction writes the member after preparing the batch.
		if (phase === "membership")
			queueMicrotask(() => {
				time = expiry;
			});
		return plan;
	};
	let loaded = false;
	const installation: Installation = {
		...db,
		use: (work) =>
			db.use(async (tx) => {
				// Composer Review waits for the serialized cleaning read after loading prices.
				if (loaded && phase === "cleaning read") time = expiry;
				return work(tx);
			}),
	};
	studio.derivedVideoQueue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(db, providerStore(db)),
		jobs.dispatchVideo,
		{
			now: () => time,
			drafts: { batches, runtime: "runtime" },
			feeds: async () => {
				loaded = true;
				if (phase === (submitting ? "Queue" : "Review")) time = expiry;
				return { poyo: decodePoyoPricingFeed(poyo), poyoBasis };
			},
		},
	);
	const offered = await request("review", input);
	const expired = {
		quote: { status: "unknown", reason: "expired-feed" },
		requiresConsent: true,
		acceptUnknown: false,
	};
	if (phase === "Review" || phase === "cleaning read") {
		expect(offered).toMatchObject(expired);
		return;
	}
	expect(offered.quote).toMatchObject(
		known
			? { status: "known", perRequest: grok ? "127" : "80" }
			: { status: "unknown", advertisedSecondRate: { credits: "20" } },
	);
	submitting = true;
	const click = {
		...input,
		token: offered.token,
		acceptUnknown: !known,
		...(grok && { acceptTerms: true }),
		batch: { ...batch, terms: offered.batch.terms, acceptUploadCost: false },
	};
	const answer = await request("submit", click, "session", 409);
	expect(answer).toMatchObject({ error: "stale", review: { ...expired, batch: { position: 1 } } });
	expect(await db.use((tx) => draftMembers(tx, offered.batch.terms.batch))).toEqual([]);
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(posts).toHaveLength(0);
});

test("ordered URL video binds consent and batch, rejects stale revisions and permits exact replay", async () => {
	const operationKey = { ...h3MaxOperation.key, operation: "reference-to-video" } as const;
	const row = videoQueueRowFor(operationKey);
	if (!row) throw new Error("Missing video fixture");
	const links = ["https://images.example.com/one?sig=private", "https://images.example.org/two"];
	const input = (revision: number, urls = links) => ({
		operationKey,
		draft: {
			...createDerivedVideoDraft(row, "Clouds pass", undefined, urls),
			options: { aspect_ratio: "16:9", duration: 5, resolution: "768p" },
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		batch: { ...batch, revision },
	});
	const review = await request("review", input(0));
	expect(review.batch.position).toBe(1);
	const accepted = { ...batch, terms: review.batch.terms, acceptUploadCost: false };
	const click = { ...input(0), batch: accepted, token: review.token, acceptUnknown: true };
	await request("submit", { ...click, batch: undefined }, "session", 400);
	await request(
		"submit",
		{ ...click, batch: { ...accepted, composer: crypto.randomUUID() } },
		"session",
		400,
	);
	await request(
		"submit",
		{ ...click, batch: { ...accepted, acceptUploadCost: true } },
		"session",
		400,
	);
	await request("submit", { ...click, acceptUnknown: false }, "session", 400);
	await request("submit", click, "other", 409);
	expect(posts).toHaveLength(0);
	const claimed = await request("submit", click);
	const unused = await request("review", input(0));
	const changed = await request("review", input(1, [...links].reverse()));
	expect(changed.batch.terms.batch).not.toBe(review.batch.terms.batch);
	await request("submit", { ...click, token: unused.token }, "session", 409);
	const undo = await request("review", input(2));
	expect(undo.batch).toMatchObject({ position: 2, terms: { batch: review.batch.terms.batch } });
	batches.shutdown();
	expect(await request("submit", click)).toEqual(claimed);
	await request("submit", { ...click, acceptUnknown: false }, "session", 400);
	expect(posts).toHaveLength(1);
});

const image = (action: "review" | "submit", body: object, status = 200) =>
	request(action, body, "session", status, queueAction);
const seedream = {
	draft: { ...createSeedreamDraft("poyo"), prompt: "A red maple seed" },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	batch,
};
const editKey = {
	provider: "poyo",
	model: "gpt-4o-image",
	route: "POST /api/generate/submit",
	operation: "reference-image-edit",
};
const edit = {
	...seedream,
	operationKey: editKey,
	draft: {
		model: editKey.model,
		operation: editKey.operation,
		prompt: "Paint in watercolor",
		options: { size: "1:1", n: 3 },
		references: [{ kind: "url", url: "https://images.example.com/one" }],
	},
};

test.each(["during membership", "after claim"])(
	"Kling linked elements price expires %s",
	async (phase) => {
		const row = queueRowFor({ ...klingSetKey, operation: "reference-image-edit" });
		if (!row) throw new Error("Missing Kling edit.");
		const input = {
			...seedream,
			operationKey: row.key,
			draft: {
				...createDerivedDraft(row, "Maple"),
				references: ["base", "front", "side"].map((name) => ({
					kind: "url",
					url: `https://images.example.com/${name}`,
				})),
				elementViews: [2],
			},
		};
		const expiry = Date.parse(poyo.confirmedAt) + pricingMaxAgeMs;
		let time = expiry - 1;
		studio.queue = await createSubmissionQueue(
			db,
			providerStore(db).credential,
			jobs,
			async () => ({ poyo: decodePoyoPricingFeed(poyo), poyoBasis }),
			() => time,
			undefined,
			undefined,
			{ drafts: { batches, runtime: "runtime" } },
		);
		const offered = await image("review", input);
		expect(offered.quote).toMatchObject({ status: "known", perRequest: "34" });
		const click = {
			...input,
			token: offered.token,
			acknowledgeD4: true,
			batch: { ...batch, terms: offered.batch.terms, acceptUploadCost: false },
		};
		if (phase === "after claim") {
			const saved = await image("submit", click);
			time = expiry;
			expect(await image("submit", click)).toEqual(saved);
			expect(posts).toHaveLength(1);
			return;
		}
		const prepare = batches.prepare;
		batches.prepare = (...args) => {
			const plan = prepare(...args);
			queueMicrotask(() => {
				time = expiry;
			});
			return plan;
		};
		expect(await image("submit", click, 409)).toMatchObject({
			error: "stale",
			review: {
				quote: { status: "unknown", reason: "expired-feed" },
				requiresConsent: true,
				batch: { position: 1 },
			},
		});
		expect(await db.use((tx) => draftMembers(tx, offered.batch.terms.batch))).toEqual([]);
		expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
		expect(posts).toHaveLength(0);
	},
);

test.each([seedream, edit])(
	"one reviewed image request joins once regardless of native output count",
	async (input) => {
		const first = await image("review", input);
		expect(first.batch.position).toBe(1);
		const click = {
			...input,
			token: first.token,
			acceptUnknown: true,
			batch: { ...batch, terms: first.batch.terms, acceptUploadCost: false },
		};
		await image("submit", { ...click, acceptUnknown: false }, 400);
		const saved = await image("submit", click);
		expect(await image("submit", click)).toEqual(saved);
		const next = await image("review", input);
		expect(next.batch).toEqual({ ...first.batch, position: 2 });
		expect(posts).toHaveLength(1);
		if ("operationKey" in input) {
			expect(posts[0]).toMatchObject({ input: { n: 3 } });
			const changed = await image("review", {
				...input,
				draft: { ...input.draft, options: { ...input.draft.options, n: 2 } },
			});
			expect(changed.batch.terms.batch).not.toBe(first.batch.terms.batch);
		}
		const member = await db.use((tx) =>
			tx.get(sql`SELECT live,handoff_at,position FROM draft_member WHERE job_id=${saved.jobId}`),
		);
		expect(member).toEqual({ live: 0, handoff_at: now(), position: 1 });
	},
);
test("explicit Seedream counts and retries cannot be attached to a draft batch", async () => {
	for (const change of [{ count: 2 }, { retryLimit: 1 }]) {
		await image("review", { ...seedream, ...change }, 400);
		const standalone = await image("review", { ...seedream, ...change, batch: undefined });
		expect(standalone.batch).toBeUndefined();
		expect(standalone.token).toBeString();
	}
});

test("shutdown before handoff records an unsent job and releases the draft place", async () => {
	const review = await request("review", video);
	await jobs.close();
	const click = {
		...video,
		token: review.token,
		acceptTerms: true,
		batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
	};
	const claimed = await request("submit", click);
	expect(await request("submit", click)).toEqual(claimed);
	expect(
		await db.use((tx) =>
			tx.get(
				sql`SELECT live,handoff_at,skipped,state,file_stop FROM draft_member JOIN image_job ON id=job_id`,
			),
		),
	).toEqual({
		live: 0,
		handoff_at: null,
		skipped: "interrupted",
		state: "rejected",
		file_stop: null,
	});
	expect(posts).toHaveLength(0);
});

test("a later authenticated edit invalidates an unused Review even if its own Review cannot finish", async () => {
	const original = await request("review", video);
	const other = {
		...edit,
		batch: { ...batch, revision: 1 },
		draft: { ...edit.draft, options: { ...edit.draft.options, n: 100 } },
	};
	await image("review", other, 400);
	await request(
		"submit",
		{
			...video,
			token: original.token,
			acceptTerms: true,
			batch: { ...batch, terms: original.batch.terms, acceptUploadCost: false },
		},
		"session",
		409,
	);
	expect(posts).toHaveLength(0);
});

test("a changed cleaning revision rolls the first claim back and returns newly signed terms", async () => {
	const review = await image("review", seedream);
	const click = {
		...seedream,
		token: review.token,
		acceptUnknown: true,
		batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
	};
	await db.use((tx) => tx.run(sql`UPDATE media_cleaning SET revision=revision+1`));
	const stale = await image("submit", click, 409);
	expect(stale.review.batch.terms.batch).not.toBe(review.batch.terms.batch);
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(posts).toHaveLength(0);
});

test.each([
	["shipped", "cleaning read"],
	["derived", "cleaning read"],
	["shipped", "issuance"],
	["derived", "issuance"],
	["shipped", "busy issuance"],
	["derived", "busy issuance"],
	["shipped", "cooldown read"],
	["derived", "cooldown read"],
	["shipped", "membership"],
	["derived", "membership"],
])("ToAPIs %s image listing expires during %s", async (path, phase) => {
	const row = queueRowFor(qwenNegativePromptKey);
	if (!row) throw new Error("Missing Qwen fixture.");
	const input = {
		...seedream,
		...(path === "shipped"
			? { draft: { ...createSeedreamDraft("toapis"), prompt: "Maple" } }
			: { operationKey: row.key, draft: createDerivedDraft(row, "Maple") }),
	};
	const store = providerStore(db);
	await store.save("toapis", "fixture", now(), true, 0, false, [
		"doubao-seedream-5-5",
		row.key.model,
	]);
	const expiry = now() + inventoryFreshMs;
	let time = expiry - 1;
	const inventory = createInventory(db, store, { now: () => time });
	let automatic = 0;
	studio.queue = await createSubmissionQueue(
		{
			...db,
			use: (work) =>
				db.use(async (tx) => {
					if (automatic && phase === "cleaning read") time = expiry;
					return work(tx);
				}),
		},
		store.credential,
		async (_id, _provider, _key, request) => {
			posts.push(request.body);
		},
		async () => ({}),
		() => time,
		undefined,
		undefined,
		{
			drafts: { batches, runtime: "runtime" },
			inventory: {
				async review(key, scope) {
					const access = await inventory.access(key, scope);
					automatic++;
					return { access, skipped: false };
				},
			},
		},
	);
	if (phase === "issuance" || phase === "busy issuance") {
		const review = batches.review;
		batches.review = (...args) => {
			const result = review(...args);
			time = expiry;
			return phase === "busy issuance" ? "busy" : result;
		};
		const busy = phase === "busy issuance";
		expect(await image("review", input, busy ? 503 : 409)).toEqual({
			error: busy ? "busy" : "stale",
		});
		expect(automatic).toBe(1);
		return;
	}
	const offered = await image("review", input);
	const expired = { access: { state: "stale" }, blockers: [staleText] };
	if (phase === "cleaning read") {
		expect(offered).toMatchObject(expired);
		const reopened = await image("review", input);
		expect(offered.token.split(".")[1]).toBe(reopened.token.split(".")[1]);
		return;
	}
	expect(offered.blockers).toEqual([]);
	const prepare = batches.prepare;
	batches.prepare = (...args) => {
		const plan = prepare(...args);
		if (phase === "membership")
			queueMicrotask(() => {
				time = expiry;
			});
		return plan;
	};
	const click = {
		...input,
		token: offered.token,
		acceptUnknown: true,
		batch: { ...batch, terms: offered.batch.terms, acceptUploadCost: false },
	};
	const next = gate.nextProviderStart;
	if (phase === "cooldown read")
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=${expiry + 5000} WHERE provider='toapis'`),
		);
	using _gate =
		phase === "cooldown read"
			? spyOn(gate, "nextProviderStart").mockImplementationOnce(async (...args) => {
					const until = await next(...args);
					time = expiry;
					return until;
				})
			: undefined;
	const answer = await image("submit", click, 409);
	expect(answer).toMatchObject({ error: "stale", review: { ...expired, batch: { position: 1 } } });
	expect(await db.use((tx) => draftMembers(tx, offered.batch.terms.batch))).toEqual([]);
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(posts).toHaveLength(0);
	expect(automatic).toBe(1);
});

test.each(["cleaning read", "membership"])("Flash inventory expires during %s", async (phase) => {
	const store = providerStore(db);
	const key = flashEditOperation.key;
	await store.save("toapis", "fixture", now(), false, 0);
	const inventory = createInventory(db, store, {
		now,
		read: async () => Response.json({ success: true, object: "list", data: [{ id: key.model }] }),
	});
	await inventory.check("video");
	const input = {
		...video,
		operationKey: key,
		draft: {
			prompt: "A floating seed",
			resolution: "720p",
			generate_audio: true,
			frames: [{ role: "reference_video", url: "https://source.example.com/take.mp4" }],
		},
	};
	const expiry = now() + inventoryFreshMs;
	let time = expiry - 1;
	let loaded = false;
	studio.videoQueue = await createVideoQueue(
		{
			...db,
			use: (work) =>
				db.use(async (tx) => {
					if (loaded && phase === "cleaning read") time = expiry;
					return work(tx);
				}),
		},
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		async () => {
			loaded = true;
			return {};
		},
		() => time,
		undefined,
		undefined,
		() => ({ ...flashEditAdmission, qualified: true }),
		{ batches, runtime: "runtime" },
	);
	const offered = await request("review", input);
	const expired = { access: { state: "stale" }, blockers: [staleText] };
	if (phase === "cleaning read") {
		expect(offered).toMatchObject(expired);
		// The draft must bind the same digest as a Review opened after expiry.
		const reopened = await request("review", input);
		expect(offered.token.split(".")[1]).toBe(reopened.token.split(".")[1]);
		expect(offered.batch.terms).toEqual(reopened.batch.terms);
		return;
	}
	expect(offered.blockers).toEqual([]);
	const prepare = batches.prepare;
	batches.prepare = (...args) => {
		const plan = prepare(...args);
		queueMicrotask(() => {
			time = expiry;
		});
		return plan;
	};
	const click = {
		...input,
		token: offered.token,
		acceptTerms: true,
		acceptUnknown: true,
		batch: { ...batch, terms: offered.batch.terms, acceptUploadCost: false },
	};
	const answer = await request("submit", click, "session", 409);
	expect(answer).toMatchObject({ error: "stale", review: expired });
	expect(answer.review.batch.terms.batch).not.toBe(offered.batch.terms.batch);
	expect(await db.use((tx) => draftMembers(tx, offered.batch.terms.batch))).toEqual([]);
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(posts).toHaveLength(0);
});

test("ToAPIs URL-only keyframes have individual correlation IDs and uncertain submissions never retry", async () => {
	const store = providerStore(db);
	await store.save("toapis", "fixture", now(), false, 0);
	const op = seedanceKeyframeOperations[0];
	const inventory = createInventory(db, store, {
		now,
		read: async () =>
			Response.json({ success: true, object: "list", data: [{ id: op.key.model }] }),
	});
	await inventory.check("video");
	const frames = [{ role: "first_frame", url: "https://image.example.com/one?sig=private" }];
	const input = {
		...video,
		operationKey: op.key,
		draft: {
			prompt: "A floating seed",
			duration: 5,
			resolution: "720p",
			generate_audio: true,
			frames,
		},
	};
	for (let i = 1; i <= 2; i++) {
		const review = await request("review", input);
		expect(review.batch.position).toBe(i);
		const click = {
			...input,
			token: review.token,
			acceptTerms: true,
			batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
		};
		const claimed = await request("submit", click);
		expect(await request("submit", click)).toEqual(claimed);
	}
	expect(posts).toHaveLength(2);
	expect(posts[0]).toMatchObject({ image_with_roles: frames });
	const outcomes = await db.use((tx) =>
		tx.all<{ state: string; live: number; business_id: string }>(
			sql`SELECT live,state,business_id FROM draft_member JOIN image_job ON id=job_id`,
		),
	);
	expect(outcomes.map((j) => [j.state, j.live])).toEqual([
		["unknown", 0],
		["unknown", 0],
	]);
	expect(outcomes[0].business_id).not.toBe(outcomes[1].business_id);
});

test("the last shared place admits replay and a refused Review remains usable after release", async () => {
	await db.use((c) =>
		c.transaction(
			async (tx) => {
				for (let i = 1; i <= 19; i++) {
					const id = `held-${i}`;
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
						VALUES(${id},${id},'poyo',1,'{}','submitting','fixture',10)`);
					await claimDraftMember(tx, "runtime", id, "other", [], now);
				}
			},
			{ behavior: "immediate" },
		),
	);
	async function click() {
		const review = await image("review", seedream);
		return {
			...seedream,
			token: review.token,
			acceptUnknown: true,
			batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
		};
	}
	const a = await click();
	const b = await click();
	const legacy = { ...seedream, batch: undefined };
	const reviewed = await image("review", legacy);
	const single = { ...legacy, token: reviewed.token, acceptUnknown: true };
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	beforeBalance = async () => {
		beforeBalance = undefined;
		started.resolve();
		await resume.promise;
	};
	const sending = image("submit", a);
	await Promise.race([started.promise, sending]);
	try {
		expect(await image("submit", single, 503)).toEqual({ error: "dispatch-full" });
		expect(await image("submit", b, 503)).toEqual({ error: "dispatch-full" });
		expect(await image("submit", a)).toEqual({ jobId: a.token.split(".")[0] });
		expect(await db.use((tx) => draftMembers(tx, a.batch.terms.batch))).toHaveLength(1);
		expect(posts).toHaveLength(0);
	} finally {
		resume.resolve();
		await sending;
	}
	await image("submit", b);
	const result = await image("submit", single);
	expect(await image("submit", single)).toEqual(result);
	expect(
		await db.use((tx) =>
			tx.get(sql`SELECT live,position FROM draft_member WHERE job_id=${result.jobId}`),
		),
	).toEqual({ live: 0, position: 1 });
	expect(await db.use((tx) => draftMembers(tx, a.batch.terms.batch))).toHaveLength(2);
	expect(posts).toHaveLength(3);
});

test("a credential replacement during the image balance read blocks handoff and releases the member", async () => {
	const review = await image("review", edit);
	const click = {
		...edit,
		token: review.token,
		acceptUnknown: true,
		batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
	};
	beforeBalance = async () => {
		await providerStore(db).save("poyo", "updated", now(), true, 1);
	};
	const claimed = await image("submit", click);
	expect(posts).toHaveLength(0);
	expect(await image("submit", click)).toEqual(claimed);
	expect(
		await db.use((tx) =>
			tx.get(
				sql`SELECT live,handoff_at,skipped,state,wallet_open FROM draft_member JOIN image_job ON id=job_id`,
			),
		),
	).toEqual({
		live: 0,
		handoff_at: null,
		skipped: "interrupted",
		state: "rejected",
		wallet_open: 0,
	});
	expect((await image("review", edit)).batch.terms.batch).not.toBe(review.batch.terms.batch);
});

test("claimed Review replays after restart without the credential, unused Review cannot dispatch", async () => {
	const first = await image("review", seedream);
	const other = await image("review", seedream);
	const click = {
		...seedream,
		token: first.token,
		acceptUnknown: true,
		batch: { ...batch, terms: first.batch.terms, acceptUploadCost: false },
	};
	const claimed = await image("submit", click);
	await jobs.close();
	batches.shutdown();
	const directory = db.directory;
	await db.close();
	db = await openInstallation(directory);
	const store = providerStore(db);
	await store.remove("poyo");
	expect(await store.credential("poyo")).toBeNull();
	batches = createDraftBatches(10, now);
	studio.queue = await createSubmissionQueue(
		db,
		store.credential,
		async () => {
			throw new Error("Cannot send after restart");
		},
		async () => ({}),
		now,
		undefined,
		undefined,
		{ drafts: { batches, runtime: "next" } },
	);
	expect(await image("submit", click)).toEqual(claimed);
	await image("submit", { ...click, token: other.token }, 409);
	expect(await db.use((tx) => draftMembers(tx, first.batch.terms.batch))).toEqual([
		{ job_id: claimed.jobId, position: 1 },
	]);
	expect(posts).toHaveLength(1);
});

test("production Seedream draft members retain only the key authorized at claim", async () => {
	const review = await image("review", seedream);
	const click = {
		...seedream,
		token: review.token,
		acceptUnknown: true,
		batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
	};
	beforeBalance = async () => {
		await providerStore(db).save("poyo", "updated", now(), true, 1);
	};
	const claimed = await image("submit", click);
	expect(posts).toHaveLength(1);
	expect(await image("submit", click)).toEqual(claimed);
	expect(
		await db.use((tx) =>
			tx.get(
				sql`SELECT live,handoff_at,revision,state,task_id FROM draft_member JOIN image_job ON id=job_id`,
			),
		),
	).toEqual({
		live: 0,
		handoff_at: now(),
		revision: 1,
		state: "waiting",
		task_id: "task_1",
	});
});

test("a stripped first production member rolls back the next claim in the same draft", async () => {
	const first = await image("review", seedream);
	const second = await image("review", seedream);
	const click = (token: string) => ({
		...seedream,
		token,
		acceptUnknown: true,
		batch: { ...batch, terms: first.batch.terms, acceptUploadCost: false },
	});
	const claimed = await image("submit", click(first.token));
	await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${claimed.jobId}`));
	await image("submit", click(second.token), 409);
	expect(posts).toHaveLength(1);
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([
		{ id: claimed.jobId },
	]);
	expect(await db.use((tx) => draftMembers(tx, first.batch.terms.batch))).toEqual([
		{ job_id: claimed.jobId, position: 1 },
	]);
});

test("H3 draft members have independent task seals and a changed middle member stops a later claim", async () => {
	studio.videoQueue = await createVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		jobs.dispatchVideo,
		async () => ({}),
		now,
		undefined,
		undefined,
		undefined,
		{ batches, runtime: "runtime" },
		undefined,
		true,
	);
	async function next(status = 200) {
		const review = await request("review", video);
		return request(
			"submit",
			{
				...video,
				token: review.token,
				acceptTerms: true,
				batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
			},
			"session",
			status,
		);
	}
	const first = await next();
	const second = await next();
	expect(first.jobId[14]).toBe("5");
	expect(second.jobId).not.toBe(first.jobId);
	await db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET contract=(SELECT contract FROM image_job WHERE id=${first.jobId}) WHERE id=${second.jobId}`,
		),
	);
	expect(await next(409)).toMatchObject({ error: "stale" });
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toHaveLength(2);
	expect(posts).toHaveLength(2);
});
for (const operation of ["first-frame-to-video", "text-to-video"])
	for (const audio of [false, true])
		test(`Wan ${operation} batches identical requests ${audio ? "with" : "without"} reference audio`, async () => {
			const store = providerStore(db);
			await store.save("toapis", "fixture", now(), false, 0);
			const model = "wan2.6";
			const key = { provider: "toapis", route: "POST /v1/videos/generations", model, operation };
			const inventory = createInventory(db, store, {
				now,
				read: async () => Response.json({ success: true, object: "list", data: [{ id: model }] }),
			});
			await inventory.check("video");
			const image = operation === "first-frame-to-video";
			const input = {
				operationKey: key,
				draft: {
					model,
					operation,
					prompt: "Wind in the reeds",
					options: {
						duration: 5,
						audio: true,
						prompt_extend: true,
						watermark: false,
						...(image ? { resolution: "720p" } : { size: "1280*720" }),
					},
					...(image && { frames: ["https://frame.example.org/1.jpg"] }),
					...(audio && { referenceAudio: "https://music.example.org/a.mp3?sig=secret" }),
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
				batch,
			};
			const ids = [];
			for (let i = 1; i <= 2; i++) {
				const offered = await request("review", input);
				expect(offered.batch.position).toBe(i);
				const click = {
					...input,
					token: offered.token,
					acceptUnknown: true,
					batch: { ...batch, terms: offered.batch.terms, acceptUploadCost: false },
				};
				const claimed = await request("submit", click);
				expect(claimed).toHaveProperty("jobId");
				expect(await request("submit", click)).toEqual(claimed);
				ids.push(claimed.jobId);
			}
			expect(new Set(ids).size).toBe(2);
			expect(posts).toHaveLength(2);
			expect(posts[0]).toEqual(posts[1]);
		});

test("a cooldown after reservation withdraws a draft send without spending a start", async () => {
	const review = await image("review", seedream);
	const click = {
		...seedream,
		token: review.token,
		acceptUnknown: true,
		batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
	};
	const until = now() + 90_000;
	using _hold = await throttleAfterCommit(
		db,
		"poyo",
		sql`SELECT 1 FROM draft_member WHERE handoff_at IS NOT NULL`,
		until,
	);
	const saved = await image("submit", click);
	expect(await image("submit", click)).toEqual(saved);
	expect(posts).toBeEmpty();
	expect(
		await db.use((tx) =>
			tx.get(sql`SELECT live,handoff_at,skipped,state,retry_at,wallet_open,
		(SELECT count(*) FROM provider_start WHERE kind='submit') AS starts
		FROM draft_member JOIN image_job ON id=job_id`),
		),
	).toEqual({
		live: 0,
		handoff_at: null,
		skipped: "cooldown",
		state: "rejected",
		retry_at: until,
		wallet_open: 0,
		starts: 0,
	});
});
