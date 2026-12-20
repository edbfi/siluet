import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import bundledBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import pair from "../../../../../tests/fixtures/poyo-basis-pair.json";
import g7cFixture from "../../../../../tests/fixtures/poyo-g7c.json";
import { toapisFeed, toapisRates, toapisSnapshot } from "../../../../../tests/fixtures/toapis-feed";
import { standardProfile } from "../../../shared/gallery/limits";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import {
	galleryStatement,
	largeGalleryStatement,
} from "../../../shared/image-studio/derived-review";
import { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { seedreamEligibilityNote } from "../../../shared/image-studio/seedream-options";
import { zImageDisclosure } from "../../../shared/image-studio/z-image";
import {
	catalogOnlyNote,
	d4Acknowledgement,
	d4Disclosure,
	type FilteringEvidence,
} from "../../../shared/media-catalog/filtering";
import type { ImageQueueRow, QueueKey } from "../../../shared/media-catalog/queue-row";
import { type RowSchemas, validateBody } from "../../../shared/media-catalog/schema";
import { seedream55Page } from "../../../shared/media-catalog/toapis/seedream-5.5";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { type PricingFeeds, pricingSourceDate } from "../../../shared/pricing/feeds";
import { decodePoyoBasis } from "../../../shared/pricing/poyo-basis";
import {
	decodePoyoPricingFeed,
	type PoyoPricingFeed,
	poyoConfirmationMs,
	poyoFeedExpiryMs,
} from "../../../shared/pricing/poyo-feed";
import { decodeToapisPricingFeed } from "../../../shared/pricing/toapis-feed";
import { type Installation, openInstallation } from "../../db/installation";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { imageContract } from "../../providers/poyo/image-contracts";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { type SentinelPrompts, sentinelPrompts } from "../prompts/sentinel.fixture";
import { createProviderConnections } from "../providers/connections";
import { imageJobContract } from "./contract";
import { derivedRows, parseDerivedRequest, validDerivedBody } from "./derived";
import { type LiveRequest, parseQueueRequest } from "./request";
import { createSubmissionQueue } from "./submission";

let db: Installation;
let dir: string;
let posted: string[];
let checkedAt: number;
const referenceUrl =
	"https://photo-fixture.example.org/private%2Ffan?sig=private%2Bnz&v=1&v=2#layer-id";
const secondReferenceUrl = referenceUrl.replace("private%2Bnz", "alternate%2Bqy");
const prompt = "private prompt with a folded fan";
const trial = { bytes: 512 * 1024 * 1024, headersMs: 60_000, stallMs: 30_000, totalMs: 600_000 };

async function installationReviewDigest() {
	const row = await db.use((conn) =>
		conn.get<{ secret: string }>(sql`SELECT secret FROM image_review_key WHERE singleton=1`),
	);
	if (!row) throw new Error("Expected installation signing key.");
	return (...parts: unknown[]) =>
		createHmac("sha256", Buffer.from(row.secret, "hex"))
			.update(JSON.stringify(parts))
			.digest("hex");
}

function makeInput(provider: "poyo" | "toapis" = "poyo", ...urls: string[]) {
	const draft = createSeedreamDraft(provider, urls.length ? "edit" : "generate");
	draft.references = urls.map((url) => ({ kind: "url", url, hostname: "mock.example" }));
	const parsed = parseQueueRequest({
		draft: { ...draft, prompt },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!parsed) throw new Error("Invalid live request fixture");
	return parsed;
}
function queue(captureLimits?: typeof trial, feeds: PricingFeeds = {}, now = Date.now) {
	return createSubmissionQueue(
		db,
		providerStore(db).credential,
		async (_id, _provider, key) => {
			posted.push(key);
		},
		async () => feeds,
		now,
		undefined,
		undefined,
		{ captureLimits },
	);
}
beforeEach(async () => {
	dir = await createOwnerDirectory();
	db = await openInstallation(dir);
	posted = [];
	checkedAt = Date.now();
	const store = providerStore(db);
	await store.save("poyo", "fixture-poyo", 123, true, 0);
	await store.save("toapis", "fixture-toapis", checkedAt, true, 0, false, ["doubao-seedream-5-5"]);
});
afterEach(async () => {
	await db.close();
	await rm(dir, { recursive: true, force: true });
});

test("a claimed Poyo.ai image job stores its recoverable contract; a ToAPIs job keeps the shipped path", async () => {
	const api = await queue();
	const contracts: Record<string, unknown> = {};
	for (const provider of ["poyo", "toapis"] as const) {
		const input = makeInput(provider);
		const reviewed = await api.review("owner", input);
		if (!("token" in reviewed)) throw new Error("Expected Review");
		const claimed = await api.submit("owner", {
			...input,
			token: reviewed.token,
			acceptUnknown: true,
		});
		if (!("jobId" in claimed)) throw new Error(`Expected a ${provider} claim`);
		const row = await db.use((conn) =>
			conn.get<{ contract: string | null }>(
				sql`SELECT contract FROM image_job WHERE id=${claimed.jobId}`,
			),
		);
		contracts[provider] = row?.contract === null ? null : JSON.parse(row?.contract ?? "");
	}
	expect(contracts.toapis).toBeNull();
	expect(contracts.poyo).toEqual({
		issuer: "seedream-production-v1",
		submit: "POST https://api.poyo.ai/api/generate/submit",
		delivery: expect.objectContaining({ revision: "seedream-original-v1" }),
		seal: expect.stringMatching(/^[0-9a-f]{64}$/),
		v: 1,
		operationKey: {
			provider: "poyo",
			model: "seedream-5.5",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		},
		revision: "695a32515d1b52cfe63fbdee6c81f557e9e06205",
		rowDigest: null,
		adapter: "poyo-image-v1",
		statusRoute: "GET /api/generate/status/{task_id}",
		result: { envelope: "poyo-image-v1", responseModel: "none" },
		formats: { sent: "png", expected: "image/png" },
	});
});

test("the guarded Seedream Review binds its delivery limits to one nonsecret claim", async () => {
	const input = makeInput();
	const guarded = await queue(trial);
	const review = await guarded.review("owner", input);
	if (!("token" in review)) throw new Error("Expected Review");
	expect(review).not.toHaveProperty("original");
	expect(review.deliveryNotice).toContain("512 MiB for the original");
	expect(review.requiresConsent).toBe(true);
	const submit = { ...input, token: review.token, acceptUnknown: true };
	expect(await guarded.submit("owner", { ...submit, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	const ordinary = await queue();
	const other = await queue({ ...trial, stallMs: trial.stallMs + 1 });
	for (const changed of [ordinary, other]) {
		expect(await changed.submit("owner", submit)).toMatchObject({ error: "stale" });
	}
	const previous = await ordinary.review("owner", input);
	if (!("token" in previous)) throw new Error("Expected ordinary Review");
	expect(previous.deliveryNotice).toContain("64 MiB");
	expect(review.deliveryNotice).not.toContain("64 MiB");
	expect(await guarded.submit("owner", { ...submit, token: previous.token })).toMatchObject({
		error: "stale",
	});
	expect(posted).toEqual([]);

	const id = review.token.split(".")[0];
	const clicks = await Promise.all([
		guarded.submit("owner", submit),
		guarded.submit("owner", submit),
	]);
	expect(clicks).toEqual([{ jobId: id }, { jobId: id }]);
	await db.close();
	db = await openInstallation(dir);
	const reopened = await queue();
	expect(await reopened.submit("owner", submit)).toEqual({ jobId: id });
	expect(posted).toEqual(["fixture-poyo"]);
	const job = await db.use((tx) =>
		tx.get<{ contract: string; revision: number; binding: string }>(
			sql`SELECT contract, revision, binding FROM image_job WHERE id=${id}`,
		),
	);
	if (!job) throw new Error("Expected a claim");
	expect(job.binding).toMatch(/^original-v1:[0-9a-f]{64}$/);
	expect(job.contract).not.toContain(prompt);
	expect(job.contract).not.toContain("fixture-poyo");
	const { seal, ...contract } = JSON.parse(job.contract);
	expect(contract.revision).toBe("695a32515d1b52cfe63fbdee6c81f557e9e06205");
	expect(contract.delivery).toMatchObject({
		revision: "seedream-original-v1",
		settings: {
			size: "1:1",
			resolution: "2K",
			background: "auto",
			output_format: "png",
			enable_safety_checker: false,
		},
		outputs: 1,
		capture: trial,
		exportBytes: trial.bytes,
		freeBytes: 512 * 1024 * 1024,
		notice: review.deliveryNotice,
		preview: { bytes: 80 * 1024 * 1024, pixels: 20_000_000 },
	});
	const digest = await installationReviewDigest();
	expect(review.token.split(".")[1]).toBe(
		digest("review-terms-v1", job.revision, review.quote, true, null, contract),
	);
	expect(seal).toBe(digest("original-claim-v1", id, job.revision, job.binding, contract));
});

test("a legacy Review signature cannot claim a production Seedream ID", async () => {
	const api = await queue();
	const input = makeInput();
	const review = await api.review("owner", input);
	if (!("token" in review)) throw new Error("Missing Review");
	const [id, terms] = review.token.split(".");
	expect(id[14]).toBe("8");
	const digest = await installationReviewDigest();
	const signed = digest("review-v1", id, terms, "owner", "poyo", input.request.body, 1, 0);
	const token = [id, terms, signed].join(".");
	expect(await api.submit("owner", { ...input, token, acceptUnknown: true })).toEqual({
		error: "invalid",
	});
	expect(posted).toBeEmpty();
});

test("a change to the preview ceiling cannot reuse the qualified delivery revision", async () => {
	const api = await queue(trial);
	const input = makeInput();
	const { bytes } = standardProfile;
	try {
		Object.assign(standardProfile, { bytes: bytes + 1 });
		expect(await api.review("owner", input)).not.toHaveProperty("deliveryNotice");
	} finally {
		Object.assign(standardProfile, { bytes });
	}
});

test.each(["guarded", "production"])(
	"the %s price must still be current when the claim commits",
	async (route) => {
		const poyo = await loadBundledPricing("poyo");
		if (poyo?.provider !== "poyo") throw new Error("Missing Poyo rates");
		const expires = poyoFeedExpiryMs(poyo);
		// Review and Queue each sample twice. The final transaction check crosses expiry.
		let time = expires - 4;
		const api = await queue(route === "guarded" ? trial : undefined, { poyo }, () => time++);
		const input = makeInput();
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Missing Review");
		expect(review.quote.status).toBe("known");
		expect(await api.submit("owner", { ...input, token: review.token })).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { reason: "expired-feed" } },
		});
		expect(posted).toBeEmpty();
		expect(await db.use((tx) => tx.get(sql`SELECT 1 FROM image_job`))).toBeUndefined();
	},
);

test.each(["guarded", "production"])(
	"%s delivery excludes other Seedream requests, batches, retries and providers",
	async (route) => {
		const api = await queue(route === "guarded" ? trial : undefined);
		const input = makeInput();
		const draft = createSeedreamDraft("poyo");
		const changed = [
			{ aspectRatio: "16:9" },
			{ resolution: "1K" },
			{ background: "transparent" },
			{ outputFormat: "jpeg" },
		].map((options) => {
			const parsed = parseQueueRequest({
				draft: { ...draft, prompt, options: { ...draft.options, ...options } },
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			});
			if (!parsed) throw new Error(`Invalid option ${JSON.stringify(options)}`);
			return parsed;
		});
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review");
		for (const live of [
			makeInput("toapis"),
			makeInput("poyo", referenceUrl),
			{ ...input, count: 2 },
			{ ...input, retryLimit: 1 },
			...changed,
		]) {
			const result = await api.review("owner", live);
			expect(result).toHaveProperty("token");
			expect(result).not.toHaveProperty("deliveryNotice");
			if ("token" in result) expect(result.token[14]).toBe("4");
			expect(
				await api.submit("owner", { ...live, token: review.token, acceptUnknown: true }),
			).toEqual({ error: "invalid" });
		}
		expect(posted).toBeEmpty();
	},
);

test("each claim records its provider's image window: 300 s for each provider", async () => {
	const api = await queue();
	const windows: Record<string, number | undefined> = {};
	for (const provider of ["poyo", "toapis"] as const) {
		const input = makeInput(provider);
		const reviewed = await api.review("owner", input);
		if (!("token" in reviewed)) throw new Error("Expected Review");
		const claimed = await api.submit("owner", {
			...input,
			token: reviewed.token,
			acceptUnknown: true,
		});
		if (!("jobId" in claimed)) throw new Error(`Expected a ${provider} claim`);
		const row = await db.use((conn) =>
			conn.get<{ window: number }>(
				sql`SELECT poll_deadline-created_at AS window FROM image_job WHERE id=${claimed.jobId}`,
			),
		);
		windows[provider] = row?.window;
	}
	expect(windows).toEqual({ poyo: 300_000, toapis: 300_000 });
});

test("a legacy generation body with ignored fields can replay only an authenticated existing claim", async () => {
	const api = await queue();
	const input = makeInput();
	const reviewed = await api.review("owner", input);
	if (!("token" in reviewed)) throw new Error("Expected generation Review");
	const draft = createSeedreamDraft("poyo");
	const body = {
		draft: {
			...draft,
			prompt,
			displayName: "ignored",
			options: { ...draft.options, colorLabel: "ignored" },
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: true,
		token: reviewed.token,
	};
	expect(parseQueueRequest(body)).toBeNull();
	const replay = parseQueueRequest(body, "submit");
	if (!replay) throw new Error("Expected legacy replay normalization");
	expect(await api.submit("owner", replay)).toEqual({ error: "invalid" });
	expect(posted).toBeEmpty();
	const accepted = await api.submit("owner", {
		...input,
		token: reviewed.token,
		acceptUnknown: true,
	});
	expect(accepted).toHaveProperty("jobId");
	expect(await api.submit("other", replay)).toEqual({ error: "invalid" });
	expect(await api.submit("owner", replay)).toEqual(accepted);
	expect(posted).toHaveLength(1);
	expect(parseQueueRequest({ ...body, operationKey: input.entry.key }, "submit")).toBeNull();
});

test.each(["poyo", "toapis"] as const)(
	"a %s Review permits exactly one accepted generation across concurrent clicks and restart",
	async (provider) => {
		const input = makeInput(provider);
		const api = await queue();
		const review = await api.review("owner", input);
		if ("error" in review) throw new Error("expected Review");
		expect(review).not.toHaveProperty("editDisclosure");
		expect(review.requiresConsent).toBe(true);
		const click = { ...input, token: review.token };
		expect(await api.submit("owner", click)).toEqual({ error: "invalid" });
		click.acceptUnknown = true;
		expect(await api.submit("other", click)).toEqual({ error: "invalid" });
		expect(await api.submit("owner", { ...click, token: `${review.token}0` })).toEqual({
			error: "invalid",
		});
		expect(posted).toHaveLength(0);
		const [one, two] = await Promise.all([api.submit("owner", click), api.submit("owner", click)]);
		expect(one).toEqual(two);
		expect(one).toHaveProperty("jobId");
		expect(posted).toEqual([`fixture-${provider}`]);
		await providerStore(db).remove(provider);
		await db.close();
		db = await openInstallation(dir);
		const reopened = await queue();
		expect(await reopened.submit("owner", click)).toEqual(one);
		expect(await reopened.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const changed = makeInput(provider === "poyo" ? "toapis" : "poyo");
		expect(
			await reopened.submit("owner", { ...changed, token: review.token, acceptUnknown: true }),
		).toEqual({ error: "invalid" });
		expect(posted).toHaveLength(1);
		const rows = await db.use((conn) => conn.all(sql`SELECT * FROM image_job`));
		expect(JSON.stringify(rows)).not.toContain(input.input.prompt);
	},
);

test("a ToAPIs prompt above the current limit can replay only its previously signed claim", async () => {
	const api = await queue();
	const draft = createSeedreamDraft("toapis");
	draft.options.resolution = "2K";
	draft.prompt = "🌿".repeat(5001);
	const body = { draft, count: 1, retryLimit: 0, acceptUnknown: true };
	expect(parseQueueRequest(body)).toBeNull();
	expect(parseQueueRequest(body, "submit")).toBeNull();
	const digest = await installationReviewDigest();
	const id = crypto.randomUUID();
	const terms = "c".repeat(64);
	const wire = {
		model: "doubao-seedream-5-5",
		prompt: draft.prompt,
		size: "2K",
		disable_nsfw: false,
		metadata: { background: "auto", output_format: "png", watermark: false },
	} as const;
	const signed = digest("review-v1", id, terms, "owner", "toapis", wire, 1, 0);
	const token = [id, terms, signed].join(".");
	const replay = parseQueueRequest({ ...body, token }, "submit");
	if (!replay) throw new Error("Missing legacy request");
	expect(replay.request.body).toEqual(wire);
	expect(await api.submit("owner", replay)).toEqual({ error: "invalid" });
	const binding = digest("accepted-v1", signed, true);
	await db.use((conn) =>
		conn.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline)
		VALUES(${id},${binding},'toapis',1,'{}','waiting',1,'doubao-seedream-5-5',300001)`),
	);
	expect(await api.submit("owner", replay)).toEqual({ jobId: id });
	expect(await api.submit("other", replay)).toEqual({ error: "invalid" });
	expect(posted).toBeEmpty();
});

test.each(["null", "image"])(
	"an identical legacy generation replays but unused terms become stale (%s contract)",
	async (shape) => {
		const input = makeInput();
		const api = await queue();
		const review = await api.review("owner", input);
		if ("error" in review) throw new Error("Expected Review.");
		const digest = await installationReviewDigest();
		const id = crypto.randomUUID();
		const terms = digest("review-terms-v1", 1, review.quote, true, null);
		const signature = digest("review-v1", id, terms, "owner", "poyo", input.request.body, 1, 0);
		const click = { ...input, token: [id, terms, signature].join("."), acceptUnknown: true };
		expect(await api.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { deliveryNotice: expect.stringContaining("64 MiB") },
		});
		const binding = digest("accepted-v1", signature, true);
		const contract = shape === "null" ? null : imageJobContract(input.entry.key, null, "png");
		await db.use((tx) =>
			tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline,contract)
	VALUES(${id},${binding},'poyo',1,'{}','waiting',1,'seedream-5.5',300001,${contract})`),
		);
		await providerStore(db).remove("poyo");
		await db.close();
		db = await openInstallation(dir);
		expect(await (await queue()).submit("owner", click)).toEqual({ jobId: id });
		expect(posted).toBeEmpty();
	},
);

test.each(["poyo", "toapis"] as const)(
	"a %s multi-reference edit binds the ordered provider payload and replays after restart",
	async (provider) => {
		const delivered: unknown[] = [];
		const openQueue = () =>
			createSubmissionQueue(
				db,
				providerStore(db).credential,
				async (_id, route, key, request) => {
					delivered.push({ route, key, request });
				},
				async () => ({}),
			);
		const input = makeInput(provider, referenceUrl, secondReferenceUrl);
		const api = await openQueue();
		const review = await api.review("owner", input);
		if ("error" in review) throw new Error("Expected Review.");
		const disclosure = "editDisclosure" in review ? review.editDisclosure : undefined;
		expect(disclosure).toBeArray();
		const text = Array.isArray(disclosure) ? disclosure.join(" ") : "";
		expect(text).toMatch(/reachable.*during processing without cookies or extra headers/i);
		expect(text).not.toMatch(/retention|upstream|signed link/i);
		expect(JSON.stringify(review)).not.toContain(referenceUrl);
		expect(delivered).toBeEmpty();

		const click = { ...input, token: review.token, acceptUnknown: true };
		expect(await api.submit("other", click)).toEqual({ error: "invalid" });
		const changes = [
			makeInput(provider, secondReferenceUrl, referenceUrl),
			makeInput(provider, referenceUrl, secondReferenceUrl.replace("alternate", "other")),
			makeInput(provider, referenceUrl.replace("&v=1&v=2", "&v=2&v=1"), secondReferenceUrl),
			makeInput(provider, referenceUrl, secondReferenceUrl.replace("#layer-id", "#other-layer")),
			makeInput(provider, referenceUrl),
			makeInput(provider, referenceUrl, secondReferenceUrl, `${referenceUrl}-extra`),
			makeInput(provider),
		];
		for (const altered of changes) {
			expect(await api.submit("owner", { ...click, ...altered, token: review.token })).toEqual({
				error: "invalid",
			});
		}
		expect(delivered).toBeEmpty();
		expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toBeEmpty();

		const [first, second] = await Promise.all([
			api.submit("owner", click),
			api.submit("owner", click),
		]);
		expect(first).toHaveProperty("jobId");
		expect(second).toEqual(first);
		expect(delivered).toEqual([
			{ route: provider, key: `fixture-${provider}`, request: input.request },
		]);
		const persisted = JSON.stringify(
			await db.use((conn) => conn.all(sql`SELECT * FROM image_job`)),
		);
		for (const privateMarker of [
			prompt,
			"photo-fixture",
			"private%2Ffan",
			"private%2Bnz",
			"alternate%2Bqy",
			"layer-id",
		]) {
			expect(persisted).not.toContain(privateMarker);
		}
		await providerStore(db).remove(provider);
		await db.close();
		db = await openInstallation(dir);
		const reopened = await openQueue();
		expect(await reopened.submit("owner", click)).toEqual(first);
		for (const altered of changes) {
			expect(await reopened.submit("owner", { ...click, ...altered, token: review.token })).toEqual(
				{ error: "invalid" },
			);
		}
		expect(await reopened.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(delivered).toHaveLength(1);
	},
);

const previousEditDisclosure = {
	poyo: [
		"Queue sends Poyo.ai your prompt and full reference URL, including its path, query with any signature, and fragment. Poyo.ai and its upstream model services may process these inputs and fetch the image.",
		"Keep the image reachable through processing without cookies or extra headers. A signed link may grant access until expiry. A recipient can keep a copy it has already fetched, even after the link expires.",
		"Poyo.ai displays input parameters in task history and retains generation history for three months. The retention period for fetched reference images is unknown.",
	],
	toapis: [
		"Queue sends ToAPIs your prompt and full reference URL, including its path, query with any signature, and fragment. ToAPIs and its upstream model services may process these inputs and fetch the image, including through a fallback for eligible accounts and regions.",
		"Keep the image reachable through processing without cookies or extra headers. A signed link may grant access until expiry. A recipient can keep a copy it has already fetched, even after the link expires.",
		"ToAPIs keeps API call logs for 90 days by default. Retention of submitted URLs and fetched reference images is unspecified.",
	],
};

test.each(["poyo", "toapis"] as const)(
	"after the %s edit upgrade, a claimed single-reference Review replays and an unused one stales",
	async (provider) => {
		const input = makeInput(provider, referenceUrl);
		const previous = await createSubmissionQueue(
			db,
			providerStore(db).credential,
			async (_id, _route, key) => {
				posted.push(key);
			},
			async () => ({}),
			Date.now,
			(route) => previousEditDisclosure[route],
		);
		const acceptedReview = await previous.review("owner", input);
		const unusedReview = await previous.review("owner", input);
		if ("error" in acceptedReview || "error" in unusedReview) throw new Error("Expected Review.");
		const digest = await installationReviewDigest();
		const access = { revision: 1, state: "listed", checkedAt, basis: "snapshot" };
		const oldTerms = digest(
			"edit-review-terms-v1",
			1,
			acceptedReview.quote,
			true,
			null,
			...(provider === "toapis"
				? [
						"https://api.toapis.com",
						access,
						seedreamEligibilityNote,
						seedream55Page.markdownSha256,
						"ToAPIs defaults to 2880 × 2880 (1:1) at 3K without an aspect ratio.",
					]
				: []),
			previousEditDisclosure[provider],
		);
		const { method, url, body } = input.request;
		for (const { token } of [acceptedReview, unusedReview]) {
			const id = token.split(".")[0];
			const signature = digest(
				"edit-review-v1",
				id,
				oldTerms,
				"owner",
				provider,
				method,
				url,
				body,
				1,
				0,
			);
			expect(token).toBe(`${id}.${oldTerms}.${signature}`);
		}
		const acceptedClick = { ...input, token: acceptedReview.token, acceptUnknown: true };
		const accepted = await previous.submit("owner", acceptedClick);
		expect(accepted).toHaveProperty("jobId");

		await db.close();
		db = await openInstallation(dir);
		const upgraded = await queue();
		expect(await upgraded.submit("owner", acceptedClick)).toEqual(accepted);
		expect(
			await upgraded.submit("owner", {
				...makeInput(provider, secondReferenceUrl),
				token: acceptedReview.token,
				acceptUnknown: true,
			}),
		).toEqual({ error: "invalid" });
		expect(await upgraded.submit("owner", { ...acceptedClick, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		const unused = await upgraded.submit("owner", { ...acceptedClick, token: unusedReview.token });
		expect(unused).toMatchObject({
			error: "stale",
			review: { quote: unusedReview.quote, acceptUnknown: false },
		});
		expect(posted).toEqual([`fixture-${provider}`]);
		expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toHaveLength(1);
		if (!("review" in unused)) throw new Error("Expected updated Review.");
		expect(unused.review).toMatchObject({
			editDisclosure: expect.arrayContaining([expect.stringMatching(/image links reachable/i)]),
		});
		expect(
			await upgraded.submit("owner", { ...acceptedClick, token: unused.review.token }),
		).toHaveProperty("jobId");
		expect(posted).toEqual([`fixture-${provider}`, `fixture-${provider}`]);
	},
);

test("changing only the edit disclosure content stales unused consent and preserves a claimed replay", async () => {
	const input = makeInput("poyo", referenceUrl, secondReferenceUrl);
	let disclosure = ["The reference is retained for three months."];
	const openQueue = () =>
		createSubmissionQueue(
			db,
			providerStore(db).credential,
			async () => {
				posted.push("accepted");
			},
			async () => ({}),
			Date.now,
			() => disclosure,
		);
	const api = await openQueue();
	const original = await api.review("owner", input);
	if ("error" in original) throw new Error("Expected Review.");
	expect(original).toMatchObject({ editDisclosure: disclosure });
	disclosure = ["The reference is retained for four months."];
	const result = await api.submit("owner", {
		...input,
		token: original.token,
		acceptUnknown: true,
	});
	expect(result).toMatchObject({
		error: "stale",
		review: { quote: original.quote, editDisclosure: disclosure, acceptUnknown: false },
	});
	expect(posted).toBeEmpty();
	expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toBeEmpty();
	if (!("review" in result)) throw new Error("Expected current Review terms.");
	const fresh = { ...input, token: result.review.token, acceptUnknown: true };
	const accepted = await api.submit("owner", fresh);
	expect(accepted).toHaveProperty("jobId");
	expect(posted).toEqual(["accepted"]);
	await db.close();
	db = await openInstallation(dir);
	disclosure = ["The reference is now retained for twelve months."];
	const reopened = await openQueue();
	expect(await reopened.submit("owner", fresh)).toEqual(accepted);
	expect(posted).toEqual(["accepted"]);
});

test.each(["poyo", "toapis"] as const)(
	"a %s edit quotes one, two, and ten references from its dated bundled rates",
	async (provider) => {
		const feed = await loadBundledPricing(provider);
		if (!feed) throw new Error("Invalid bundled feed.");
		const sourceDate = pricingSourceDate(feed);
		const api = await createSubmissionQueue(
			db,
			providerStore(db).credential,
			async () => {},
			async () => (feed.provider === "poyo" ? { poyo: feed } : { toapis: feed }),
			() => (feed.provider === "poyo" ? poyoConfirmationMs(feed) : Date.parse(sourceDate)) + 100,
		);
		// ToAPIs charges $0.0064 (1.28 credits) per reference on top of the default 3K tier.
		for (const [count, poyoTotal, toapisTotal, toapisUsd] of [
			[1, "8.6", "13.92", "0.0696"],
			[2, "10.2", "15.2", "0.076"],
			[10, "23", "25.44", "0.1272"],
		] as const) {
			const urls = Array.from({ length: count }, (_, index) => `${referenceUrl}-${index}`);
			expect(await api.review("owner", makeInput(provider, ...urls))).toMatchObject({
				quote: {
					status: "known",
					perRequest: provider === "poyo" ? poyoTotal : toapisTotal,
					maxAttempts: 1,
					sourceDate,
					...(provider === "toapis" && {
						usd: { perRequest: toapisUsd, batch: toapisUsd },
						referenceImages: { count, usdEach: "0.0064", approximateCreditsEach: "1.28" },
					}),
				},
				requiresConsent: provider === "toapis",
			});
		}
	},
);

test("removing the reviewed credential before first claim requires a fresh review and sends nothing", async () => {
	const input = makeInput();
	const api = await queue();
	const review = await api.review("owner", input);
	if ("error" in review) throw new Error("expected Review");
	await providerStore(db).remove("poyo");
	expect(await api.submit("owner", { ...input, token: review.token, acceptUnknown: true })).toEqual(
		{ error: "stale" },
	);
	expect(posted).toHaveLength(0);
});

test.each(["remove", "replace"] as const)(
	"a competing %s that commits before claim invalidates already decrypted key material",
	async (change) => {
		const store = providerStore(db);
		const input = makeInput();
		const start = await queue();
		const review = await start.review("owner", input);
		if ("error" in review) throw new Error("Expected Review.");
		const api = await createSubmissionQueue(
			db,
			async (id) => {
				const snapshot = await store.credential(id);
				if (change === "remove") await store.remove(id);
				else await store.save(id, "replacement-key", 124, true, 1);
				return snapshot;
			},
			async () => {
				posted.push("unexpected");
			},
			async () => ({}),
		);
		expect(
			await api.submit("owner", { ...input, token: review.token, acceptUnknown: true }),
		).toMatchObject({ error: "stale" });
		expect(posted).toEqual([]);
	},
);

test.each(["remove", "replace"] as const)(
	"a claim that commits before %s uses only its reviewed key",
	async (change) => {
		const store = providerStore(db);
		const api = await createSubmissionQueue(
			db,
			store.credential,
			async (_id, provider, key) => {
				if (change === "remove") await store.remove(provider);
				else await store.save(provider, "replacement", 124, true, 1);
				posted.push(key);
			},
			async () => ({}),
		);
		const input = makeInput();
		const review = await api.review("owner", input);
		if ("error" in review) throw new Error("Expected Review.");
		const click = { ...input, token: review.token, acceptUnknown: true };
		const claimed = await api.submit("owner", click);
		expect(claimed).toHaveProperty("jobId");
		expect(await api.submit("owner", click)).toEqual(claimed);
		expect(posted).toEqual(["fixture-poyo"]);
	},
);

test("a queued job during replacement validation requires a warning before changing the key", async () => {
	const store = providerStore(db);
	const validating = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const connections = createProviderConnections(store, {
		poyo: async () => {
			validating.resolve();
			await release.promise;
			return { outcome: "accepted", seedream: true };
		},
		toapis: async () => ({ outcome: "unavailable" }),
	});
	const replacement = connections.connect("poyo", "replacement-key");
	await validating.promise;
	const api = await queue();
	const input = makeInput();
	const reviewed = await api.review("owner", input);
	if ("error" in reviewed) throw new Error("Expected Review.");
	await api.submit("owner", { ...input, token: reviewed.token, acceptUnknown: true });
	release.resolve();
	expect(await replacement).toBe("job-warning");
	expect(await connections.remove("poyo")).toBe("job-warning");
	expect(await store.credential("poyo")).toMatchObject({ revision: 1, key: "fixture-poyo" });
	expect(await connections.connect("poyo", "replacement-key", true)).toBe("connected");
});

test("a ToAPIs edit reviewed against an older reference rate is stale at Queue and sends nothing", async () => {
	const reviewed = decodeToapisPricingFeed(toapisRates);
	const seedream = toapisSnapshot.models["doubao-seedream-5-5"];
	const changed = decodeToapisPricingFeed(
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				"doubao-seedream-5-5": { ...seedream, references: { covered: 0, usdEach: "0.008" } },
			},
		}),
	);
	if (!reviewed || !changed) throw new Error("Invalid fixture rate.");
	let feed = reviewed;
	const input = makeInput("toapis", referenceUrl, secondReferenceUrl);
	await db.use((c) =>
		c.run(
			sql`UPDATE provider_inventory SET checked_at=${Date.parse(reviewed.observedAt)} WHERE scope='image'`,
		),
	);
	const api = await createSubmissionQueue(
		db,
		providerStore(db).credential,
		async () => {
			posted.push("accepted");
		},
		async () => ({ toapis: feed }),
		() => Date.parse(reviewed.observedAt) + 100,
	);
	const terms = await api.review("owner", input);
	if ("error" in terms) throw new Error("Expected Review");
	expect(terms.quote).toMatchObject({ perRequest: "15.2" });
	feed = changed;
	expect(
		await api.submit("owner", { ...input, token: terms.token, acceptUnknown: true }),
	).toMatchObject({
		error: "stale",
		review: { quote: { perRequest: "15.84" }, acceptUnknown: false },
	});
	expect(posted).toBeEmpty();
});

test.each(["generate", "edit"] as const)(
	"a known ToAPIs %s rate requires fallback consent and stale rates refresh the Review",
	async (operation) => {
		const feed = decodeToapisPricingFeed(toapisRates);
		if (!feed) throw new Error("Invalid fixture rate.");
		let time = Date.parse(feed.observedAt) + 100;
		const refreshListing = () =>
			db.use((c) =>
				c.run(sql`UPDATE provider_inventory SET checked_at=${time} WHERE scope='image'`),
			);
		await refreshListing();
		let available = true;
		const input =
			operation === "edit"
				? makeInput("toapis", referenceUrl, secondReferenceUrl)
				: makeInput("toapis");
		const api = await createSubmissionQueue(
			db,
			providerStore(db).credential,
			async () => {
				posted.push("accepted");
			},
			async () => (available ? { toapis: feed } : {}),
			() => time,
		);
		const terms = await api.review("owner", input);
		if ("error" in terms) throw new Error("Expected Review");
		expect(terms.quote).toMatchObject({
			status: "known",
			perRequest: operation === "edit" ? "15.2" : "12.64",
			maxAttempts: 1,
		});
		expect(terms.requiresConsent).toBe(true);
		expect(await api.submit("owner", { ...input, token: terms.token })).toEqual({
			error: "invalid",
		});
		available = false;
		expect(
			await api.submit("owner", { ...input, token: terms.token, acceptUnknown: true }),
		).toMatchObject({
			error: "stale",
		});
		available = true;
		time += pricingMaxAgeMs;
		await refreshListing();
		const changed = await api.submit("owner", {
			...input,
			token: terms.token,
			acceptUnknown: true,
		});
		expect(changed).toMatchObject({ error: "stale", review: { acceptUnknown: false } });
		expect(posted).toBeEmpty();
		if (!("review" in changed)) throw new Error("Expected updated review terms.");
		const expired = changed.review;
		expect(expired.quote).toMatchObject({ status: "unknown", reason: "expired-feed" });
		expect(
			await api.submit("owner", { ...input, token: expired.token, acceptUnknown: true }),
		).toHaveProperty("jobId");
		expect(posted).toHaveLength(1);
	},
);

test("the ordered-edit release's signed URL replays only for a durable claim", async () => {
	// Captured with synthetic keys, empty pricing feeds and a local dispatch stub at 3a2432b.
	const terms = "069d582975eb60730f949c8373ebb2469a906e95dac320cf7e0768addcdfb0d8";
	const claimed = "8ae41568-2837-4ec9-b983-dc1a71635208";
	const unused = "f9e639ec-76c7-4ccb-8d22-3ca07d84fd22";
	const originalToken = `${claimed}.${terms}.27509e9726bcdc42f292b3e1af72c9ca5341b0c6916ce27e3ebdd81609680606`;
	const unusedToken = `${unused}.${terms}.0b8a9de8ca4dab2ac90e4c06b9e949d9102399e6b01de93c6736745af59f9dc5`;
	await writeFile(join(dir, providerKeyFilename), Buffer.alloc(32, 24));
	await db.use(async (conn) => {
		await conn.run(sql`UPDATE image_review_key SET secret=${"15".repeat(32)}`);
		await conn.run(sql`UPDATE provider_credential SET revision=1, verified_at=456, seedream=1,
			ciphertext='Nb+iQW0snBXH0Uop0LL+AborL1XtMX4aZE8vvLd1VWlN643LFkuWMfv++qo=' WHERE provider='poyo'`);
		await conn.run(sql`UPDATE provider_credential SET revision=1, verified_at=123, seedream=1,
			ciphertext='3h6COr+RkzokBPV9MXpLCyBRHHTmR5AaDtk7xClcsEDy5lX8iYmydXb6zNeabBhumT8syQ==' WHERE provider='toapis'`);
		await conn.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,poll_deadline)
			VALUES(${claimed},'fc00a5c1397eb184f9aa09aaa345b0e771ae75e46a99deef3aa84429b5f0e873','toapis',1,'{"status":"unknown","reason":"missing-feed","maxAttempts":1}',1,'submitting',1000,'doubao-seedream-5-5',121000)`);
	});
	await db.close();
	db = await openInstallation(dir);
	expect(await providerStore(db).credential("poyo")).toEqual({
		key: "fixture-poyo-key",
		revision: 1,
	});
	const draft = createSeedreamDraft("toapis", "edit");
	draft.prompt = "Make a study in red";
	draft.options.resolution = "2K";
	draft.references = ["second", "first"].map((name) => ({
		kind: "url",
		url: `https://images.example.org/${name}.png`,
		hostname: "images.example.org",
	}));
	const live = parseQueueRequest({ draft, count: 1, retryLimit: 0, acceptUnknown: true });
	if (!live) throw new Error("Expected the pre-registry draft to resolve.");
	const api = await queue();
	expect(await api.submit("owner", { ...live, token: unusedToken })).toEqual({ error: "stale" });
	expect(await api.submit("owner", { ...live, token: originalToken })).toEqual({ jobId: claimed });
	const store = providerStore(db);
	expect(await store.credential("toapis", 1, "toapis-image", "job")).toEqual({
		key: "fixture-global-image-key",
		revision: 1,
		origin: "https://toapis.com",
	});
	expect(
		await store.save(
			"toapis",
			"fixture-global-image-key",
			Date.now(),
			true,
			1,
			false,
			["doubao-seedream-5-5"],
			1,
		),
	).toBe(true);
	const refused = await api.submit("owner", { ...live, token: unusedToken });
	expect(refused).toMatchObject({ error: "stale", review: { acceptUnknown: false, blockers: [] } });
	expect(await api.submit("owner", { ...live, token: originalToken })).toEqual({ jobId: claimed });
	expect(posted).toBeEmpty();
	if (!("review" in refused)) throw new Error("Missing fresh Review.");
	const refreshed = { ...live, token: refused.review.token };
	expect(await api.submit("owner", { ...refreshed, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(await api.submit("owner", refreshed)).toHaveProperty("jobId");
	expect(posted).toEqual(["fixture-global-image-key"]);
});

// Every D4 state but declared. Image Reviews bind no D4 wording yet, so each blocks here,
// including the queueing states, until a slice binds their acknowledgement or disclosure.
const undeclared: FilteringEvidence[] = [
	{ d4: "closed-absent", closedBy: "api" },
	{ d4: "closed-absent", closedBy: "catalog" },
	{ d4: "closed-absent", closedBy: "both" },
	{ d4: "open-absent" },
	{ d4: "open-absent-fixed" },
	{ d4: "declared", catalogOnly: true },
	{ d4: "contradiction" },
	{ d4: "refused" },
	{ d4: "unknown" },
];

test.each([
	["poyo", []],
	["poyo", [referenceUrl]],
	["toapis", []],
	["toapis", [referenceUrl]],
] as const)(
	"a readable %s credential cannot override filtering evidence other than declared (%p)",
	async (provider, urls) => {
		const api = await queue();
		const input = makeInput(provider, ...urls);
		expect(input.entry.evidence).toEqual({ d4: "declared" });
		const approved = await api.review("owner", input);
		if (!("token" in approved)) throw new Error("Expected a compatible contract");
		for (const evidence of undeclared) {
			const blocked = { ...input, entry: { ...input.entry, evidence } };
			expect(await api.review("owner", blocked)).toEqual({ error: "invalid" });
			expect(
				await api.submit("owner", { ...blocked, token: approved.token, acceptUnknown: true }),
			).toEqual({ error: "invalid" });
		}
		expect(posted).toBeEmpty();
		expect(
			await api.submit("owner", { ...input, token: approved.token, acceptUnknown: true }),
		).toHaveProperty("jobId");
		expect(posted).toHaveLength(1);
	},
);

test.each(["poyo", "toapis"] as const)(
	"a %s credential losing access blocks new claims independently of the other route",
	async (provider) => {
		const api = await queue();
		const input = makeInput(provider, referenceUrl);
		const terms = await api.review("owner", input);
		if (!("token" in terms)) throw new Error("Expected eligible credential.");
		if (provider === "toapis") {
			// The replacement key was accepted, but the global image list omitted this model.
			await providerStore(db).save("toapis", "restricted-fixture-key", 124, false, 1);
		} else {
			await db.use((conn) =>
				conn.run(sql`UPDATE provider_credential SET ciphertext='unreadable' WHERE provider='poyo'`),
			);
		}
		if (provider === "toapis") {
			// Any readable ToAPIs key reviews; with no snapshot and no flag it cannot queue.
			expect(await api.review("owner", input)).toMatchObject({
				blockers: ["Check ToAPIs model access."],
			});
			expect(
				await api.submit("owner", { ...input, token: terms.token, acceptUnknown: true }),
			).toMatchObject({ error: "stale", review: { blockers: ["Check ToAPIs model access."] } });
		} else {
			expect(await api.review("owner", input)).toEqual({ error: "stale" });
			expect(
				await api.submit("owner", { ...input, token: terms.token, acceptUnknown: true }),
			).toEqual({ error: "stale" });
		}
		expect(
			await api.review("owner", makeInput(provider === "poyo" ? "toapis" : "poyo")),
		).toHaveProperty("token");
		expect(posted).toBeEmpty();
	},
);

test.each(["generate", "edit"] as const)(
	"Z-Image %s binds one accepted balance-only revision and replays after restart",
	async (operation) => {
		await providerStore(db).save("poyo", "balance-only", 234, false, 1);
		const edit = operation === "edit";
		const operationKey = {
			provider: "poyo",
			model: "z-image",
			route: "POST /api/generate/submit",
			operation: edit ? "reference-image-edit" : "text-to-image",
		};
		const draft = {
			provider: "poyo",
			operation,
			prompt,
			options: edit ? {} : { size: "9:16" },
			references: edit ? [{ kind: "url", url: referenceUrl }] : [],
		};
		const raw = { operationKey, draft, count: 1, retryLimit: 0, acceptUnknown: false };
		const live = parseQueueRequest(raw);
		if (!live) throw new Error("Expected registered Z-Image request");
		for (const change of [
			{ count: 2 },
			{ retryLimit: 1 },
			{ operationKey: undefined },
			{
				operationKey: {
					...operationKey,
					operation: edit ? "text-to-image" : "reference-image-edit",
				},
			},
			{ draft: { ...draft, references: [{ kind: "file", file: {} }] } },
			{ draft: { ...draft, options: { ...draft.options, watermark: false } } },
		])
			expect(parseQueueRequest({ ...raw, ...change })).toBeNull();
		const bundled = await loadBundledPricing("poyo");
		if (bundled?.provider !== "poyo") throw new Error("Expected bundled Poyo rates");
		let now = poyoConfirmationMs(bundled);
		let disclosure = zImageDisclosure(operation);
		const api = await createSubmissionQueue(
			db,
			providerStore(db).credential,
			async (_id, _provider, key) => {
				posted.push(key);
			},
			async () => ({ poyo: bundled }),
			() => now,
			undefined,
			() => disclosure,
		);
		const original = await api.review("owner", live);
		if ("error" in original) throw new Error("Expected known price");
		expect(original.quote).toMatchObject({ status: "known", perRequest: "2" });
		for (const evidence of undeclared) {
			const blocked = { ...live, entry: { ...live.entry, evidence } };
			expect(await api.review("owner", blocked)).toEqual({ error: "invalid" });
			expect(await api.submit("owner", { ...blocked, token: original.token })).toEqual({
				error: "invalid",
			});
		}
		disclosure = [...disclosure, "Updated fixture terms"];
		expect(await api.submit("owner", { ...live, token: original.token })).toMatchObject({
			error: "stale",
		});
		disclosure = zImageDisclosure(operation);
		now = poyoFeedExpiryMs(bundled);
		expect(await api.submit("owner", { ...live, token: original.token })).toMatchObject({
			error: "stale",
			review: { quote: { reason: "expired-feed" }, requiresConsent: true },
		});
		const beforeRotation = await api.review("owner", live);
		if ("error" in beforeRotation) throw new Error("Expected expired Review");
		await providerStore(db).save("poyo", "renewed-balance-only", 235, false, 2);
		expect(
			await api.submit("owner", { ...live, token: beforeRotation.token, acceptUnknown: true }),
		).toMatchObject({ error: "stale" });
		expect(posted).toBeEmpty();
		const review = await api.review("owner", live);
		if ("error" in review) throw new Error("Expected balance-accepted key");
		expect(review).toMatchObject({
			requiresConsent: true,
			disclosure: zImageDisclosure(operation),
		});
		const click = { ...live, token: review.token };
		expect(await api.submit("owner", click)).toEqual({ error: "invalid" });
		click.acceptUnknown = true;
		for (const change of [
			{ options: { size: "16:9" } },
			...(edit ? [{ references: [{ kind: "url", url: secondReferenceUrl }] }] : []),
		]) {
			const changed = parseQueueRequest({ ...raw, draft: { ...draft, ...change } });
			if (!changed) throw new Error("Expected valid changed request");
			expect(
				await api.submit("owner", { ...changed, token: review.token, acceptUnknown: true }),
			).toEqual({ error: "invalid" });
		}
		const results = await Promise.all([api.submit("owner", click), api.submit("owner", click)]);
		expect(results[0]).toHaveProperty("jobId");
		expect(results[1]).toEqual(results[0]);
		expect(posted).toEqual(["renewed-balance-only"]);
		const row = await db.use((conn) => conn.get(sql`SELECT * FROM image_job`));
		expect(row).toMatchObject({ revision: 3, model: "z-image", operation: operationKey.operation });
		for (const privateValue of [prompt, referenceUrl, "balance-only"])
			expect(JSON.stringify(row)).not.toContain(privateValue);
		await providerStore(db).remove("poyo");
		await db.close();
		db = await openInstallation(dir);
		expect(await (await queue()).submit("owner", click)).toEqual(results[0]);
		expect(posted).toHaveLength(1);
	},
);

describe("derived text-to-image rows", () => {
	const derivedPrompt = "A paper crane on a windowsill";
	const rowOf = (model: string) => {
		const found = derivedRows.row({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		});
		if (!found) throw new Error(`${model} is not a queue row.`);
		return found;
	};
	const derivedInput = (
		model: string,
		prompt = derivedPrompt,
		options: Record<string, unknown> = {},
	) => {
		const row = rowOf(model);
		const draft = createDerivedDraft(row);
		const parsed = parseDerivedRequest(
			{
				draft: { ...draft, prompt, options: { ...draft.options, ...options } },
				operationKey: row.key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			},
			"review",
		);
		if (!parsed) throw new Error(`Invalid ${model} request fixture.`);
		return parsed;
	};
	// What a submit click carries: the same body, parsed structurally.
	const click = (input: ReturnType<typeof derivedInput>, token: string, accept = true) => {
		const parsed = parseDerivedRequest(
			{
				draft: input.draft,
				operationKey: input.key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: accept,
				token,
			},
			"submit",
		);
		if (!parsed) throw new Error("Invalid click fixture.");
		return parsed;
	};
	const sent: { key: string; request: unknown }[] = [];
	const derivedQueue = (
		options: Parameters<typeof createSubmissionQueue>[7] = {},
		feeds: () => PricingFeeds = () => ({}),
		now = Date.now,
	) =>
		createSubmissionQueue(
			db,
			providerStore(db).credential,
			async (_id, _provider, key, request) => {
				sent.push({ key, request });
			},
			async () => feeds(),
			now,
			undefined,
			undefined,
			options,
		);
	const withRow = (model: string, change: (row: ImageQueueRow) => ImageQueueRow | undefined) => ({
		row: (key: QueueKey) => (key.model === model ? change(rowOf(model)) : derivedRows.row(key)),
		schemas: derivedRows.schemas,
	});
	beforeEach(() => {
		sent.length = 0;
	});

	test("a claimed Wan request without a size replays after restart without consulting the new contract", async () => {
		const model = "wan-2.7-image";
		const input = derivedInput(model);
		const old = { ...input, draft: { ...input.draft, options: { n: 1 } } };
		const api = await derivedQueue();
		const sign = await installationReviewDigest();
		const id = crypto.randomUUID();
		const terms = "c".repeat(64);
		const signed = sign("derived-review-v1", id, terms, "owner", old.key, old.draft, 1, 0);
		const token = [id, terms, signed].join(".");
		const replay = click(old, token);
		expect(await api.submit("owner", replay)).toHaveProperty("error");
		const binding = sign("accepted-v1", signed, true);
		await db.use((conn) =>
			conn.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,poll_deadline)
			VALUES(${id},${binding},'poyo',1,'{}','waiting',1,${model},300001)`),
		);
		await db.close();
		db = await openInstallation(dir);
		const current = await derivedQueue({ rows: withRow(model, () => undefined) });
		expect(await current.submit("owner", replay)).toEqual({ jobId: id });
		expect(await current.submit("owner", click(input, token))).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);
	});

	test("a Wan Review goes stale before dispatch when its price expires or its manual changes", async () => {
		const input = derivedInput("wan-2.7-image-pro", derivedPrompt, { size: "1024x576" });
		const feed = await loadBundledPricing("poyo");
		const basis = decodePoyoBasis(bundledBasis);
		if (feed?.provider !== "poyo" || !basis) throw new Error("Missing bundled pricing");
		let now = poyoConfirmationMs(feed);
		const feeds = () => ({ poyo: feed, poyoBasis: basis });
		const api = await derivedQueue({}, feeds, () => now);
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Missing Wan Review");
		expect(review.quote).toMatchObject({ status: "known", perRequest: "10.5" });
		const request = click(input, review.token, false);
		const repinned = await derivedQueue({ manualPins: {} }, feeds, () => now);
		expect(await repinned.submit("owner", request)).toMatchObject({ error: "stale" });
		now = poyoFeedExpiryMs(feed);
		expect(await api.submit("owner", request)).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { reason: "expired-feed" } },
		});
		const expired = await api.review("owner", input);
		if (!("token" in expired)) throw new Error("Missing renewed Review");
		expect(await api.submit("owner", click(input, expired.token, false))).toEqual({
			error: "invalid",
		});
		expect(sent).toEqual([]);
	});

	test.each(["flux-dev", "flux-schnell"] as const)(
		"%s binds each exact size, unknown cost and disclosure to a single claim",
		async (model) => {
			const feed = await loadBundledPricing("poyo");
			const basis = decodePoyoBasis(bundledBasis);
			if (feed?.provider !== "poyo" || !basis) throw new Error("Missing bundled pricing");
			const api = await derivedQueue(
				{},
				() => ({ poyo: feed, poyoBasis: basis }),
				() => poyoConfirmationMs(feed),
			);
			const sign = await installationReviewDigest();
			expect(derivedInput(model).draft.options.size).toBe("1:1");
			for (const size of ["1:1", "1:1 HD", "4:3", "3:4", "16:9", "9:16"]) {
				const input = derivedInput(model, derivedPrompt, { size });
				const review = await api.review("owner", input);
				if (!("token" in review)) throw new Error("Expected Review.");
				expect(review.requiresConsent).toBe(true);
				expect(review.quote).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
				expect(review.requiresAcknowledgement).toBe(false);
				expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
				expect(review.wording.gallery).toBe(galleryStatement);
				const body = {
					model,
					input: {
						prompt: derivedPrompt,
						output_format: "png",
						size,
						n: 1,
						enable_safety_checker: false,
					},
				};
				const manual = currentManualPins[model];
				expect(review.token.split(".")[1]).toBe(
					sign(
						"derived-terms-v1",
						1,
						review.quote,
						true,
						feed,
						basis,
						manual,
						body,
						imageContract(input.key),
						review.wording,
					),
				);
				const changed = derivedInput(model, derivedPrompt, {
					size: size === "1:1" ? "1:1 HD" : "1:1",
				});
				const before = sent.length;
				expect(await api.submit("owner", click(changed, review.token))).toEqual({
					error: "invalid",
				});
				if (size === "1:1 HD")
					expect(await api.submit("owner", click(input, review.token, false))).toEqual({
						error: "invalid",
					});
				expect(sent).toHaveLength(before);
				const accepted = click(input, review.token);
				const claim = await api.submit("owner", accepted);
				expect(claim).toHaveProperty("jobId");
				if (size === "1:1 HD") expect(await api.submit("owner", accepted)).toEqual(claim);
				expect(sent).toHaveLength(before + 1);
				expect((sent[before].request as { body: unknown }).body).toEqual(body);
			}
		},
	);

	test("a declared row queues one POST on a balance-verified key and stores its contract", async () => {
		expect(await providerStore(db).save("poyo", "fixture-poyo", 124, false, 1)).toBe(true);
		const api = await derivedQueue();
		const input = derivedInput("seedream-4.5");
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
		expect(review.requiresConsent).toBe(true);
		expect(review.quote).toMatchObject({ status: "unknown" });
		expect(review.wording).toEqual(derivedWording(rowOf("seedream-4.5")));
		expect(review.wording.d4).toEqual([]);
		expect(await api.submit("owner", click(input, review.token, false))).toEqual({
			error: "invalid",
		});
		const claimed = await api.submit("owner", click(input, review.token));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
		expect(sent).toEqual([{ key: "fixture-poyo", request: input.request }]);
		const job = await db.use((conn) =>
			conn.get<{ model: string; operation: string; contract: string; window: number }>(
				sql`SELECT model, operation, contract, poll_deadline-created_at AS window FROM image_job WHERE id=${claimed.jobId}`,
			),
		);
		// A derived Poyo.ai claim records the 300 s image window.
		expect(job).toMatchObject({
			model: "seedream-4.5",
			operation: "text-to-image",
			window: 300_000,
		});
		expect(JSON.parse(job?.contract ?? "")).toMatchObject({
			operationKey: rowOf("seedream-4.5").key,
			rowDigest: imageContract(rowOf("seedream-4.5").key),
			formats: { sent: null, expected: null },
		});
		// Shipped Seedream 5.5 still needs the key's Seedream check.
		const seedream = await api.review("owner", makeInput("poyo"));
		expect(seedream).toEqual({ error: "stale" });
	});

	test("an open-absent row queues only with its bound disclosure and sends the D4 field as false", async () => {
		const input = derivedInput("flux-dev");
		const api = await derivedQueue();
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
		const withoutDisclosure = await derivedQueue({
			wording: (row) => ({ ...derivedWording(row), d4: [] }),
		});
		expect(await withoutDisclosure.review("owner", input)).toEqual({ error: "invalid" });
		expect(await withoutDisclosure.submit("owner", click(input, review.token))).toEqual({
			error: "invalid",
		});
		expect(sent).toEqual([]);
		expect(await api.submit("owner", click(input, review.token))).toHaveProperty("jobId");
		expect(sent).toHaveLength(1);
		expect(
			(sent[0].request as { body: { input: Record<string, unknown> } }).body.input,
		).toMatchObject({
			n: 1,
			enable_safety_checker: false,
		});
	});

	test("a derived Review and a new claim refuse every D4 state without reviewed wording", async () => {
		// The server keeps the queueing allowlist beside the projection's gate: an open-absent-fixed
		// row binds its own disclosure, yet no state outside queueingD4 queues.
		const input = derivedInput("flux-dev");
		const review = await (await derivedQueue()).review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		const states: FilteringEvidence[] = [
			{ d4: "open-absent-fixed" },
			{ d4: "contradiction" },
			{ d4: "refused" },
			{ d4: "unknown" },
		];
		for (const d4 of states) {
			// The default wording binds each state's own acknowledgement or disclosure.
			const api = await derivedQueue({ rows: withRow("flux-dev", (row) => ({ ...row, d4 })) });
			expect([d4.d4, await api.review("owner", input)]).toEqual([d4.d4, { error: "invalid" }]);
			expect([d4.d4, await api.submit("owner", click(input, review.token))]).toEqual([
				d4.d4,
				{ error: "invalid" },
			]);
		}
		expect(sent).toEqual([]);
	});

	describe("closed-absent rows (D4 acknowledgement)", () => {
		const closed = (closedBy: "api" | "catalog" | "both" = "both", catalogOnly = false) =>
			withRow("seedream-4.5", (row) => ({
				...row,
				d4: { d4: "closed-absent", closedBy, ...(catalogOnly && { catalogOnly: true as const }) },
			}));
		/** A submit click as the browser sends it, with or without the acknowledgement. */
		const acknowledged = (input: ReturnType<typeof derivedInput>, token: string, ack: unknown) =>
			parseDerivedRequest(
				{
					draft: input.draft,
					operationKey: input.key,
					count: 1,
					retryLimit: 0,
					acceptUnknown: true,
					...(ack !== undefined && { acknowledgeD4: ack }),
					token,
				},
				"submit",
			);
		const reviewed = async (rows = closed()) => {
			const api = await derivedQueue({ rows });
			const input = { ...derivedInput("seedream-4.5"), row: undefined };
			const review = await api.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			return { api, input, review };
		};
		beforeEach(async () => {
			expect(await providerStore(db).save("poyo", "fixture-poyo", 124, false, 1)).toBe(true);
		});

		test("the acknowledgement parses only as true, and only on a submit", () => {
			const input = derivedInput("seedream-4.5");
			expect(acknowledged(input, "token", true)?.acknowledgeD4).toBe(true);
			expect(acknowledged(input, "token", undefined)?.acknowledgeD4).toBe(false);
			for (const value of [false, "true", 1, null])
				expect(acknowledged(input, "token", value)).toBeNull();
			const body = {
				draft: input.draft,
				operationKey: input.key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			};
			expect(parseDerivedRequest({ ...body, acknowledgeD4: true }, "review")).toBeNull();
			expect(parseDerivedRequest(body, "review")).not.toBeNull();
		});

		test("Review admits the row and asks for the acknowledgement, which names the closing source", async () => {
			const { review } = await reviewed();
			expect(review.requiresAcknowledgement).toBe(true);
			expect(review.wording.d4).toEqual([d4Acknowledgement("both")]);
			const catalogOnly = await reviewed(closed("catalog", true));
			expect(catalogOnly.review.wording.d4).toEqual([
				d4Acknowledgement("catalog"),
				catalogOnlyNote,
			]);
			expect(catalogOnly.review.wording.d4[0]).toContain("Poyo.ai's catalog schema");
			const declared = await (await derivedQueue()).review("owner", derivedInput("seedream-4.5"));
			expect("token" in declared && declared.requiresAcknowledgement).toBe(false);
		});

		test("without the acknowledgement a submit sends nothing; with it, the body omits the D4 field", async () => {
			const { api, input, review } = await reviewed();
			expect(
				await api.submit("owner", acknowledged(input, review.token, undefined) as never),
			).toEqual({
				error: "invalid",
			});
			expect(sent).toEqual([]);
			const claimed = await api.submit("owner", acknowledged(input, review.token, true) as never);
			expect(claimed).toHaveProperty("jobId");
			expect(sent).toHaveLength(1);
			const body = (sent[0].request as { body: { input: Record<string, unknown> } }).body.input;
			expect(body).not.toHaveProperty("enable_safety_checker");
			const row = rowOf("seedream-4.5");
			expect(validateBody(derivedRows.schemas(row.key) as RowSchemas, body, reviewedRules)).toEqual(
				[],
			);
			// The claim replays from storage after a re-pin removes its row.
			const removed = await derivedQueue({ rows: withRow("seedream-4.5", () => undefined) });
			expect(
				await removed.submit("owner", acknowledged(input, review.token, true) as never),
			).toEqual(claimed);
			// A replay without the acknowledgement binds another claim and is refused.
			expect(
				await api.submit("owner", acknowledged(input, review.token, undefined) as never),
			).toEqual({
				error: "invalid",
			});
			expect(sent).toHaveLength(1);
		});

		test("the acknowledgement is refused on a new claim of a declared or open-absent row", async () => {
			for (const model of ["seedream-4.5", "flux-dev"]) {
				const api = await derivedQueue();
				const input = derivedInput(model);
				const review = await api.review("owner", input);
				if (!("token" in review)) throw new Error("Expected Review.");
				expect(await api.submit("owner", acknowledged(input, review.token, true) as never)).toEqual(
					{
						error: "invalid",
					},
				);
			}
			expect(sent).toEqual([]);
		});

		test("translation checks both serialized schemas, including source default and the closed envelope", () => {
			const model = "poyo-ai/image-translator";
			const key = {
				provider: "poyo",
				model,
				route: "POST /api/generate/submit",
				operation: "image-translation",
			} as const;
			const schemas = derivedRows.schemas(key);
			if (!schemas || "top" in schemas || !schemas.rest)
				throw new Error("Missing translator schemas");
			const input = { image_urls: [referenceUrl], target_language: "ja" };
			const valid = (change: Record<string, unknown>, top: Record<string, unknown> = {}) =>
				validDerivedBody(key, schemas, {
					method: "POST",
					url: "https://api.poyo.ai/api/generate/submit",
					body: { model, input: { ...input, ...change }, ...top },
				});
			for (const change of [
				{},
				{ source_language: "auto" },
				{ source_language: "ja" },
				{ image_urls: ["http://media.example.org/input.jpg"] },
			])
				expect(valid(change)).toBe(true);
			for (const change of [
				{ target_language: "auto" },
				{ source_language: "JA" },
				{ source_language: "zh-CN" },
				{ target_language: "" },
				{ target_language: 1 },
				{ prompt: "" },
				{ n: 1 },
				{ enable_safety_checker: false },
				{ protect_text: 0 },
				{ synthesis_on_image: 1 },
				{ translate_on_image: 1 },
				{ callback_url: referenceUrl },
				{ image_urls: [] },
				{ image_urls: [{ file_url: referenceUrl }] },
				{ image_urls: [referenceUrl, secondReferenceUrl] },
				{ image_urls: ["file"] },
				{ image_urls: ["https://localhost/input.jpg"] },
			])
				expect(valid(change), JSON.stringify(change)).toBe(false);
			expect(validateBody(schemas, { image_urls: [referenceUrl] }, reviewedRules)).not.toEqual([]);
			for (const top of [
				{ callback_url: referenceUrl },
				{ model: "another-model" },
				{ file: referenceUrl },
			])
				expect(valid({}, top)).toBe(false);
		});

		test("translation signs languages, URL and 10-credit quote, requires D4, then replays after restart and re-pin", async () => {
			const model = "poyo-ai/image-translator";
			const key = {
				provider: "poyo",
				model,
				route: "POST /api/generate/submit",
				operation: "image-translation",
			} as const;
			const row = derivedRows.row(key);
			const feed = await loadBundledPricing("poyo");
			const basis = decodePoyoBasis(bundledBasis);
			if (!row || feed?.provider !== "poyo" || !basis) throw new Error("Missing translator");
			const draft = {
				...createDerivedDraft(row),
				options: { source_language: "auto", target_language: "ja" },
				references: [{ kind: "url" as const, url: referenceUrl }],
			};
			const body = { draft, operationKey: key, count: 1, retryLimit: 0, acceptUnknown: false };
			const input = parseDerivedRequest(body, "review");
			if (!input) throw new Error("Missing translation Review");
			let now = poyoFeedExpiryMs(feed) - 1000;
			let feeds: PricingFeeds = { poyo: feed, poyoBasis: basis };
			const api = await derivedQueue(
				{},
				() => feeds,
				() => now,
			);
			const reviewed = await api.review("owner", input);
			if ("error" in reviewed) throw new Error("Missing Review");
			expect(reviewed).toMatchObject({
				requiresConsent: false,
				requiresAcknowledgement: true,
				quote: { status: "known", perRequest: "10" },
			});
			const request = { ...body, token: reviewed.token, acknowledgeD4: true };
			const submit = (value: Record<string, unknown>) => {
				const parsed = parseDerivedRequest(value, "submit");
				if (!parsed) throw new Error("Expected submit shape");
				return parsed;
			};
			const accepted = submit(request);
			for (const changed of [
				{ ...body, token: reviewed.token },
				...[
					{ options: { ...draft.options, target_language: "fr" } },
					{ options: { ...draft.options, source_language: "ja" } },
					{ references: [{ kind: "url", url: secondReferenceUrl }] },
				].map((change) => ({ ...request, draft: { ...draft, ...change } })),
			])
				expect(await api.submit("owner", submit(changed))).toHaveProperty("error");
			feeds = { poyo: feed };
			expect(await api.submit("owner", accepted)).toMatchObject({
				error: "stale",
				review: { requiresConsent: true },
			});
			feeds = { poyo: feed, poyoBasis: basis };
			now += 1000;
			const expired = await api.submit("owner", accepted);
			expect(expired).toMatchObject({
				error: "stale",
				review: { requiresConsent: true, quote: { status: "unknown", reason: "expired-feed" } },
			});
			if (!("review" in expired) || !expired.review) throw new Error("Expected a renewed review");
			const unknown = { ...request, token: expired.review.token };
			expect(await api.submit("owner", submit(unknown))).toMatchObject({ error: "invalid" });
			expect(sent).toEqual([]);
			const click = submit({ ...unknown, acceptUnknown: true });
			const result = await api.submit("owner", click);
			expect(result).toHaveProperty("jobId");
			expect(sent).toHaveLength(1);
			expect(sent[0].request).toEqual({
				method: "POST",
				url: "https://api.poyo.ai/api/generate/submit",
				body: { model, input: { image_urls: [referenceUrl], target_language: "ja" } },
			});
			await db.close();
			db = await openInstallation(dir);
			const reopened = await derivedQueue({
				rows: { row: () => undefined, schemas: () => undefined },
			});
			expect(await reopened.submit("owner", click)).toEqual(result);
			expect(sent).toHaveLength(1);
		});

		test("bria-rmbg-3.0 removes the background of one public URL in one acknowledged POST", async () => {
			const key = {
				provider: "poyo" as const,
				model: "bria-rmbg-3.0",
				route: "POST /api/generate/submit" as const,
				operation: "image-background-removal" as const,
			};
			const row = derivedRows.row(key) as ImageQueueRow;
			const body = (extra: Record<string, unknown> = {}) => ({
				draft: {
					...createDerivedDraft(row),
					references: [{ kind: "url", url: "https://media.example.com/portrait.png" }],
				},
				operationKey: key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
				...extra,
			});
			const input = parseDerivedRequest(body(), "review");
			if (!input) throw new Error("Invalid bria fixture.");
			const api = await derivedQueue();
			const review = await api.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			expect(review.requiresAcknowledgement).toBe(true);
			const click = parseDerivedRequest(
				body({ token: review.token, acceptUnknown: true, acknowledgeD4: true }),
				"submit",
			);
			expect(await api.submit("owner", click as never)).toHaveProperty("jobId");
			expect(sent).toHaveLength(1);
			// The empty optional prompt is left out, and so is the D4 field.
			expect((sent[0].request as { body: unknown }).body).toEqual({
				model: "bria-rmbg-3.0",
				input: { image_urls: ["https://media.example.com/portrait.png"] },
			});
		});

		test("a changed acknowledgement makes an unclaimed Review stale", async () => {
			const { input, review } = await reviewed();
			const changed = await derivedQueue({
				rows: closed(),
				wording: (row) => ({
					...derivedWording(row),
					d4: [...derivedWording(row).d4, "Another sentence."],
				}),
			});
			expect(
				await changed.submit("owner", acknowledged(input, review.token, true) as never),
			).toMatchObject({
				error: "stale",
			});
			expect(sent).toEqual([]);
		});
	});

	test("a changed body, wording, Gallery statement, contract digest or credential revision is stale", async () => {
		const input = derivedInput("flux-dev");
		const review = await (await derivedQueue()).review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		const variants: Parameters<typeof createSubmissionQueue>[7][] = [
			{ rows: withRow("flux-dev", (row) => ({ ...row, count: null })) },
			{ contracts: () => "0".repeat(64) },
			{ wording: (row) => ({ ...derivedWording(row), samePath: "Another sentence." }) },
			{ wording: (row) => ({ ...derivedWording(row), gallery: "Gallery saves anything." }) },
			{ wording: (row) => ({ ...derivedWording(row), access: "Another access note." }) },
			// A changed billed-tier line (gpt-image-2.5/2.6 Flare and Sunburst) is bound the same way.
			{
				wording: (row, options) => ({
					...derivedWording(row, options),
					tier: "Poyo.ai bills this size at the 4K tier.",
				}),
			},
			{
				wording: (row) => ({
					...derivedWording(row),
					d4: [d4Disclosure("poyo"), "Another bound sentence."],
				}),
			},
		];
		for (const options of variants) {
			const result = await (await derivedQueue(options)).submit(
				"owner",
				click(input, review.token),
			);
			expect(result).toMatchObject({ error: "stale" });
		}
		expect(await providerStore(db).save("poyo", "fixture-poyo", 125, true, 1)).toBe(true);
		expect(await (await derivedQueue()).submit("owner", click(input, review.token))).toMatchObject({
			error: "stale",
		});
		expect(sent).toEqual([]);
		expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toEqual([]);
	});

	test("raising Gallery's limit stales an unclaimed Review bound to the old statement, and a claimed one replays", async () => {
		const before = await derivedQueue({
			wording: (row) => ({
				...derivedWording(row),
				gallery:
					"Gallery saves images up to 16 megapixels. A completed billable image over that stays with the provider.",
			}),
		});
		const claimedInput = derivedInput("flux-dev");
		const waitingInput = derivedInput("flux-dev", "A second paper crane");
		const [claimedReview, waitingReview] = await Promise.all([
			before.review("owner", claimedInput),
			before.review("owner", waitingInput),
		]);
		if (!("token" in claimedReview) || !("token" in waitingReview))
			throw new Error("Expected Reviews.");
		const claimed = await before.submit("owner", click(claimedInput, claimedReview.token));
		if (!("jobId" in claimed)) throw new Error("Expected a claim.");
		expect(sent).toHaveLength(1);
		const after = await derivedQueue();
		expect(derivedWording(rowOf("flux-dev")).gallery).toContain("up to 20 megapixels");
		expect(await after.submit("owner", click(waitingInput, waitingReview.token))).toMatchObject({
			error: "stale",
		});
		expect(await after.submit("owner", click(claimedInput, claimedReview.token))).toEqual(claimed);
		expect(sent).toHaveLength(1);
	});

	test("the 8K statement stales an unclaimed Kling Review bound to the 20 MP statement, a claimed one replays, and a standard row's Review stays valid", async () => {
		const kling = (model: string) => model === "kling-4.0-image";
		// Kling's rows are closed-absent, so its click carries the D4 acknowledgement.
		const acknowledged = (input: ReturnType<typeof derivedInput>, token: string) => {
			const parsed = parseDerivedRequest(
				{
					draft: input.draft,
					operationKey: input.key,
					count: 1,
					retryLimit: 0,
					acceptUnknown: true,
					acknowledgeD4: true,
					token,
				},
				"submit",
			);
			if (!parsed) throw new Error("Invalid click fixture.");
			return parsed;
		};
		// Before G13b, Kling's rows stated the standard 20 MP limit.
		const before = await derivedQueue({
			wording: (row) => ({
				...derivedWording(row),
				...(kling(row.key.model) && { gallery: galleryStatement }),
			}),
		});
		const claimedInput = derivedInput("kling-4.0-image");
		const waitingInput = derivedInput("kling-4.0-image", "A second paper crane");
		const standardInput = derivedInput("flux-dev");
		const [claimedReview, waitingReview, standardReview] = await Promise.all([
			before.review("owner", claimedInput),
			before.review("owner", waitingInput),
			before.review("owner", standardInput),
		]);
		if (!("token" in claimedReview) || !("token" in waitingReview) || !("token" in standardReview))
			throw new Error("Expected Reviews.");
		expect(claimedReview.wording.gallery).toBe(galleryStatement);
		const claimed = await before.submit("owner", acknowledged(claimedInput, claimedReview.token));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
		expect(sent).toHaveLength(1);
		const after = await derivedQueue();
		expect(derivedWording(rowOf("kling-4.0-image")).gallery).toBe(largeGalleryStatement);
		expect(
			await after.submit("owner", acknowledged(waitingInput, waitingReview.token)),
		).toMatchObject({ error: "stale" });
		expect(await after.submit("owner", acknowledged(claimedInput, claimedReview.token))).toEqual(
			claimed,
		);
		expect(sent).toHaveLength(1);
		// flux-dev's statement and so its digest are unchanged: its Review still queues.
		expect(await after.submit("owner", click(standardInput, standardReview.token))).toHaveProperty(
			"jobId",
		);
		expect(sent).toHaveLength(2);
	});

	test("a claimed Review replays after a re-pin removes or narrows its row; an unclaimed one is stale", async () => {
		const api = await derivedQueue();
		const claimedInput = derivedInput("flux-dev");
		const waitingInput = derivedInput("flux-dev", "A second paper crane");
		const [claimedReview, waitingReview] = await Promise.all([
			api.review("owner", claimedInput),
			api.review("owner", waitingInput),
		]);
		if (!("token" in claimedReview) || !("token" in waitingReview))
			throw new Error("Expected Reviews.");
		const claimed = await api.submit("owner", click(claimedInput, claimedReview.token));
		if (!("jobId" in claimed)) throw new Error("Expected a claim.");
		expect(sent).toHaveLength(1);
		const removed = await derivedQueue({ rows: withRow("flux-dev", () => undefined) });
		const narrowed = await derivedQueue({
			rows: withRow("flux-dev", (row) => ({
				...row,
				fields: row.fields.map((field) =>
					field.wire === "output_format"
						? { ...field, values: ["jpeg"], preselect: "jpeg" }
						: field,
				),
			})),
		});
		for (const repinned of [removed, narrowed]) {
			expect(await repinned.submit("owner", click(claimedInput, claimedReview.token))).toEqual(
				claimed,
			);
			expect(
				await repinned.submit("owner", click(waitingInput, waitingReview.token)),
			).toMatchObject({ error: "stale" });
		}
		expect(sent).toHaveLength(1);
	});

	test("a derived image Review follows its own manual re-pin and a claimed Review still replays", async () => {
		const unrelated = derivedInput("flux-3-klein");
		const previous = await derivedQueue({
			manualPins: {
				[unrelated.key.model]: currentManualPins["flux-3-klein"],
				"flux-dev": "113218b643e24480447f09bbff3d1a5c159e11261e556c9fde93d27dc9161a93",
			},
		});
		const current = await derivedQueue();
		const waiting = derivedInput("flux-dev");
		const review = await previous.review("owner", waiting);
		const otherReview = await previous.review("owner", unrelated);
		if (!("token" in review) || !("token" in otherReview)) throw new Error("Expected Review.");

		const unused = click(waiting, review.token);
		expect(await current.submit("owner", unused)).toMatchObject({
			error: "stale",
			review: { token: expect.any(String) },
		});
		expect(sent).toHaveLength(0);

		const claimed = await previous.submit("owner", unused);
		expect(claimed).toMatchObject({ jobId: expect.any(String) });
		expect(await current.submit("owner", unused)).toEqual(claimed);
		expect(sent).toHaveLength(1);
		expect(await current.submit("owner", click(unrelated, otherReview.token))).toMatchObject({
			jobId: expect.any(String),
		});
		expect(sent).toHaveLength(2);
	});

	test("a derived row with a paired rate shows its estimate in place of consent", async () => {
		const feed = decodePoyoPricingFeed(pair.feed);
		const basis = decodePoyoBasis(pair.basis);
		if (!feed || !basis) throw new Error("The basis fixture does not decode.");
		const time = Date.parse(feed.confirmedAt) + 1000;
		let feeds: PricingFeeds = { poyo: feed, poyoBasis: basis };
		const api = await derivedQueue(
			{},
			() => feeds,
			() => time,
		);
		const input = derivedInput("gpt-4o-image");
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		expect(review.quote).toMatchObject({ status: "known", perRequest: "4", maxAttempts: 1 });
		expect(review.requiresConsent).toBe(false);
		// The same Review without the basis is unknown-price again, so the claim is stale.
		feeds = { poyo: feed };
		const unpaired = await api.submit("owner", click(input, review.token, false));
		expect(unpaired).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { status: "unknown", reason: "rate-unavailable" } },
		});
		feeds = { poyo: feed, poyoBasis: basis };
		expect(await api.submit("owner", click(input, review.token, false))).toHaveProperty("jobId");
		expect(sent).toHaveLength(1);
	});

	test("a derived quote that expires between Review and Queue goes stale with zero POSTs", async () => {
		const feed = decodePoyoPricingFeed(pair.feed);
		const basis = decodePoyoBasis(pair.basis);
		if (!feed || !basis) throw new Error("The basis fixture does not decode.");
		let time = poyoFeedExpiryMs(feed) - 1000;
		const api = await derivedQueue(
			{},
			() => ({ poyo: feed, poyoBasis: basis }),
			() => time,
		);
		// The pair fixture prices kling-o3-image at 1K and 2K only, so this draft leaves G16's 4K.
		const input = derivedInput("kling-o3-image", undefined, { resolution: "2K" });
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		expect(review.quote).toMatchObject({ status: "known", perRequest: "3.5" });
		time += 1000;
		const expired = await api.submit("owner", click(input, review.token, false));
		expect(expired).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, quote: { status: "unknown", reason: "expired-feed" } },
		});
		expect(sent).toEqual([]);
	});

	describe("a published maximum (G7c)", () => {
		const feed = decodePoyoPricingFeed(g7cFixture) as PoyoPricingFeed;
		const flare = rowOf("gpt-image-2.5-flare");
		const basis = {
			revision: feed.revision,
			feedSha256: "0".repeat(64),
			digests: { [flare.rateKey as string]: flare.basis },
		};
		/** The Flare submit click: closed-absent, so it carries the acknowledgement. */
		const flareClick = (input: ReturnType<typeof derivedInput>, token: string) => {
			const parsed = parseDerivedRequest(
				{
					draft: input.draft,
					operationKey: input.key,
					count: 1,
					retryLimit: 0,
					acceptUnknown: false,
					acknowledgeD4: true,
					token,
				},
				"submit",
			);
			if (!parsed) throw new Error("Invalid Flare click fixture.");
			return parsed;
		};
		beforeEach(async () => {
			await providerStore(db).save("poyo", "fixture-poyo", 124, false, 1);
		});

		test("Flare's reserve needs no unknown-price consent, and the job stores it with accepted_unknown 0", async () => {
			const time = Date.parse(feed.confirmedAt) + 1000;
			const api = await derivedQueue(
				{},
				() => ({ poyo: feed, poyoBasis: basis }),
				() => time,
			);
			const input = derivedInput("gpt-image-2.5-flare");
			expect(input.request?.body.input).toMatchObject({
				size: "1:1",
				// The largest tier (G16).
				resolution: "4K",
				quality: "high",
			});
			const review = await api.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			expect(review.quote).toMatchObject({
				status: "maximum",
				perRequest: "35.64",
				maxAttempts: 1,
			});
			expect(review.requiresConsent).toBe(false);
			const claimed = await api.submit("owner", flareClick(input, review.token));
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			expect(sent).toHaveLength(1);
			const job = await db.use((conn) =>
				conn.get<{ quote: string; accepted_unknown: number }>(
					sql`SELECT quote, accepted_unknown FROM image_job WHERE id=${claimed.jobId}`,
				),
			);
			expect(job?.accepted_unknown).toBe(0);
			expect(job?.quote).toContain('"status":"maximum"');
			expect(JSON.parse(job?.quote ?? "")).toEqual(review.quote);
		});

		test("a URL-only grok-imagine-image-2.0 edit at 2K medium with 3 references quotes 22 without consent", async () => {
			const grok = derivedRows.row({
				...flare.key,
				model: "grok-imagine-image-2.0",
				operation: "reference-image-edit",
			}) as ImageQueueRow;
			const time = Date.parse(feed.confirmedAt) + 1000;
			const digests = { [grok.rateKey as string]: grok.basis };
			const api = await derivedQueue(
				{},
				() => ({ poyo: feed, poyoBasis: { ...basis, digests } }),
				() => time,
			);
			const references = [1, 2, 3].map((index) => ({
				kind: "url" as const,
				url: `https://media.example.com/grok-${index}.png`,
			}));
			const draft = {
				...createDerivedDraft(grok, derivedPrompt),
				options: { ...createDerivedDraft(grok).options, resolution: "2K", quality: "medium" },
				references,
			};
			const body = (extra: Record<string, unknown>) =>
				parseDerivedRequest(
					{
						draft,
						operationKey: grok.key,
						count: 1,
						retryLimit: 0,
						acceptUnknown: false,
						...extra,
					},
					"token" in extra ? "submit" : "review",
				);
			const input = body({});
			if (!input) throw new Error("Invalid grok edit fixture.");
			const review = await api.review("owner", input);
			if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
			// 2K medium at 16 credits plus 3 references at 2 each.
			expect(review.quote).toMatchObject({ status: "known", perRequest: "22" });
			expect(review.requiresConsent).toBe(false);
			const click = body({
				token: review.token,
				...(grok.d4.d4 === "closed-absent" && { acknowledgeD4: true }),
			});
			if (!click) throw new Error("Invalid grok click fixture.");
			const claimed = await api.submit("owner", click);
			if (!("jobId" in claimed))
				throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
			const job = await db.use((conn) =>
				conn.get<{ quote: string; accepted_unknown: number }>(
					sql`SELECT quote, accepted_unknown FROM image_job WHERE id=${claimed.jobId}`,
				),
			);
			expect(job?.accepted_unknown).toBe(0);
			expect(JSON.parse(job?.quote ?? "")).toMatchObject({ status: "known", perRequest: "22" });
		});

		test("a maximum that expires between Review and Queue goes stale with zero POSTs", async () => {
			let time = poyoFeedExpiryMs(feed) - 1000;
			const api = await derivedQueue(
				{},
				() => ({ poyo: feed, poyoBasis: basis }),
				() => time,
			);
			const input = derivedInput("gpt-image-2.5-flare");
			const review = await api.review("owner", input);
			if (!("token" in review)) throw new Error("Expected Review.");
			expect(review.quote).toMatchObject({ status: "maximum", perRequest: "35.64" });
			time += 1000;
			expect(await api.submit("owner", flareClick(input, review.token))).toMatchObject({
				error: "stale",
				review: { requiresConsent: true, quote: { status: "unknown", reason: "expired-feed" } },
			});
			expect(sent).toEqual([]);
		});
	});

	test("a tampered draft, another owner and a bad signature are refused before the lookup", async () => {
		const api = await derivedQueue();
		const input = derivedInput("flux-dev");
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		const claimed = await api.submit("owner", click(input, review.token));
		expect(claimed).toHaveProperty("jobId");
		const tampered = click(input, review.token);
		tampered.draft = { ...tampered.draft, prompt: `${derivedPrompt} at night` };
		const [id, terms, signed] = review.token.split(".");
		for (const [owner, value] of [
			["owner", tampered],
			["other", click(input, review.token)],
			[
				"owner",
				click(input, `${id}.${terms}.${signed.slice(0, -1)}${signed.endsWith("0") ? "1" : "0"}`),
			],
		] as const)
			expect(await api.submit(owner, value)).toEqual({ error: "invalid" });
		expect(sent).toHaveLength(1);
	});
});

describe("derived URL edits", () => {
	const editPrompt = "Fold the paper crane in gold";
	const edit = "reference-image-edit";
	const urls = [referenceUrl, secondReferenceUrl, "https://media.example.com/third.png"];
	const keyOf = (model: string): QueueKey => ({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: edit,
	});
	const rowOf = (model: string) => {
		const found = derivedRows.row(keyOf(model));
		if (!found) throw new Error(`${model} is not an edit row.`);
		return found;
	};
	const editInput = (model: string, references = urls, prompt = editPrompt) => {
		const parsed = parseDerivedRequest(
			{
				draft: {
					...createDerivedDraft(rowOf(model)),
					prompt,
					references: references.map((url) => ({ kind: "url", url })),
				},
				operationKey: keyOf(model),
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			},
			"review",
		);
		if (!parsed) throw new Error(`Invalid ${model} edit fixture.`);
		return parsed;
	};
	const click = (input: ReturnType<typeof editInput>, token: string) => {
		const parsed = parseDerivedRequest(
			{
				draft: input.draft,
				operationKey: input.key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: true,
				token,
			},
			"submit",
		);
		if (!parsed) throw new Error("Invalid click fixture.");
		return parsed;
	};
	const sent: { key: string; request: { body: { input: Record<string, unknown> } } }[] = [];
	const editQueue = (options: Parameters<typeof createSubmissionQueue>[7] = {}) =>
		createSubmissionQueue(
			db,
			providerStore(db).credential,
			async (_id, _provider, key, request) => {
				sent.push({ key, request: request as (typeof sent)[number]["request"] });
			},
			async () => ({}),
			Date.now,
			undefined,
			undefined,
			options,
		);
	const withRow = (model: string, change: (row: ImageQueueRow) => ImageQueueRow | undefined) => ({
		row: (key: QueueKey) =>
			key.model === model && key.operation === edit ? change(rowOf(model)) : derivedRows.row(key),
		schemas: derivedRows.schemas,
	});
	beforeEach(() => {
		sent.length = 0;
	});

	test("Dev signs one URL without a size and rejects a changed edit before dispatch", async () => {
		const input = editInput("flux-dev", [referenceUrl]);
		const api = await editQueue();
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		expect(review.requiresConsent).toBe(true);
		expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
		const sign = await installationReviewDigest();
		expect(review.token.split(".")[1]).toBe(
			sign(
				"derived-terms-v1",
				1,
				review.quote,
				true,
				null,
				null,
				currentManualPins["flux-dev"],
				input.request?.body,
				imageContract(input.key),
				review.wording,
			),
		);
		const accepted = click(input, review.token);
		const draft = { ...accepted.draft, options: { ...accepted.draft.options, size: "1:1 HD" } };
		expect(await api.submit("owner", { ...accepted, draft })).toEqual({ error: "invalid" });
		expect(sent).toHaveLength(0);
		const claim = await api.submit("owner", accepted);
		expect(claim).toHaveProperty("jobId");
		expect(await api.submit("owner", accepted)).toEqual(claim);
		expect(sent).toHaveLength(1);
		expect(sent[0].request.body.input).toEqual({
			prompt: editPrompt,
			output_format: "png",
			image_urls: [referenceUrl],
			n: 1,
			enable_safety_checker: false,
		});
	});

	test("Kling 4.0 link edits bind the reference limits and replay earlier claims", async () => {
		const input = editInput("kling-4.0-image");
		// Isolate the disclosure change by holding the contract digest fixed.
		const previous = await editQueue({
			rows: withRow(input.key.model, (row) => {
				if (!row.references) throw new Error("Missing Kling references.");
				const { file: _limits, ...references } = row.references;
				return { ...row, references };
			}),
		});
		const old = await previous.review("owner", input);
		if (!("token" in old)) throw new Error("Expected a link Review.");
		expect(old.wording.edit?.fileLimits).toBeUndefined();
		const submit = { ...click(input, old.token), acknowledgeD4: true };
		const current = await editQueue();
		expect(await current.submit("owner", submit)).toMatchObject({
			error: "stale",
			review: { wording: { edit: { fileLimits: expect.any(Array) } } },
		});
		expect(sent).toHaveLength(0);
		const claimed = await previous.submit("owner", submit);
		expect(claimed).toHaveProperty("jobId");
		expect(await current.submit("owner", submit)).toEqual(claimed);
		expect(sent).toHaveLength(1);
	});

	test("a derived link edit Review follows its own manual re-pin and a claimed Review still replays", async () => {
		const previous = await editQueue({ manualPins: {} });
		const current = await editQueue();
		const input = editInput("flux-3-klein-edit");
		const old = await previous.review("owner", input);
		if (!("token" in old)) throw new Error("Expected Review.");
		const unused = click(input, old.token);
		expect(await current.submit("owner", unused)).toMatchObject({
			error: "stale",
			review: { token: expect.any(String) },
		});
		expect(sent).toHaveLength(0);

		const claimed = await previous.submit("owner", unused);
		expect(claimed).toMatchObject({ jobId: expect.any(String) });
		expect(await current.submit("owner", unused)).toEqual(claimed);
		expect(sent).toHaveLength(1);
	});

	test("an open-absent edit queues only with its disclosure, then sends false and the URLs in order", async () => {
		const input = editInput("kling-o3-image-edit");
		const api = await editQueue();
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error(`Expected Review, got ${JSON.stringify(review)}`);
		expect(review.requiresConsent).toBe(true);
		expect(review.wording).toEqual(derivedWording(rowOf("kling-o3-image-edit")));
		expect(review.wording.d4).toEqual([d4Disclosure("poyo")]);
		expect(review.wording.edit).toEqual({
			disclosure: editDisclosure("poyo"),
			order:
				"Siluet sends the references in this order. Poyo.ai does not say whether order matters for this model.",
			limit: "This model takes 1–10 references.",
		});
		const withoutDisclosure = await editQueue({
			wording: (row) => ({ ...derivedWording(row), d4: [] }),
		});
		expect(await withoutDisclosure.review("owner", input)).toEqual({ error: "invalid" });
		expect(await withoutDisclosure.submit("owner", click(input, review.token))).toEqual({
			error: "invalid",
		});
		expect(sent).toEqual([]);
		const claimed = await api.submit("owner", click(input, review.token));
		if (!("jobId" in claimed)) throw new Error(`Expected a claim, got ${JSON.stringify(claimed)}`);
		expect(sent).toHaveLength(1);
		expect(sent[0].request.body.input).toMatchObject({
			image_urls: urls,
			n: 1,
			enable_safety_checker: false,
		});
		const job = await db.use((conn) =>
			conn.get<{ model: string; operation: string; contract: string }>(
				sql`SELECT model, operation, contract FROM image_job WHERE id=${claimed.jobId}`,
			),
		);
		expect(job).toMatchObject({ model: "kling-o3-image-edit", operation: edit });
		expect(JSON.parse(job?.contract ?? "")).toMatchObject({
			operationKey: keyOf("kling-o3-image-edit"),
			rowDigest: imageContract(rowOf("kling-o3-image-edit").key),
		});
	});

	test("the order and reference-limit sentences follow each row's evidence", () => {
		expect(derivedWording(rowOf("wan-2.7-image")).edit).toMatchObject({
			order: "Poyo.ai uses the references in this order.",
			limit: "This model takes 1–4 references.",
		});
		expect(derivedWording(rowOf("nano-banana-2-edit")).edit?.limit).toBe(
			"Poyo.ai does not document how many references this model accepts. Siluet sends 1–10.",
		);
		// A documented maximum above 10 is offered whole (G6b).
		expect(derivedWording(rowOf("nano-banana-pro-edit")).edit?.limit).toBe(
			"This model takes 1–14 references.",
		);
		expect(derivedWording(rowOf("minimax-h3-image")).edit?.limit).toBe(
			"This model takes 1–16 references.",
		);
		expect(derivedWording(rowOf("flux-dev")).edit?.limit).toBe(
			"This model takes exactly 1 reference.",
		);
		// A text-to-image row binds no edit wording.
		const text = derivedRows.row({ ...keyOf("flux-dev"), operation: "text-to-image" });
		expect(text && derivedWording(text).edit).toBeUndefined();
	});

	test("a changed edit disclosure, order sentence, Gallery statement or limit sentence makes Review stale", async () => {
		const input = editInput("wan-2.7-image", urls.slice(0, 2));
		const review = await (await editQueue()).review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review.");
		const changed = (patch: Partial<NonNullable<ReturnType<typeof derivedWording>["edit"]>>) => ({
			wording: (row: ImageQueueRow) => {
				const bound = derivedWording(row);
				return { ...bound, edit: { ...(bound.edit as NonNullable<typeof bound.edit>), ...patch } };
			},
		});
		for (const options of [
			changed({ disclosure: [...editDisclosure("poyo"), "Another sentence."] }),
			changed({ order: "Poyo.ai ignores the order." }),
			changed({ limit: "This model takes 1–3 references." }),
			{
				wording: (row: ImageQueueRow) => ({
					...derivedWording(row),
					gallery: "Gallery saves anything.",
				}),
			},
		])
			expect(
				await (await editQueue(options)).submit("owner", click(input, review.token)),
			).toMatchObject({ error: "stale" });
		expect(sent).toEqual([]);
	});

	test("a claimed edit replays with zero POSTs after a re-pin removes its row; an unclaimed one is stale", async () => {
		const api = await editQueue();
		const claimedInput = editInput("nano-banana-2-edit", urls.slice(0, 1));
		const waitingInput = editInput("nano-banana-2-edit", urls.slice(0, 2));
		const [claimedReview, waitingReview] = await Promise.all([
			api.review("owner", claimedInput),
			api.review("owner", waitingInput),
		]);
		if (!("token" in claimedReview) || !("token" in waitingReview))
			throw new Error("Expected Reviews.");
		const claimed = await api.submit("owner", click(claimedInput, claimedReview.token));
		if (!("jobId" in claimed)) throw new Error("Expected a claim.");
		expect(sent).toHaveLength(1);
		const removed = await editQueue({ rows: withRow("nano-banana-2-edit", () => undefined) });
		expect(await removed.submit("owner", click(claimedInput, claimedReview.token))).toEqual(
			claimed,
		);
		expect(await removed.submit("owner", click(waitingInput, waitingReview.token))).toMatchObject({
			error: "stale",
		});
		expect(sent).toHaveLength(1);
	});
});

test("ToAPIs H3 claims only a listed model, spends once and replays its own contract", async () => {
	const { recordSnapshot } = await import("../../db/inventory-store");
	const { queueRowFor: toapisQueueRowFor } = await import(
		"../../../shared/media-catalog/image-queue"
	);
	const key = {
		provider: "toapis",
		model: "minimax-h3-image",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	} as const;
	const row = toapisQueueRowFor(key);
	if (!row) throw new Error("Missing H3 fixture");
	const input = parseDerivedRequest({
		operationKey: key,
		draft: createDerivedDraft(row, prompt),
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!input) throw new Error("Expected H3 to resolve");
	const api = await queue();
	const open = () => api.review("owner", input);
	const write = (generation: number, models: string[]) =>
		db.use((conn) =>
			recordSnapshot(conn, {
				origin: "https://api.toapis.com",
				scope: "image",
				revision: 1,
				generation,
				checkedAt,
				result: { outcome: "succeeded", models },
			}),
		);
	const unlisted = await open();
	expect(unlisted).toHaveProperty("blockers.0");
	await write(2, [key.model]);
	const reviewed = await open();
	if (!("token" in reviewed)) throw new Error("Expected Review");
	const sign = await installationReviewDigest();
	const oldTerms = sign(
		"derived-terms-v1",
		1,
		reviewed.quote,
		true,
		null,
		{ revision: 1, state: "listed", checkedAt, basis: "snapshot" },
		input.request?.body,
		input.row?.contract,
		reviewed.wording,
	);
	const id = crypto.randomUUID();
	const signed = sign("derived-review-v1", id, oldTerms, "owner", input.key, input.draft, 1, 0);
	const old = { ...input, token: [id, oldTerms, signed].join("."), acceptUnknown: true };
	expect(await api.submit("owner", old)).toMatchObject({ error: "stale" });
	const click = { ...input, token: reviewed.token, acceptUnknown: true };
	expect(await api.submit("owner", { ...click, acceptUnknown: false })).toMatchObject({
		error: "invalid",
	});
	await write(3, []);
	expect(await api.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(posted).toEqual([]);
	await write(4, [key.model]);
	const current = await open();
	if (!("token" in current)) throw new Error("Expected fresh Review");
	const accepted = { ...click, token: current.token };
	const result = await api.submit("owner", accepted);
	expect(result).toHaveProperty("jobId");
	expect(await api.submit("owner", accepted)).toEqual(result);
	expect(posted).toEqual(["fixture-toapis"]);
	const saved = await db.use((conn) =>
		conn.get<{ provider: string; contract: string }>(sql`SELECT provider,contract FROM image_job`),
	);
	expect(saved?.provider).toBe("toapis");
	expect(JSON.parse(saved?.contract ?? "null")).toMatchObject({
		operationKey: key,
		adapter: "toapis-image-v1",
	});
});

describe("stored prompts at the image claim seams (SPEC-stored-prompts)", () => {
	let sentinel: SentinelPrompts;
	let batches: string[];
	beforeEach(() => {
		sentinel = sentinelPrompts(db);
		batches = [];
	});
	afterEach(() => sentinel.close());
	const promptQueue = (feeds: () => Promise<PricingFeeds> = async () => ({})) =>
		createSubmissionQueue(
			db,
			providerStore(db).credential,
			{
				dispatch: async (_id, _provider, key) => {
					posted.push(key);
				},
				dispatchBatch: async (auth) => {
					batches.push(auth.id);
				},
			},
			feeds,
			Date.now,
			undefined,
			undefined,
			{ prompts: sentinel.claims },
		);
	const seedream = (provider: "poyo" | "toapis", marker: string, count = 1, retryLimit = 0) => {
		const parsed = parseQueueRequest({
			draft: { ...createSeedreamDraft(provider, "generate"), prompt: `  ${marker}  ` },
			count,
			retryLimit,
			acceptUnknown: false,
		});
		if (!parsed) throw new Error("Invalid fixture.");
		return parsed;
	};
	async function claim(api: Awaited<ReturnType<typeof promptQueue>>, input: LiveRequest) {
		const reviewed = await api.review("owner", input);
		if (!("token" in reviewed)) throw new Error("Expected Review");
		const click = { ...input, token: reviewed.token, acceptUnknown: true };
		const claimed = await api.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(`Expected a claim: ${JSON.stringify(claimed)}`);
		return { click, jobId: claimed.jobId };
	}

	test("shipped images and a live batch save their prompts only in prompts/, and a turn-off deletes them", async () => {
		const api = await promptQueue();
		const poyo = await claim(api, seedream("poyo", "sentinel-shipped-poyo"));
		const toapis = await claim(api, seedream("toapis", "sentinel-shipped-toapis"));
		expect((await sentinel.store.read(toapis.jobId))?.prompt).toBe("sentinel-shipped-toapis");
		const batch = await claim(api, seedream("poyo", "sentinel-live-batch", 3, 2));
		expect(batches).toEqual([batch.jobId]);
		// A replay finds the binding and saves nothing more.
		expect(await api.submit("owner", poyo.click)).toEqual({ jobId: poyo.jobId });
		expect((await sentinel.store.status()).count).toBe(3);
		const saved = await sentinel.store.read(poyo.jobId);
		expect(saved?.prompt).toBe("sentinel-shipped-poyo");
		expect(JSON.parse(saved?.draft ?? "")).toEqual({
			v: 1,
			provider: "poyo",
			model: "seedream-5.5",
			operation: "text-to-image",
			options: expect.any(Object),
			text: {},
		});
		const batchDraft = JSON.parse((await sentinel.store.read(batch.jobId))?.draft ?? "");
		expect(JSON.stringify(batchDraft)).not.toMatch(
			/"(count|retryLimit|retry_limit|request_count)"/,
		);
		expect(batchDraft.options).not.toHaveProperty("enable_safety_checker");
		const markers = ["sentinel-shipped-poyo", "sentinel-shipped-toapis", "sentinel-live-batch"];
		await sentinel.expectOnlyInPrompts(markers);
		sentinel.expectQuiet(markers);
		await sentinel.turnOffAndExpectNone(markers);
	});

	test("a derived image claim saves its prompt and declared options only in prompts/", async () => {
		expect(await providerStore(db).save("poyo", "fixture-poyo", 124, false, 1)).toBe(true);
		const api = await promptQueue();
		const row = derivedRows.row({
			provider: "poyo",
			model: "seedream-4.5",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		});
		if (!row) throw new Error("No row.");
		const draft = createDerivedDraft(row);
		const body = {
			draft: { ...draft, prompt: "sentinel-derived-image" },
			operationKey: row.key,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const input = parseDerivedRequest(body, "review");
		if (!input) throw new Error("Invalid fixture.");
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review");
		const click = parseDerivedRequest(
			{ ...body, acceptUnknown: true, token: review.token },
			"submit",
		);
		if (!click) throw new Error("Invalid click.");
		const claimed = await api.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(`Expected a claim: ${JSON.stringify(claimed)}`);
		const saved = await sentinel.store.read(claimed.jobId);
		expect(JSON.parse(saved?.draft ?? "")).toEqual({
			v: 1,
			provider: "poyo",
			model: "seedream-4.5",
			operation: "text-to-image",
			options: Object.fromEntries(
				row.fields
					.filter(({ wire }) => Object.hasOwn(draft.options, wire))
					.map(({ wire }) => [wire, draft.options[wire]]),
			),
			text: {},
		});
		await sentinel.expectOnlyInPrompts(["sentinel-derived-image"]);
		await sentinel.turnOffAndExpectNone(["sentinel-derived-image"]);
	});

	test("a derived image claim saves the count validation supplied, not only the submitted options", async () => {
		expect(await providerStore(db).save("poyo", "fixture-poyo", 124, false, 1)).toBe(true);
		const api = await promptQueue();
		const row = derivedRows.row({
			provider: "poyo",
			model: "seedream-4.5",
			route: "POST /api/generate/submit",
			operation: "text-to-image",
		});
		if (!row) throw new Error("No row.");
		const { n: _count, ...options } = createDerivedDraft(row).options;
		const body = {
			draft: { ...createDerivedDraft(row), options, prompt: "sentinel-default-count" },
			operationKey: row.key,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const input = parseDerivedRequest(body, "review");
		if (!input) throw new Error("Invalid fixture.");
		const review = await api.review("owner", input);
		if (!("token" in review)) throw new Error("Expected Review");
		const click = parseDerivedRequest(
			{ ...body, acceptUnknown: true, token: review.token },
			"submit",
		);
		if (!click) throw new Error("Invalid click.");
		const claimed = await api.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(`Expected a claim: ${JSON.stringify(claimed)}`);
		const saved = JSON.parse((await sentinel.store.read(claimed.jobId))?.draft ?? "");
		expect(saved.options).toMatchObject({ n: 1 });
	});

	test("with storing off from the start, a claim writes no marker anywhere", async () => {
		expect(
			await sentinel.privacy.set({ enabled: false, expectedRevision: 0, confirm: true }),
		).toMatchObject({ status: 200 });
		const api = await promptQueue();
		await claim(api, seedream("poyo", "sentinel-off-from-start"));
		await claim(api, seedream("poyo", "sentinel-off-batch", 2, 1));
		await sentinel.expectNone(["sentinel-off-from-start", "sentinel-off-batch"]);
	});

	test("stale, invalid and cooldown refusals write nothing", async () => {
		const api = await promptQueue();
		const input = seedream("poyo", "sentinel-refused");
		const reviewed = await api.review("owner", input);
		if (!("token" in reviewed)) throw new Error("Expected Review");
		expect(await api.submit("owner", { ...input, token: reviewed.token })).toEqual({
			error: "invalid",
		});
		await db.use((conn) =>
			conn.run(
				sql`UPDATE provider_gate SET submit_after=${Date.now() + 60_000} WHERE provider='poyo'`,
			),
		);
		expect(
			await api.submit("owner", { ...input, token: reviewed.token, acceptUnknown: true }),
		).toMatchObject({ error: "cooldown" });
		await providerStore(db).save("poyo", "rotated", 125, true, 1);
		expect(
			await api.submit("owner", { ...input, token: reviewed.token, acceptUnknown: true }),
		).toMatchObject({ error: "stale" });
		expect((await sentinel.store.status()).count).toBe(0);
		await sentinel.expectNone(["sentinel-refused"]);
	});

	test("a failed write never blocks Queue", async () => {
		await sentinel.close();
		const failing = sentinelPrompts(db);
		sentinel = failing;
		await mkdir(join(db.directory, "prompts"), { mode: 0o700 });
		await writeFile(join(db.directory, "prompts", "0.db"), Buffer.alloc(4096, 9));
		const api = await promptQueue();
		const { jobId } = await claim(api, seedream("poyo", "sentinel-failed-write"));
		expect(posted).toEqual(["fixture-poyo"]);
		await failing.settle();
		expect(failing.lines).toEqual(["Prompt not saved."]);
		expect(jobId).toBeString();
	});
});

test("a trial ticket cannot replay under a plain binding when its guarded contract is still present", async () => {
	const api = await queue(trial);
	const live = makeInput();
	const review = await api.review("owner", live);
	if ("error" in review) throw new Error("Missing trial");
	const click = { ...live, token: review.token, acceptUnknown: true };
	const result = await api.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Missing trial claim");
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET binding=substr(binding,13) WHERE id=${result.jobId}`),
	);
	expect(await (await queue()).submit("owner", click)).toEqual({ error: "invalid" });
	expect(posted).toHaveLength(1);
});

test("production Seedream at a known price accepts once, then replays after feed expiry", async () => {
	const poyo = await loadBundledPricing("poyo");
	if (poyo?.provider !== "poyo") throw new Error("Missing Poyo rates");
	const expires = poyoFeedExpiryMs(poyo);
	const api = await queue(undefined, { poyo }, () => expires - 1000);
	const live = makeInput();
	const review = await api.review("owner", live);
	if ("error" in review) throw new Error("Missing Review");
	expect(review).toMatchObject({ requiresConsent: false, quote: { status: "known" } });
	const click = { ...live, token: review.token };
	const result = await api.submit("owner", click);
	expect(result).toEqual({ jobId: review.token.split(".")[0] });
	const expired = await queue(undefined, { poyo }, () => expires);
	expect(await expired.submit("owner", click)).toEqual(result);
	expect(posted).toEqual(["fixture-poyo"]);
});
