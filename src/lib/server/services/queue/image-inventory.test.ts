// ToAPIs Seedream Queue gates read the inventory snapshot (docs/SPEC-catalog-engine.md, Check 11).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { seedream55Page } from "../../../shared/media-catalog/toapis/seedream-5.5";
import { inventoryFreshMs, skippedText, staleText } from "../../../shared/providers/inventory";
import { imageBatchStore } from "../../db/image-batch-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { createInventory } from "../providers/inventory";
import type { BatchAuthorization } from "./batch-dispatch";
import { parseQueueRequest } from "./request";
import { reviewSigner } from "./review-signature";
import { createSubmissionQueue } from "./submission";

const referenceUrl = "https://images.example.org/reference.png";
let db: Installation;
let dir: string;
let now: number;
let reads: string[];
let reply: () => Promise<Response>;
let posted: string[];
let batches: BatchAuthorization[];
const listing = (...ids: string[]) =>
	Response.json({ success: true, object: "list", data: ids.map((id) => ({ id })) });
const unreachable = async (): Promise<Response> => {
	throw Object.assign(new TypeError("fixture connect failure"), { code: "ECONNREFUSED" });
};
/** A plain subset: Bun's toMatchObject rewrites the received value at an asymmetric matcher. */
const staleWithReview = { error: "stale", review: {} };

beforeEach(async () => {
	dir = await createOwnerDirectory();
	db = await openInstallation(dir);
	now = 1_800_000_000_000;
	reads = [];
	posted = [];
	batches = [];
	reply = async () => listing("doubao-seedream-5-5");
});
afterEach(async () => {
	await db.close();
	await rm(dir, { recursive: true, force: true });
});

function makeInput(urls: readonly string[] = [], count = 1, retryLimit = 0) {
	const draft = createSeedreamDraft("toapis", urls.length ? "edit" : "generate");
	draft.references = urls.map((url) => ({ kind: "url", url, hostname: "images.example.org" }));
	const parsed = parseQueueRequest({
		draft: { ...draft, prompt: "a folded paper crane" },
		count,
		retryLimit,
		acceptUnknown: false,
	});
	if (!parsed) throw new Error("Invalid fixture.");
	return parsed;
}

async function setup(seedream = false) {
	const store = providerStore(db);
	await store.save("toapis", "fixture-toapis", now, seedream, 0);
	const inventory = createInventory(db, store, {
		read: async (url) => {
			reads.push(url);
			return reply();
		},
		now: () => now,
		elapsed: () => now,
	});
	const queue = await createSubmissionQueue(
		db,
		store.credential,
		{
			dispatch: async (_id, _provider, key) => {
				posted.push(key);
			},
			dispatchBatch: async (auth) => {
				batches.push(auth);
			},
		},
		async () => ({}),
		() => now,
		undefined,
		undefined,
		{ inventory },
	);
	const reviewed = async (input = makeInput()) => {
		const review = await queue.review("owner", input);
		if (!("token" in review)) throw new Error("Expected a Review.");
		return {
			review,
			click: () => queue.submit("owner", { ...input, token: review.token, acceptUnknown: true }),
		};
	};
	return { store, inventory, queue, reviewed };
}

test.each([
	["text-to-image", []],
	["a URL edit", [referenceUrl]],
] as const)("a fresh listing queues %s under a key without the Seedream flag", async (_, urls) => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	const { review, click } = await reviewed(makeInput(urls));
	expect(review.access).toEqual({
		state: "listed",
		text: expect.stringMatching(/^ToAPIs listed doubao-seedream-5-5 for this key at /),
	});
	expect(review.blockers).toEqual([]);
	expect(await click()).toHaveProperty("jobId");
	expect(posted).toEqual(["fixture-toapis"]);
});

test.each([
	["absent", async () => listing("doubao-seedream-5-0"), "ToAPIs did not list"],
	["failed", async () => new Response(null, { status: 401 }), "The ToAPIs model check failed at"],
] as const)("an %s snapshot blocks Queue with zero POSTs", async (_, response, text) => {
	const { inventory, reviewed } = await setup(true);
	reply = response;
	await inventory.check("image");
	const { review, click } = await reviewed();
	expect(review.access?.text).toStartWith(text);
	expect(review.blockers).toEqual([String(review.access?.text)]);
	expect(await click()).toMatchObject(staleWithReview);
	expect(posted).toEqual([]);
});

test("a stale snapshot is unknown; an unreachable automatic check is skipped and records nothing", async () => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	now += inventoryFreshMs;
	reply = unreachable;
	const { review, click } = await reviewed();
	expect(reads).toHaveLength(2);
	expect(review.access).toEqual({ state: "stale", text: skippedText });
	const refused = await click();
	expect(refused).toMatchObject(staleWithReview);
	// The stale answer's fresh Review only reads.
	expect(reads).toHaveLength(2);
	if ("review" in refused && refused.review && "access" in refused.review)
		expect(refused.review.access?.text).toBe(staleText);
	expect(posted).toEqual([]);
});

test("Review cannot borrow the listing of a key saved after the credential read", async () => {
	const { store, inventory, reviewed } = await setup();
	const check = inventory.review;
	using _review = spyOn(inventory, "review").mockImplementationOnce(async (...args) => {
		await store.save("toapis", "fixture-replaced", now, false, 1, false, ["doubao-seedream-5-5"]);
		return check(...args);
	});
	const { review } = await reviewed();
	expect(review.access?.state).toBe("disconnected");
	expect(review.blockers).toEqual([String(review.access?.text)]);
	expect((await reviewed()).review.access?.state).toBe("listed");
	expect(reads).toEqual([]);
});

test("another revision's snapshot leaves the model unknown", async () => {
	const { store, inventory, reviewed } = await setup();
	await inventory.check("image");
	await store.save("toapis", "fixture-replaced", now, false, 1);
	const { review, click } = await reviewed();
	expect(review.access?.state).toBe("unchecked");
	expect(await click()).toMatchObject(staleWithReview);
	expect(posted).toEqual([]);
});

test("a Check again between Review and Queue, or 24 hours passing, makes the Review stale", async () => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	const first = await reviewed();
	now += 1000;
	await inventory.check("image");
	expect(await first.click()).toMatchObject(staleWithReview);
	const second = await reviewed();
	now += inventoryFreshMs;
	const refused = await second.click();
	expect(refused).toMatchObject(staleWithReview);
	expect(reads).toHaveLength(2);
	expect(posted).toEqual([]);
	const reopened = await reviewed();
	expect(reads).toHaveLength(3);
	expect(await reopened.click()).toHaveProperty("jobId");
	expect(posted).toHaveLength(1);
});

test("the Seedream flag cannot replace a current listing", async () => {
	const { inventory, reviewed } = await setup(true);
	const first = await reviewed();
	expect(first.review.access?.state).toBe("unchecked");
	expect(await first.click()).toMatchObject(staleWithReview);
	reply = async () => new Response(null, { status: 503 });
	await inventory.check("image");
	const second = await reviewed();
	expect(second.review.access?.state).toBe("failed");
	expect(await second.click()).toMatchObject(staleWithReview);
	expect(posted).toBeEmpty();
});

test("a batch queues under a listed key without the Seedream flag, and a later Check again does not stop it", async () => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	const { click } = await reviewed(makeInput([], 2, 1));
	const claimed = await click();
	if (!("jobId" in claimed)) throw new Error("Expected a batch claim.");
	expect(batches).toHaveLength(1);
	const [auth] = batches;
	now += 1000;
	await inventory.check("image");
	const current = await auth.checkTerms();
	expect(current()).toBe(true);
	expect(await imageBatchStore(db).reserve(auth.id, 1, () => now, current)).toHaveProperty("jobId");
	// Only the claimed credential revision may reserve.
	await providerStore(db).save("toapis", "fixture-replaced", now, false, 1);
	expect(await imageBatchStore(db).reserve(auth.id, 2, () => now, current)).toEqual({
		stop: "terms",
	});
});

test.each([1, 2])("expiry during the insert rolls back a %i-request claim", async (count) => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	now += inventoryFreshMs - 1;
	const { click } = await reviewed(makeInput([], count));
	const connection = await db.use(async (db) => db);
	const transaction = connection.transaction.bind(connection);
	using _transaction = spyOn(connection, "transaction").mockImplementation((work, options) =>
		transaction(async (tx) => {
			const run = tx.run.bind(tx);
			using _insert = spyOn(tx, "run").mockImplementation((statement) => {
				const result = run(statement);
				now++;
				return result;
			});
			return await work(tx);
		}, options),
	);
	expect(await click()).toMatchObject({
		error: "stale",
		review: { access: { state: "stale" }, blockers: [staleText] },
	});
	expect(
		await db.use((tx) =>
			tx.all(sql`SELECT id FROM image_job UNION ALL SELECT id FROM image_batch`),
		),
	).toEqual([]);
	expect(reads).toHaveLength(1);
	expect(posted).toEqual([]);
	expect(batches).toEqual([]);
});

test("expiry after a batch claim allows its next request and exact replay", async () => {
	const { inventory, reviewed } = await setup();
	await inventory.check("image");
	now += inventoryFreshMs - 1;
	const { click } = await reviewed(makeInput([], 2));
	const claimed = await click();
	expect(claimed).toHaveProperty("jobId");
	now++;
	expect(await click()).toEqual(claimed);
	expect(batches).toHaveLength(1);
	const [auth] = batches;
	const current = await auth.checkTerms();
	expect(current()).toBe(true);
	expect(await imageBatchStore(db).reserve(auth.id, 1, () => now, current)).toHaveProperty("jobId");
	expect(reads).toHaveLength(1);
});

test("an absent snapshot blocks a batch claim", async () => {
	const { inventory, reviewed } = await setup(true);
	reply = async () => listing();
	await inventory.check("image");
	const { click } = await reviewed(makeInput([], 2, 0));
	expect(await click()).toMatchObject(staleWithReview);
	expect(batches).toEqual([]);
});

test("a ToAPIs image job under a key without the Seedream flag stays readable for status and Save", async () => {
	const { inventory, reviewed, store } = await setup();
	await inventory.check("image");
	const claimed = await (await reviewed()).click();
	if (!("jobId" in claimed)) throw new Error("Expected a claim.");
	const readable = await store.jobReadability();
	expect(readable({ provider: "toapis", model: "doubao-seedream-5-5", revision: 1 })).toBe(true);
	expect(await store.credential("toapis", 1, "toapis-image")).toEqual({
		key: "fixture-toapis",
		revision: 1,
	});
	// The job still needs the key, so changing it asks for the warning first.
	await db.use((conn) =>
		conn.run(sql`UPDATE image_job SET state='running' WHERE id=${claimed.jobId}`),
	);
	expect(await store.save("toapis", "fixture-other", now, false, 1, true)).toBe("job-warning");
});

test("an unused Seedream generation Review signed without an origin cannot authorize the same listing", async () => {
	const { inventory, queue, reviewed } = await setup();
	await inventory.check("image");
	const input = makeInput();
	const { review } = await reviewed(input);
	const sign = await reviewSigner(db);
	const id = crypto.randomUUID();
	const terms = sign(
		"review-terms-v1",
		1,
		review.quote,
		true,
		null,
		{ revision: 1, state: "listed", checkedAt: now, basis: "snapshot" },
		seedreamEligibilityNote,
		seedream55Page.markdownSha256,
		"ToAPIs defaults to 2880 × 2880 (1:1) at 3K without an aspect ratio.",
	);
	const signed = sign("review-v1", id, terms, "owner", "toapis", input.request.body, 1, 0);
	const click = { ...input, token: [id, terms, signed].join("."), acceptUnknown: true };
	expect(await queue.submit("owner", click)).toMatchObject(staleWithReview);
	expect(posted).toBeEmpty();
	expect(reads).toHaveLength(1);
});

test.each([{ urls: [] }, { urls: [referenceUrl, "https://images.example.org/2.png"] }])(
	"only a stored batch can replay its old signed URL after replacement and restart (%p)",
	async ({ urls }) => {
		const { inventory, queue, reviewed, store } = await setup();
		await inventory.check("image");
		const input = makeInput(urls, 2, 1);
		const { review } = await reviewed(input);
		const sign = await reviewSigner(db);
		const [id, terms] = review.token.split(".");
		// Even a matching terms digest must not let a signature over the old URL authorize work.
		const request = { ...input.request, url: "https://toapis.com/v1/images/generations" };
		const signed = sign(
			"batch-review-v1",
			id,
			terms,
			"owner",
			input.input.operation,
			"toapis",
			request,
			2,
			1,
		);
		const click = { ...input, token: [id, terms, signed].join("."), acceptUnknown: true };
		expect(await queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { acceptUnknown: false, blockers: [] },
		});
		expect(reads).toEqual(["https://api.toapis.com/v1/models?type=image"]);
		expect(batches).toBeEmpty();
		await db.use((c) =>
			c.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
			terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
			VALUES(${id},${sign("accepted-v1", signed, true)},'toapis',1,'{}',1,'doubao-seedream-5-5',${input.input.operation},
				${terms},'batch-terms-v1',2,1,${now},${now + 120000})`),
		);
		expect(await store.save("toapis", "fixture-replaced", now, false, 1)).toBe(true);
		await db.close();
		db = await openInstallation(dir);
		const unexpected = async (): Promise<never> => {
			throw new Error("Replay must stay local.");
		};
		const reopened = await createSubmissionQueue(
			db,
			unexpected,
			{ dispatch: unexpected, dispatchBatch: unexpected },
			unexpected,
		);
		expect(await reopened.submit("owner", click)).toEqual({ jobId: id });
		expect(await reopened.submit("owner", { ...click, retryLimit: 2 })).toEqual({
			error: "invalid",
		});
		expect(await reopened.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		if (urls.length)
			expect(
				await reopened.submit("owner", {
					...click,
					request: makeInput([...urls].reverse(), 2, 1).request,
				}),
			).toEqual({ error: "invalid" });
	},
);
