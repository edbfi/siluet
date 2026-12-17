import { expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { standard, standardPricing } from "../../../../../tests/fixtures/toapis-standard-pricing";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { pricingMaxAgeMs } from "../../../shared/pricing/feed";
import { toapisRateExpiryMs, toapisRateSource } from "../../../shared/pricing/toapis-feed";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { createGallery } from "../gallery/gallery";
import { parseDerivedRequest } from "./derived";
import { reviewSigner } from "./review-signature";
import { nanoHarness } from "./toapis-nano.fixture";

const reference = "https://images.example.com/cloud.png";
const prompt = "A cloud reflected in a puddle";
function request(edit = false, format?: string, search = "none") {
	const row = queueRowFor({
		provider: "toapis",
		route: "POST /v1/images/generations",
		model: standard,
		operation: edit ? "reference-image-edit" : "text-to-image",
	});
	if (!row) throw new Error("Missing Standard row.");
	const draft = createDerivedDraft(row, prompt);
	if (format) draft.options.output_format = format;
	draft.options["metadata.grounding"] = search;
	if (edit) draft.references = [{ kind: "url", url: reference }];
	const input = parseDerivedRequest({
		operationKey: row.key,
		draft,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!input) throw new Error("Invalid Standard draft.");
	return input;
}

test.each(["text", "URL edit"])(
	"Standard %s signs delivery risk even without pricing and preserves the accepted rate after restart",
	async (operation) => {
		const edit = operation === "URL edit";
		const h = await nanoHarness(standard);
		try {
			const owner = h.scope.owner;
			const queue = await h.queue();
			const input = request(edit);
			const submit = (token: string, acceptUnknown = true) => ({ ...input, token, acceptUnknown });
			for (const feed of [undefined, standardPricing(), standardPricing("delivered")]) {
				h.feeds.toapis = feed;
				const review = await queue.review(owner, input);
				if (!("token" in review)) throw new Error("Missing Review.");
				expect(review).toMatchObject({
					requiresConsent: true,
					acceptUnknown: false,
					quote: { status: "unknown" },
					access: { state: "listed" },
				});
				expect(review.wording.d4).toContain(d4Disclosure("toapis"));
				expect(review.wording.priceConsent).toContain(
					"charges for multiple images that Gallery cannot save",
				);
				expect(review.wording.priceNotes?.join(" ")).toContain("up to 30 images");
				if (feed)
					expect(review.quote).toMatchObject({
						advertisedUnitRate: { unit: "delivered-image", usd: "0.04" },
					});
				else expect(review.quote).not.toHaveProperty("advertisedUnitRate");
				expect(await queue.submit(owner, submit(review.token, false))).toEqual({
					error: "invalid",
				});
				for (const change of [{ priceConsent: undefined }, { priceNotes: [] }]) {
					const changed = await h.queue({
						wording: (...args) => ({ ...derivedWording(...args), ...change }),
					});
					expect(await changed.submit(owner, submit(review.token))).toMatchObject({
						error: "stale",
					});
				}
				h.feeds.toapis = feed ? undefined : standardPricing();
				expect(await queue.submit(owner, submit(review.token))).toMatchObject({
					error: "stale",
					review: { requiresConsent: true, acceptUnknown: false },
				});
			}
			expect(h.posts).toHaveLength(0);
			expect(await imageJobStore(h.db).list()).toHaveLength(0);
			h.feeds.toapis = standardPricing(edit ? undefined : "delivered");
			for (const search of ["web", "image", "web_image"]) {
				const review = await queue.review(owner, request(edit, undefined, search));
				if (!("token" in review)) throw new Error("Missing search Review.");
				expect(review).toMatchObject({
					quote: {
						status: "unknown",
						advertisedUnitRate: { unit: "delivered-image", usd: "0.04" },
					},
					requiresConsent: true,
					acceptUnknown: false,
				});
				const notes = review.wording.priceNotes?.join(" ");
				expect(notes).toContain("no surcharge");
				expect(notes).toContain("no citation links");
				expect(notes).not.toMatch(/per query|per executed|deposit|reserved for up to/i);
			}
			const accepted = await queue.review(owner, input);
			if (!("token" in accepted)) throw new Error("Missing accepted Review.");
			const claim = submit(accepted.token);
			for (const changed of [request(edit, "jpeg"), request(edit, undefined, "image")])
				expect(
					await queue.submit(owner, { ...changed, token: accepted.token, acceptUnknown: true }),
				).toMatchObject({ error: "invalid" });
			expect(h.posts).toHaveLength(0);
			const queued = await queue.submit(owner, claim);
			if (!("jobId" in queued)) throw new Error("Missing job.");
			expect(h.posts).toEqual([
				{
					model: standard,
					prompt,
					n: 1,
					size: edit ? "auto" : "1:1",
					background: "auto",
					output_format: "png",
					metadata: {
						resolution: "4K",
						grounding: "none",
						thinkingConfig: { thinkingLevel: "auto" },
						...(edit && { media_resolution: "ultra_high" }),
					},
					disable_nsfw: false,
					...(edit && { image_urls: [reference] }),
				},
			]);
			expect((await h.overview()).items[0]?.cost).toMatchObject({
				estimate: null,
				credits: null,
				maximum: false,
				unknown: 1,
			});
			h.feeds.toapis = undefined;
			await h.restart();
			const after = await h.queue();
			expect(await after.submit(owner, claim)).toEqual(queued);
			expect(await after.submit(owner, { ...claim, acceptUnknown: false })).toEqual({
				error: "invalid",
			});
			const job = await h.finish(queued.jobId, edit ? "malformed" : 2);
			expect(job?.quote).toEqual(accepted.quote);
			expect(job).toMatchObject({
				state: "completed",
				library: edit ? "failed" : "unsupported",
				billing: { status: "settled", credits: "6", usd: "0.03" },
			});
			expect(job?.message).toContain(edit ? "no usable image link" : "more than one image");
			if (!edit) expect(job?.retryable).toBe(false);
			expect(await createGallery(h.db).get(queued.jobId)).toBeNull();
			expect(h.downloads).toEqual([]);
			expect(h.posts).toHaveLength(1);
		} finally {
			await h.close();
		}
	},
);

test.each(["price", "inventory"])(
	"Standard rolls back when %s expires during claim",
	async (which) => {
		const h = await nanoHarness(standard);
		try {
			const feed = standardPricing("delivered");
			const expiry = which === "price" ? h.clock() + 1000 : h.clock() + inventoryFreshMs;
			h.feeds.toapis =
				which === "price"
					? {
							...feed,
							observedAt: new Date(expiry - pricingMaxAgeMs).toISOString().replace(".000Z", "Z"),
						}
					: feed;
			h.advance(expiry - h.clock() - 1);
			const queue = await h.queue();
			const input = request(true);
			const review = await queue.review(h.scope.owner, input);
			if (!("token" in review)) throw new Error("Missing Review.");
			expect(review.quote).toHaveProperty("advertisedUnitRate");
			const connection = await h.db.use(async (db) => db);
			const transaction = connection.transaction.bind(connection);
			using _transaction = spyOn(connection, "transaction").mockImplementation((work, options) =>
				transaction(async (tx) => {
					const run = tx.run.bind(tx);
					using _insert = spyOn(tx, "run").mockImplementation((statement) => {
						const result = run(statement);
						h.advance(1);
						return result;
					});
					return await work(tx);
				}, options),
			);
			const result = await queue.submit(h.scope.owner, {
				...input,
				token: review.token,
				acceptUnknown: true,
			});
			expect(result).toMatchObject({
				error: "stale",
				review: {
					acceptUnknown: false,
					...(which === "price"
						? { quote: { reason: "expired-feed" } }
						: { access: { state: "stale" } }),
				},
			});
			expect(await imageJobStore(h.db).list()).toHaveLength(0);
			expect(h.posts).toEqual([]);
		} finally {
			await h.close();
		}
	},
);

test("a prior known Standard estimate replays only for the already claimed job", async () => {
	const h = await nanoHarness(standard);
	try {
		const owner = h.scope.owner;
		const input = request();
		const id = crypto.randomUUID();
		const feed = standardPricing();
		h.feeds.toapis = feed;
		const quote = {
			status: "known",
			unit: "toapis_credit",
			perRequest: "8",
			batch: "8",
			usd: { perRequest: "0.04", batch: "0.04" },
			maxAttempts: 1,
			sourceDate: feed.observedAt,
			source: toapisRateSource(feed, standard),
			creditsPerUsd: feed.creditsPerUsd,
			conversionSourceUrl: "https://toapis.com/pricing",
			conversionCacheAgeSeconds: null,
			expiresAt: new Date(toapisRateExpiryMs(feed, standard)).toISOString(),
		} as const;
		const sign = await reviewSigner(h.db);
		// An old Review has opaque pre-upgrade terms and the unchanged draft signature.
		const terms = sign("prior-terms", quote);
		const signature = sign("derived-review-v1", id, terms, owner, input.key, input.draft, 1, 0);
		const click = { ...input, token: [id, terms, signature].join(".") };
		const queue = await h.queue();
		expect(await queue.submit(owner, click)).toMatchObject({
			error: "stale",
			review: { requiresConsent: true, acceptUnknown: false },
		});
		await h.db.use((c) =>
			c.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,operation)
			VALUES(${id},${sign("accepted-v1", signature, false)},'toapis',1,${JSON.stringify(quote)},0,'completed',${h.clock()},${standard},'text-to-image')`),
		);
		await h.restart();
		const after = await h.queue();
		expect(await after.submit(owner, click)).toEqual({ jobId: id });
		expect((await h.summaries())[0]?.quote).toEqual(quote);
		expect(h.posts).toHaveLength(0);
	} finally {
		await h.close();
	}
});
