import { expect, test } from "bun:test";
import poyoFeed from "../../../../pricing/v1/poyo.json";
import toapisFeed from "../../../../pricing/v1/toapis.json";
import { decodePricingFeeds, type PricingFeeds } from "../pricing/feeds";
import { decodePoyoPricingFeed } from "../pricing/poyo-feed";
import { decodeToapisPricingFeed } from "../pricing/toapis-feed";
import {
	estimateDecodedImageReviewPrice,
	estimateReviewPrice,
	type ReviewPricingInput,
} from "./review-price";

// The server decodes each feed before the page reads it (`studio-feeds.ts`), so the browser quotes
// from the decoded feeds without its own copy of the decoders, as the derived offline quote does.
const decoded: PricingFeeds = {
	poyo: decodePoyoPricingFeed(poyoFeed),
	toapis: decodeToapisPricingFeed(toapisFeed),
};

test("decoding a decoded feed changes nothing", () => {
	expect(decoded.poyo).toBeDefined();
	expect(decoded.toapis).toBeDefined();
	expect(decodePoyoPricingFeed(decoded.poyo)).toEqual(decoded.poyo);
	expect(decodeToapisPricingFeed(decoded.toapis)).toEqual(decoded.toapis);
	expect(decodePricingFeeds(decoded)).toEqual(decoded);
});

const inputs: ReviewPricingInput[] = [
	{
		provider: "poyo",
		model: "z-image",
		operation: "generate",
		options: { size: "4:3", enable_safety_checker: false },
		sourceCount: 0,
	},
	{
		provider: "poyo",
		model: "z-image",
		operation: "edit",
		options: {},
		sourceCount: 1,
	},
	{
		provider: "poyo",
		model: "seedream-5.5",
		operation: "edit",
		options: { size: "auto", resolution: "1.5K", output_format: "jpeg" },
		sourceCount: 3,
	},
	{
		provider: "poyo",
		model: "seedream-5.5",
		operation: "generate",
		options: { size: "21:9", background: "transparent", output_format: "jpeg" },
		sourceCount: 0,
	},
	{
		provider: "poyo",
		model: "gpt-image-2",
		operation: "generate",
		options: {},
		sourceCount: 0,
	},
	{
		provider: "toapis",
		model: "doubao-seedream-5-5",
		operation: "generate",
		options: { size: "2K", metadata: { output_format: "png" } },
		sourceCount: 0,
	},
	{
		provider: "toapis",
		model: "doubao-seedream-5-5",
		operation: "edit",
		options: { size: "3K" },
		sourceCount: 2,
		sourceKinds: ["image", "image"],
	},
];
const batches = [
	{ count: 1, retryLimit: 0 },
	{ count: 3, retryLimit: 2 },
	{ count: 9, retryLimit: 0 },
];
const day = 86_400_000;
const observed = [poyoFeed.sourceDate, toapisFeed.observedAt].map(Date.parse);
const clocks = [
	...observed.flatMap((at) => [at - 1, at, at + day, at + 29 * day, at + 31 * day]),
	Number.NaN,
];

test("Review quotes the decoded feeds as it quotes the published ones", () => {
	const published = { poyo: poyoFeed, toapis: toapisFeed } as unknown as PricingFeeds;
	let known = 0;
	for (const input of inputs)
		for (const batch of batches)
			for (const now of clocks) {
				const expected = estimateReviewPrice(published, input, batch, now);
				if (expected.status !== "unknown") known++;
				expect(estimateDecodedImageReviewPrice(decoded, input, batch, now)).toEqual(expected);
				expect(estimateDecodedImageReviewPrice({}, input, batch, now)).toEqual(
					estimateReviewPrice({}, input, batch, now),
				);
			}
	expect(known).toBeGreaterThan(0);
});

test("the images-only estimate reaches Image Studio's rate lookups", () => {
	const once = { count: 1, retryLimit: 0 };
	for (const [provider, model, observedAt] of [
		["poyo", "z-image", poyoFeed.sourceDate],
		["toapis", "doubao-seedream-5-5", toapisFeed.observedAt],
	] as const) {
		const input = inputs.find((entry) => entry.model === model && entry.operation === "generate");
		if (!input) throw new Error(`no fixture for ${model}`);
		const now = Date.parse(observedAt) + 1_000;
		expect(input.provider).toBe(provider);
		expect(estimateDecodedImageReviewPrice(decoded, input, once, now).status).toBe("known");
	}
});

const videoInputs: ReviewPricingInput[] = [
	{
		provider: "poyo",
		model: "h3-max",
		operation: "generate",
		options: {
			duration: 5,
			resolution: "768p",
			aspect_ratio: "16:9",
			enable_safety_checker: false,
		},
		sourceCount: 0,
	},
	{
		provider: "toapis",
		model: "seedance-2-mini",
		operation: "generate",
		options: { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: true },
		sourceCount: 0,
	},
];

test("the full estimator keeps both provider video quotes while Image Studio excludes them", () => {
	const once = { count: 1, retryLimit: 0 };
	const quotes = videoInputs.map((input) => {
		const observedAt = input.provider === "toapis" ? toapisFeed.observedAt : poyoFeed.sourceDate;
		const now = Date.parse(observedAt) + 1_000;
		expect(estimateDecodedImageReviewPrice(decoded, input, once, now)).toEqual({
			status: "unknown",
			reason: "unsupported-model",
			maxAttempts: 1,
		});
		return estimateReviewPrice(decoded, input, once, now);
	});
	expect(quotes[0]).toMatchObject({ status: "known", perRequest: "80" });
	expect(quotes[1]).toMatchObject({ status: "unknown", reason: "token-usage-unknown" });
});
