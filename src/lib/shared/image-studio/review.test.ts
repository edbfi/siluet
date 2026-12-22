import { describe, expect, test } from "bun:test";
import { toapisRates } from "../../../../tests/fixtures/toapis-feed";
import { contractDeclaresField, d4Acknowledgement, d4Disclosure } from "../media-catalog/filtering";
import { poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow } from "../media-catalog/queue-row";
import { estimateDerivedPrice } from "../pricing/derived-estimate";
import { decodePricingFeeds } from "../pricing/feeds";
import type { PoyoPricingFeed } from "../pricing/poyo-feed";
import { derivedWording, samePathSentence } from "./catalog-review";
import { createDerivedDraft, validateDerivedDraft } from "./derived";
import { guidesCaveat, queueHint, refusalNote, refusedValues } from "./derived-review";
import { buildPoyoDerivedTemplate } from "./poyo-derived";
import { priceCopy } from "./price-copy";
import { createImageReview, type ReviewReference } from "./review";
import { imageReviewGuidance } from "./review-guidance";
import {
	estimateReviewPrice,
	maximumReviewAttempts,
	quotedCredits,
	quotedImagesLine,
	reviewPriceExpiry,
	reviewPriceReason,
	reviewReferenceCharge,
	reviewReserve,
	watchReviewExpiry,
} from "./review-price";
import { buildSeedreamRequest, createSeedreamDraft, validateSeedreamDraft } from "./seedream";

const references: readonly ReviewReference[] = [
	{
		kind: "url",
		url: "https://cdn.example.test/private?a=reference-secret",
		hostname: "cdn.example.test",
	},
	{ kind: "file", file: new File(["media-secret"], "local/path/art.png", { type: "image/png" }) },
	{ kind: "url", url: "http://other.example.test/private/b", hostname: "other.example.test" },
];
const input = { provider: "poyo", operation: "edit", references } as const;
const poyoWire = {
	method: "POST",
	url: "https://api.poyo.ai/api/generate/submit",
	body: {
		model: "seedream-5.5",
		input: {
			prompt:
				'Paint in blue using "https://assets.example.test/?token=prompt-secret" and HTTPS://private.example.test/photo',
			size: "auto",
			resolution: "2K",
			background: "auto",
			enable_safety_checker: false,
			output_format: "png",
			image_urls: [
				references[0].kind === "url" ? references[0].url : "",
				"blob:media-secret",
				"http://other.example.test/private/b",
			],
		},
	},
} as const;
const toapisInput = { provider: "toapis", operation: "generate", references: [] } as const;
const toapisWire = {
	method: "POST",
	url: "https://api.toapis.com/v1/images/generations",
	body: {
		model: "doubao-seedream-5-5",
		prompt: "Tiles from <https://private.example.test/sample> by the sea",
		size: "1K",
		disable_nsfw: false,
		metadata: { background: "auto", watermark: false, output_format: "png" },
	},
} as const;
const poyoFeed = {
	provider: "poyo",
	revision: "a".repeat(40),
	sourceDate: "2026-11-19T13:27:00Z",
	confirmedAt: "2026-11-19T13:27:00Z",
	rates: {
		"z-image": { kind: "unavailable" },
		"seedream-5.5": {
			kind: "per-image-with-references",
			resolutions: { "1K": "4", "1.5K": "4", "2K": "7" },
			perReference: "1.6",
		},
	},
} satisfies PoyoPricingFeed;
const feeds = decodePricingFeeds({ poyo: poyoFeed, toapis: toapisRates });
const now = Date.parse("2026-11-22T00:00:00Z");

test("Review preserves the Poyo wire shape and the order of local file and URL descriptions", () => {
	const review = createImageReview(input, poyoWire);
	expect(review.sources).toEqual([
		{ kind: "url", label: "cdn.example.test" },
		{ kind: "file", label: "art.png" },
		{ kind: "url", label: "other.example.test" },
	]);
	expect(review.outgoing).toEqual({
		method: "POST",
		url: poyoWire.url,
		body: {
			model: "seedream-5.5",
			input: {
				prompt: 'Paint in blue using "[URL hidden]" and [URL hidden]',
				size: "auto",
				resolution: "2K",
				background: "auto",
				enable_safety_checker: false,
				output_format: "png",
				image_urls: ["[remote URL hidden]", "[local image]", "[remote URL hidden]"],
			},
		},
	});
	expect(review.pricing).toEqual({
		provider: "poyo",
		model: "seedream-5.5",
		operation: "edit",
		options: {
			size: "auto",
			resolution: "2K",
			background: "auto",
			enable_safety_checker: false,
			output_format: "png",
		},
		sourceCount: 3,
	});
	expect(JSON.stringify(review)).not.toMatch(
		/reference-secret|prompt-secret|media-secret|local\/path|private\.example/,
	);
	expect(poyoWire.body.input.prompt).toContain("prompt-secret");
});

test("Review redacts Ideogram's guide URLs by slot and keeps them out of the pricing options", () => {
	const review = createImageReview(
		{
			provider: "poyo",
			operation: "edit",
			references: [
				{
					kind: "url",
					url: "https://source.example.test/a?sig=source-secret",
					hostname: "source.example.test",
				},
				{ kind: "file", file: { name: "guide.png" } },
				{
					kind: "url",
					url: "https://guide.example.test/b?sig=guide-secret",
					hostname: "guide.example.test",
				},
			],
		},
		{
			method: "POST",
			url: "https://api.poyo.ai/api/generate/submit",
			body: {
				model: "ideogram-v4.6-edit",
				input: {
					prompt: "Restyle the room",
					size: "auto",
					image_urls: ["https://source.example.test/a?sig=source-secret"],
					reference_image_urls: [
						"https://upload-placeholder.example.org/reference#2",
						"https://guide.example.test/b?sig=guide-secret",
					],
				},
			},
		},
	);
	expect(review.outgoing.body).toEqual({
		model: "ideogram-v4.6-edit",
		input: {
			prompt: "Restyle the room",
			size: "auto",
			image_urls: ["[remote URL hidden]"],
			reference_image_urls: ["[local image]", "[remote URL hidden]"],
		},
	});
	expect(review.pricing.options).toEqual({ size: "auto" });
	expect(review.pricing.sourceCount).toBe(1);
	expect(JSON.stringify(review)).not.toMatch(/source-secret|guide-secret|upload-placeholder/);
});

test("Review hides the scalar mask link and excludes it from pricing", () => {
	const mask_url = "https://mask.example.test/m.png?sig=mask-secret";
	const fields = {
		size: "auto",
		image_urls: ["https://source.example.test/source.png"],
		mask_url,
		reference_image_urls: ["https://guide.example.test/guide.png"],
	};
	const links = [fields.image_urls[0], mask_url, fields.reference_image_urls[0]];
	const request = { ...poyoWire, body: { model: "ideogram-v4.6-edit", input: fields } };
	const review = createImageReview(
		{
			...input,
			references: links.map(
				(url): ReviewReference => ({ kind: "url", url, hostname: new URL(url).hostname }),
			),
		},
		request,
	);
	expect(review.outgoing.body).toEqual({
		model: "ideogram-v4.6-edit",
		input: {
			size: "auto",
			image_urls: ["[remote URL hidden]"],
			mask_url: "[remote URL hidden]",
			reference_image_urls: ["[remote URL hidden]"],
		},
	});
	expect(review.pricing.options).toEqual({ size: "auto" });
	expect(review.pricing.sourceCount).toBe(1);
	expect(JSON.stringify(review)).not.toContain("mask-secret");
	expect(fields.mask_url).toBe(mask_url);
});

test("Review retains ToAPIs top-level fields and generation omits references", () => {
	const review = createImageReview(toapisInput, toapisWire);
	expect(review.sources).toEqual([]);
	expect(review.outgoing.body).toEqual({
		...toapisWire.body,
		prompt: "Tiles from <[URL hidden]> by the sea",
	});
	expect(review.pricing).toEqual({
		provider: "toapis",
		model: "doubao-seedream-5-5",
		operation: "generate",
		sourceCount: 0,
		options: {
			size: "1K",
			disable_nsfw: false,
			metadata: { background: "auto", watermark: false, output_format: "png" },
		},
	});
});

test("Review describes the square default only for ToAPIs Seedream 5.5 size 3K without a ratio", () => {
	const review = (options: Record<string, unknown>, model: string = toapisWire.body.model) =>
		createImageReview(toapisInput, {
			...toapisWire,
			body: { ...toapisWire.body, size: undefined, model, ...options },
		}).framing;
	expect(review({ size: "3K" })).toContain("2880 × 2880");
	expect(review({ size: "3K", aspect_ratio: "1:1" })).toBeUndefined();
	expect(review({ size: "2K" })).toBeUndefined();
	expect(review({ size: "2880x2880" })).toBeUndefined();
	expect(review({ resolution: "3K" })).toBeUndefined();
	expect(review({ size: "3K" }, "doubao-seedream-5-0")).toBeUndefined();
});

test.each([
	["1K", "3.2"],
	["1.5K", "3.2"],
	["2K", "5.6"],
] as const)(
	"ToAPIs Seedream %s with a ratio sends resolution and uses its published rate",
	(tier, credits) => {
		const draft = createSeedreamDraft("toapis");
		draft.prompt = "Draw a small lighthouse";
		draft.options.resolution = tier;
		draft.options.toapisRatio = "3:4";
		const result = validateSeedreamDraft(draft);
		if (!result.ok) throw new Error("Expected a valid tier and aspect ratio");
		const request = buildSeedreamRequest(result.input, () => "");
		expect(request.body).toMatchObject({ resolution: tier, aspect_ratio: "3:4" });
		expect(request.body).not.toHaveProperty("size");
		const review = createImageReview(result.input, request);
		expect(
			estimateReviewPrice(feeds, review.pricing, { count: 1, retryLimit: 0 }, now),
		).toMatchObject({
			status: "known",
			perRequest: credits,
		});
	},
);

test("Review redacts credential-bearing, protocol-relative, and local media URLs inside prompt text", () => {
	const review = createImageReview(toapisInput, {
		...toapisWire,
		body: {
			...toapisWire.body,
			prompt:
				"See https://name:credential@cdn.test/x and //host.test/private; try <file:///private/name>, <blob:https://host.test/id> and <data:image/png;base64,AA>.",
		},
	});
	expect(review.outgoing.body).toMatchObject({
		prompt:
			"See [URL hidden] and [URL hidden]; try <[URL hidden]>, <[URL hidden]> and <[URL hidden]>.",
	});
});

test("Review hides signed links in prompt prose and preserves the submitted prompt", () => {
	const prompt = `Use 'https://assets.test/artist's/image?token=secret1', www.assets.test/x?token=secret2, and assets.test:8443/x?token=secret3. Compare <//:password@assets.test/x> with <ftp://:password@assets.test/x>. Keep art.png.`;
	const request = { ...toapisWire, body: { ...toapisWire.body, prompt } };
	const review = createImageReview(toapisInput, request);
	expect(review.outgoing.body).toMatchObject({
		prompt:
			"Use '[URL hidden]', [URL hidden] and [URL hidden] Compare <[URL hidden]> with <[URL hidden]>. Keep art.png.",
	});
	expect(request.body.prompt).toBe(prompt);
});

test.each([
	"assets.xn--p1ai/image?token=private",
	"assets.भारत/render?token=private",
	"assets.example./image?token=private",
	"user:private@assets.test/image",
	"user:@assets.test_1/private?token=private",
	"user:@assets.test_1?token=private",
	"user:@assets.test_1#private",
	"user:@assets.test_1:8080",
	"user:private@assets.test",
	"10.0.0.5:8080/image?token=private",
	"[::1]:8080/image?token=private",
	"localhost:3000/image?token=private",
	"studio:8080/image?token=private",
])("Review hides a signed or credential-bearing host reference (%#)", (url) => {
	const request = { ...toapisWire, body: { ...toapisWire.body, prompt: `Read <${url}> in blue.` } };
	expect(createImageReview(toapisInput, request).outgoing.body).toMatchObject({
		prompt: "Read <[URL hidden]> in blue.",
	});
});

test.each([
	["[user:private@assets.test]", "[[URL hidden]]"],
	["Credits:@artist.studio_1…", "Credits:@artist.studio_1…"],
	["*Credits:@artist.studio_1*", "*Credits:@artist.studio_1*"],
	["“user:private@assets.test”", "“[URL hidden]”"],
	["‘user:private@assets.test’", "‘[URL hidden]’"],
	["«user:private@assets.test»", "«[URL hidden]»"],
	["user:pw@assets.test—", "[URL hidden]—"],
	["*user:pw@assets.test*", "*[URL hidden]*"],
	["user:@assets.test", "[URL hidden]"],
	["user:@[::1]", "[URL hidden]"],
	["https://[::1].", "[URL hidden]."],
	["[https://user:private@[::1]]", "[[URL hidden]]"],
	["//[::1]", "[URL hidden]"],
	["https://assets.test/img?sig=prefix<private>tail#frag", "[URL hidden]"],
	["<https://assets.test/img?sig=prefix<private>tail#frag>.", "<[URL hidden]>."],
	["https://assets.test/media?token=---", "[URL hidden]"],
	["assets.test/media?token=***", "[URL hidden]"],
	["https://assets.test/media?token=...", "[URL hidden]"],
	["https://assets.test/media?token=--.!", "[URL hidden]"],
	["https://assets.test/media#private...", "[URL hidden]"],
	["“https://assets.test/media?token=..!”", "“[URL hidden]”"],
	["user:pw@assets.test’s", "[URL hidden]"],
	["user:private@assets.test_1", "[URL hidden]"],
	['Print "Credits:@artist.studio_1" in gold.', 'Print "Credits:@artist.studio_1" in gold.'],
	["user:private@[::1].", "[URL hidden]."],
	["(user:private@studio:8080)", "([URL hidden])"],
	['Print "Credits:@artist" in gold.', 'Print "Credits:@artist" in gold.'],
])("Review distinguishes a credentialed link from a literal label (%#)", (prompt, expected) => {
	const request = { ...toapisWire, body: { ...toapisWire.body, prompt } };
	expect(createImageReview(toapisInput, request).outgoing.body).toMatchObject({ prompt: expected });
	expect(request.body.prompt).toBe(prompt);
});

test("Review keeps aspect ratios, times, scales and versions visible", () => {
	const prompt =
		"2.39:1 or 1.85:1 at 12:30? Scale 1.5/2, 4:3/16:9, v1.2/ beta, e.g./i.e. Use 16:9@4K or 1:1@2x.";
	const request = { ...toapisWire, body: { ...toapisWire.body, prompt } };
	expect(createImageReview(toapisInput, request).outgoing.body).toMatchObject({ prompt });
});

test("reviewed request options price the initial batch and attempts count includes retries", () => {
	const review = createImageReview(input, poyoWire);
	expect(
		estimateReviewPrice(feeds, review.pricing, { count: 2, retryLimit: 1 }, now),
	).toMatchObject({
		status: "known",
		unit: "poyo_credit",
		perRequest: "11.8",
		batch: "23.6",
		maxAttempts: 4,
		sourceDate: poyoFeed.sourceDate,
	});
	expect(maximumReviewAttempts({ count: 1, retryLimit: 0 })).toBe(1);
	expect(maximumReviewAttempts({ count: 5, retryLimit: 3 })).toBe(20);
});

test("ToAPIs price uses the exact tier and stays unknown with unpriced options", () => {
	const estimate = (size: string) => {
		const review = createImageReview(toapisInput, {
			...toapisWire,
			body: { ...toapisWire.body, size },
		});
		return estimateReviewPrice(feeds, review.pricing, { count: 2, retryLimit: 3 }, now);
	};
	expect(estimate("1K")).toMatchObject({
		status: "known",
		unit: "toapis_credit",
		perRequest: "3.2",
		batch: "6.4",
		maxAttempts: 8,
		sourceDate: toapisRates.observedAt,
	});
	const estimateForPixels = estimate("2048x2048");
	expect(estimateForPixels).toEqual({
		status: "unknown",
		reason: "unsupported-input",
		maxAttempts: 8,
	});
	expect(reviewPriceReason(estimateForPixels, priceCopy)).toContain("options");
});

test("Review explains missing or expired evidence and retains a verified usage-based unit rate", () => {
	const review = createImageReview(toapisInput, toapisWire);
	const batch = { count: 5, retryLimit: 3 };
	const missing = estimateReviewPrice({}, review.pricing, batch, now);
	expect(missing).toEqual({ status: "unknown", reason: "missing-feed", maxAttempts: 20 });
	expect(reviewPriceReason(missing, priceCopy)).toContain("local rate");
	const expiry = reviewPriceExpiry(estimateReviewPrice(feeds, review.pricing, batch, now));
	expect(expiry).toBe(Date.parse(toapisRates.observedAt) + 30 * 24 * 60 * 60 * 1000);
	if (expiry === undefined) throw new Error("Expected rate expiry");
	expect(estimateReviewPrice(feeds, review.pricing, batch, expiry - 1).status).toBe("known");
	const expired = estimateReviewPrice(feeds, review.pricing, batch, expiry);
	expect(expired).toEqual({ status: "unknown", reason: "expired-feed", maxAttempts: 20 });
	expect(reviewPriceReason(expired, priceCopy)).toContain("30 days");

	const usage = estimateReviewPrice(
		feeds,
		{
			provider: "toapis",
			model: "seedance-2-5",
			operation: "generate",
			options: { resolution: "720p" },
			sourceCount: 0,
		},
		batch,
		now,
	);
	expect(usage).toMatchObject({
		status: "unknown",
		reason: "token-usage-unknown",
		advertisedUnitRate: { approximateCredits: "2000", unit: "million-total-tokens" },
	});
	expect(reviewPriceExpiry(usage)).toBe(expiry);
	expect(reviewPriceReason(usage, priceCopy)).toContain("token usage");
});

test("a maximum expires like a known quote and has no unknown reason", () => {
	const maximum = {
		status: "maximum",
		unit: "poyo_credit",
		perRequest: "10.58",
		batch: "10.58",
		maxAttempts: 1,
		sourceDate: "2026-11-29T01:48:11Z",
		revision: "0".repeat(40),
		expiresAt: "2026-12-30T07:35:23Z",
	} as const;
	expect(reviewPriceExpiry(maximum)).toBe(Date.parse("2026-12-30T07:35:23Z"));
	expect(reviewPriceReason(maximum, priceCopy)).toBeUndefined();
	// Review and Jobs say "at most"; a known quote keeps its plain amount.
	expect(quotedCredits(maximum, "Poyo.ai")).toBe("At most 10.58 Poyo.ai credits");
	expect(quotedCredits({ ...maximum, status: "known" }, "Poyo.ai")).toBe("10.58 Poyo.ai credits");
	// The reserve sentence only on a maximum whose row binds Poyo.ai's reserve.
	const reserve = { dims: [{ tier: "size" }, "quality"], maximum: "reserve" } as const;
	expect(reviewReserve(maximum, reserve, priceCopy)).toBe(
		"Poyo.ai reserves this amount when it accepts the request. If the request succeeds, it charges the lower of this amount and the usage it measures.",
	);
	expect(
		reviewReserve(maximum, { dims: [{ tier: "size" }, "quality"] }, priceCopy),
	).toBeUndefined();
	expect(reviewReserve({ ...maximum, status: "known" }, reserve, priceCopy)).toBeUndefined();
	expect(
		reviewReserve(
			{ status: "unknown", reason: "expired-feed", maxAttempts: 1 },
			reserve,
			priceCopy,
		),
	).toBeUndefined();
	expect(reviewReserve(undefined, reserve, priceCopy)).toBeUndefined();
});

test("Review's line for N images adds the references charged once, so it sums to the total", () => {
	expect(quotedImagesLine({ count: 3, each: "12" }, "Poyo.ai")).toBe(
		"3 images × 12 Poyo.ai credits",
	);
	// Grok Imagine 2.0's edit: 4 × 8 + 3 × 2 = 38, the quote's total.
	expect(
		quotedImagesLine({ count: 4, each: "8", references: { count: 3, each: "2" } }, "Poyo.ai"),
	).toBe("4 images × 8 Poyo.ai credits + 3 references × 2 Poyo.ai credits");
	expect(
		quotedImagesLine({ count: 2, each: "16", references: { count: 1, each: "2" } }, "Poyo.ai"),
	).toBe("2 images × 16 Poyo.ai credits + 1 reference × 2 Poyo.ai credits");
});

test("the open Review clock refreshes at the evidence boundary, including beyond the timer limit", () => {
	let current = now;
	let runTimer: (() => void) | undefined;
	let delay = 0;
	const checked: number[] = [];
	const maxDelay = 2_147_483_647;
	const expiry = now + maxDelay + 1000;
	const watch = watchReviewExpiry(expiry, (time) => checked.push(time), {
		now: () => current,
		schedule(callback, milliseconds) {
			runTimer = callback;
			delay = milliseconds;
			return () => {
				runTimer = undefined;
			};
		},
	});
	expect(delay).toBe(maxDelay);
	current += delay;
	runTimer?.();
	expect(delay).toBe(1000);
	current += delay;
	runTimer?.();
	expect(checked.at(-1)).toBe(expiry);
	watch.stop();
	expect(runTimer).toBeUndefined();
});

test("rechecking a suspended Review re-arms the timer from the current wall clock", () => {
	const expiry = now + 10_000;
	let current = now;
	let delay = 0;
	let cancelled = 0;
	const watch = watchReviewExpiry(expiry, () => {}, {
		now: () => current,
		schedule(_callback, milliseconds) {
			delay = milliseconds;
			return () => {
				cancelled++;
			};
		},
	});
	expect(delay).toBe(10_000);
	current = expiry - 500;
	watch.refresh();
	expect(cancelled).toBe(1);
	expect(delay).toBe(500);
	watch.stop();
	expect(cancelled).toBe(2);
});

test("Review names the per-reference charge included in a ToAPIs edit", () => {
	const each = { usdEach: "0.0064", approximateCreditsEach: "1.28" };
	expect(reviewReferenceCharge({ count: 1, ...each })).toBe(
		"Includes 1 reference image at $0.0064 (≈1.28 credits).",
	);
	expect(reviewReferenceCharge({ count: 10, ...each })).toBe(
		"Includes 10 reference images at $0.0064 (≈1.28 credits) each.",
	);
	expect(reviewReferenceCharge(undefined)).toBeUndefined();
});

test("Review shows the type the request's output format asks for, or none when it sends no format", () => {
	expect(createImageReview({ ...input, outputFormat: "jpeg" }, poyoWire).expected).toEqual({
		format: "jpeg",
		type: "image/jpeg",
		name: "JPEG",
	});
	expect(createImageReview({ ...toapisInput, outputFormat: "png" }, toapisWire).expected).toEqual({
		format: "png",
		type: "image/png",
		name: "PNG",
	});
	expect(createImageReview(toapisInput, toapisWire).expected).toBeNull();
});

test("Review shows the type a row without a format option documents, and a sent format wins", () => {
	const stated = createImageReview({ ...input, stated: "webp" }, poyoWire);
	expect(stated.expected).toBeNull();
	expect(stated.stated).toEqual({ type: "image/webp", name: "WebP" });
	expect(createImageReview(input, poyoWire).stated).toBeNull();
	const sent = createImageReview({ ...input, outputFormat: "jpeg", stated: "webp" }, poyoWire);
	expect(sent.expected).toMatchObject({ format: "jpeg" });
	expect(sent.stated).toBeNull();
});

describe("derived text-to-image Review", () => {
	const rows = queueRows;
	const row = (model: string, operation = "text-to-image") =>
		rows.find(
			(entry) => entry.key.model === model && entry.key.operation === operation,
		) as ImageQueueRow;

	test("Review names the verified path, the schema revision and date, and that the model was not tested", () => {
		expect(samePathSentence).toBe(
			"Same request path as verified Seedream 5.5 on Poyo.ai. Options from Poyo.ai's schema dated 2026-12-22 (51e1b35). This model was not tested individually.",
		);
	});

	test("a verified representative names itself as verified for its classes, never as untested", () => {
		const { samePath } = derivedWording(row("qwen-image-2.1"));
		expect(samePath).toBe(
			"qwen-image-2.1 is verified on Poyo.ai for boolean and integer options. Options from Poyo.ai's schema dated 2026-12-22 (51e1b35).",
		);
		expect(samePath).not.toContain("not tested");
		expect(derivedWording(row("flux-dev")).samePath).toBe(samePathSentence);
	});

	test("an open-absent row binds its disclosure; a declared row binds none and says declares", () => {
		const open = derivedWording(row("flux-dev"));
		expect(open).toEqual({
			samePath: samePathSentence,
			d4: [d4Disclosure("poyo")],
			gallery:
				"Gallery saves images up to 20 megapixels. A completed billable image over that stays with the provider.",
			access:
				"Poyo.ai does not publish per-key model access. Siluet has checked only that this key works.",
		});
		const declared = row("seedream-4.5");
		expect(derivedWording(declared).d4).toEqual([]);
		expect(contractDeclaresField(declared.d4)).toBe(true);
		expect(contractDeclaresField(row("flux-dev").d4)).toBe(false);
	});

	test("Kling Image 4.0's rows state the 8K profile's limits; every other row keeps the standard statement", () => {
		const large =
			"Gallery saves PNG images up to 67 megapixels and JPEG and WebP images up to 20 megapixels. A completed billable image over its limit stays with the provider.";
		for (const operation of ["text-to-image", "reference-image-edit"])
			expect(derivedWording(row("kling-4.0-image", operation)).gallery).toBe(large);
		const standard =
			"Gallery saves images up to 20 megapixels. A completed billable image over that stays with the provider.";
		for (const entry of rows)
			if (entry.key.operation === "image-translation") {
				const { gallery } = derivedWording(entry);
				expect(gallery).toContain(standard);
				expect(gallery).toContain("Poyo.ai does not specify output dimensions or format");
				expect(gallery).toContain("still WebP up to 80 MiB and 16,384 pixels per edge");
				expect(gallery).toContain("may still charge");
			} else if (entry.key.model !== "kling-4.0-image")
				expect(derivedWording(entry).gallery, entry.key.model).toBe(standard);
	});

	test("a recorded refusal reads with its date, and Review stays informational", () => {
		expect(refusalNote(Date.UTC(2026, 10, 27, 15, 4))).toBe(
			"Poyo.ai refused this model for this key on 2026-11-27.",
		);
	});

	test("a combination rule disables the refused values while its condition holds", () => {
		const fixture = {
			...row("seedream-5.0-flash"),
			fields: [
				{
					wire: "background",
					kind: "enum",
					values: ["opaque", "transparent"],
					preselect: "opaque",
				},
				{ wire: "output_format", kind: "enum", values: ["png", "jpeg"], preselect: "png" },
			],
			combinations: [{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } }],
		} as ImageQueueRow;
		expect(refusedValues(fixture, { background: "opaque", output_format: "png" })).toEqual({});
		expect(refusedValues(fixture, { background: "transparent", output_format: "png" })).toEqual({
			output_format: ["jpeg"],
		});
		expect(refusedValues(row("flux-dev"), { output_format: "png" })).toEqual({});
	});

	test("the presentation reads the derived request: expected type, pricing and redacted body", () => {
		const target = row("flux-dev");
		const validated = validateDerivedDraft(target, {
			...createDerivedDraft(target),
			prompt: "See https://private.example/secret?sig=1",
			options: { size: "1:1 HD", output_format: "jpeg" },
		});
		if (!validated.ok) throw new Error("Expected a valid draft.");
		const request = buildPoyoDerivedTemplate(target, validated.draft);
		const review = createImageReview(
			{ provider: "poyo", operation: "generate", references: [], outputFormat: "jpeg" },
			request,
		);
		expect(review.expected).toEqual({ format: "jpeg", type: "image/jpeg", name: "JPEG" });
		expect(review.pricing).toMatchObject({ provider: "poyo", model: "flux-dev", sourceCount: 0 });
		expect(review.outgoing.body).toEqual({
			model: "flux-dev",
			input: {
				prompt: "See [URL hidden]",
				size: "1:1 HD",
				output_format: "jpeg",
				n: 1,
				enable_safety_checker: false,
			},
		});
		// No feed means no rate, and a feed without a paired basis quotes no derived row.
		expect(estimateDerivedPrice({}, target, validated.draft.options, Date.now())).toEqual({
			status: "unknown",
			reason: "missing-feed",
			maxAttempts: 1,
		});
	});
});

test("an Ideogram edit binds the guides' order caveat and promises no role; other edits bind none", () => {
	const rowOf = (model: string) =>
		queueRows.find(
			(row) => row.key.model === model && row.key.operation === "reference-image-edit",
		) as ImageQueueRow;
	for (const model of ["ideogram-v4.5-edit", "ideogram-v4.6-edit"])
		expect(derivedWording(rowOf(model)).edit?.guides).toBe(guidesCaveat);
	expect(guidesCaveat).toBe("Poyo.ai does not say whether the order of reference images matters.");
	expect(derivedWording(rowOf("minimax-h3-image")).edit).not.toHaveProperty("guides");
	// The help is the v4.6 page's own sentence; v4.5's page states no role.
	expect(rowOf("ideogram-v4.6-edit").guides?.role).toBe(
		"Reference images guide the style or content",
	);
	expect(rowOf("ideogram-v4.5-edit").guides).not.toHaveProperty("role");
});

describe("closed-absent Review wording (G6)", () => {
	const base = queueRows[0];
	const flare: ImageQueueRow = {
		...base,
		fields: [
			{
				wire: "size",
				kind: "enum",
				values: ["auto", "1:1", "16:9"],
				preselect: "1:1",
				billedTier: {
					preset: "resolution",
					auto: "1K",
					custom: {
						upTo: [
							[1_572_864, "1K"],
							[4_194_304, "2K"],
						],
						above: "4K",
						resolution: "higher",
					},
					disputed: { resolution: "1K", pixelsAbove: 1_572_864 },
				},
			},
			{ wire: "resolution", kind: "enum", values: ["1K", "2K", "4K"], preselect: "1K" },
		],
		d4: { d4: "closed-absent", closedBy: "both" },
	};
	test("the hint under Queue names what is missing: the acknowledgement, the cost, or both", () => {
		expect(queueHint({ acknowledgement: true, cost: false }, imageReviewGuidance.confirm)).toBe(
			"Confirm that filtering is up to Poyo.ai before queuing.",
		);
		expect(queueHint({ acknowledgement: false, cost: true }, imageReviewGuidance.confirm)).toBe(
			"Confirm the unknown cost before queuing.",
		);
		expect(queueHint({ acknowledgement: true, cost: true }, imageReviewGuidance.confirm)).toBe(
			"Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.",
		);
	});
	test("Review states the billed tier: 1K for auto, the resolution for a preset, pixels for a custom size", () => {
		const tier = (options: Record<string, unknown>) => derivedWording(flare, options).tier;
		expect(tier({ size: "auto", resolution: "1K" })).toBe("Poyo.ai bills auto at the 1K tier.");
		expect(tier({ size: "16:9", resolution: "2K" })).toBe(
			"Poyo.ai bills this size at the 2K tier.",
		);
		// At 1K the catalog bills a custom size at the resolution and the docs by its pixels.
		expect(tier({ size: "2048x2048", resolution: "1K" })).toBe(
			"Poyo.ai's catalog bills 2048x2048 at the 1K tier and its docs at the 2K tier by its pixels, so the price is unknown.",
		);
		expect(tier({ size: "2048x2048", resolution: "2K" })).toBe(
			"Poyo.ai bills 2048x2048 at the 2K tier: a custom size is billed by its total pixels, or at the selected resolution if that is higher.",
		);
		expect(tier({ size: "1024x1024", resolution: "4K" })).toContain("at the 4K tier");
		expect(tier({ size: "3840x2160", resolution: "2K" })).toContain("at the 4K tier");
		// No tier while Custom waits for a size, or a typed size is not yet WIDTHxHEIGHT.
		expect(tier({ size: "", resolution: "2K" })).toBeUndefined();
		expect(tier({ size: "2048x", resolution: "2K" })).toBeUndefined();
		// A row without a billed-tier rule states none.
		expect(derivedWording(base, { size: "auto" }).tier).toBeUndefined();
		// The closed-absent row binds its acknowledgement as its D4 wording.
		expect(derivedWording(flare).d4).toEqual([d4Acknowledgement("both")]);
	});
	test("Review states Ideogram's and MiniMax's billed tiers, and an Ideogram edit's auto maximum", () => {
		const withTier = (billedTier: NonNullable<ImageQueueRow["fields"][number]["billedTier"]>) => ({
			...flare,
			fields: [{ ...flare.fields[0], billedTier }, flare.fields[1]],
		});
		const ideogram = withTier({
			preset: "2K",
			auto: "2K",
			custom: { upTo: [[4_194_304, "2K"]], above: "4K", resolution: "ignored" },
		});
		const edit = withTier({
			preset: "2K",
			auto: { atMost: "4K", only: { field: "quality", values: ["very_low"], tier: "2K" } },
			custom: { upTo: [[4_194_304, "2K"]], above: "4K", resolution: "ignored" },
		});
		const minimax = withTier({
			preset: "resolution",
			auto: "resolution",
			custom: { upTo: [[4_500_000, "2K"]], above: "4K", resolution: "ignored" },
		});
		const tier = (row: ImageQueueRow, options: Record<string, unknown>) =>
			derivedWording(row, options).tier;
		expect(tier(ideogram, { size: "auto" })).toBe("Poyo.ai bills auto at the 2K tier.");
		expect(tier(ideogram, { size: "16:9" })).toBe("Poyo.ai bills this size at the 2K tier.");
		expect(tier(ideogram, { size: "2560x2048" })).toBe(
			"Poyo.ai bills 2560x2048 at the 4K tier: 2K up to 4,194,304 pixels, otherwise 4K.",
		);
		expect(tier(edit, { size: "auto", quality: "very_low" })).toBe(
			"Poyo.ai bills auto with very_low at the 2K tier.",
		);
		expect(tier(edit, { size: "auto", quality: "high" })).toBe(
			"Poyo.ai prices auto from the source image's area: 2K up to 4,194,304 pixels, otherwise 4K (4K if Poyo.ai cannot read it), and never charges above its quote.",
		);
		expect(tier(minimax, { size: "auto", resolution: "4K" })).toBe(
			"Poyo.ai bills this size at the 4K tier.",
		);
		expect(tier(minimax, { size: "3000x2000", resolution: "1K" })).toBe(
			"Poyo.ai bills 3000x2000 at the 4K tier: 2K up to 4,500,000 pixels, otherwise 4K.",
		);
	});
	test("an optional field left out states the provider's default: MAI 2.7 edits follow the first reference", () => {
		const mai: ImageQueueRow = {
			...base,
			fields: [
				{
					wire: "size",
					kind: "enum",
					values: ["1:1", "16:9"],
					optional: true,
					omitted:
						"the output follows the aspect ratio of the first reference image at about 1 megapixel",
				},
			],
		};
		expect(derivedWording(mai, {}).defaults).toEqual([
			"Size left out: the output follows the aspect ratio of the first reference image at about 1 megapixel.",
		]);
		expect(derivedWording(mai, { size: "16:9" }).defaults).toBeUndefined();
	});
});
