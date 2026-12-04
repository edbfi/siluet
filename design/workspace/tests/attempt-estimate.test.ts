import { expect, test } from "bun:test";
import { toapisRates } from "../../../tests/fixtures/toapis-feed";
import { restoreToapisAttempt } from "../attempt-estimate";

// A quote's rate source as Review stores it: the model's guide on the global site.
const source = {
	url: "https://toapis.com/model-guide/doubao-seedream-5-5",
	scope: "public-advertised",
	region: "global-site",
	tier: null,
	publishedAt: null,
	cacheAgeSeconds: null,
};
const conversionSourceUrl = "https://toapis.com/pricing";

test("saved ToAPIs estimates must agree with their conversion and public source", () => {
	const model = "doubao-seedream-5-5";
	const estimate = {
		status: "known",
		unit: "toapis_credit",
		perRequest: "5.6",
		usd: { perRequest: "0.028" },
		source: source,
		sourceDate: toapisRates.observedAt,
		creditsPerUsd: toapisRates.creditsPerUsd,
		conversionSourceUrl,
		conversionCacheAgeSeconds: null,
	};
	expect(restoreToapisAttempt(estimate, model, 0)).toEqual(estimate);
	for (const change of [
		{ creditsPerUsd: "1" },
		{ perRequest: "3.2" },
		{ conversionSourceUrl: "https://example.invalid" },
	]) {
		expect(restoreToapisAttempt({ ...estimate, ...change }, model, 0)).toBeNull();
	}
});

test("a saved ToAPIs edit keeps a consistent per-reference charge", () => {
	const model = "doubao-seedream-5-5";
	const referenceImages = { count: 2, usdEach: "0.0064", approximateCreditsEach: "1.28" };
	const estimate = {
		status: "known",
		unit: "toapis_credit",
		perRequest: "8.16",
		usd: { perRequest: "0.0408" },
		referenceImages,
		source: source,
		sourceDate: toapisRates.observedAt,
		creditsPerUsd: toapisRates.creditsPerUsd,
		conversionSourceUrl,
		conversionCacheAgeSeconds: null,
	};
	expect(restoreToapisAttempt(estimate, model, 2)).toEqual(estimate);
	// The saved charge must cover exactly the attempt's references.
	expect(restoreToapisAttempt(estimate, model, 1)).toBeNull();
	expect(restoreToapisAttempt(estimate, model, 3)).toBeNull();
	for (const change of [
		{ count: 0 },
		{ count: 11 },
		{ count: 1.5 },
		{ approximateCreditsEach: "1.3" },
		{ usdEach: "0", approximateCreditsEach: "0" },
		{ usdEach: "0.0204", approximateCreditsEach: "4.08" },
		{ extra: true },
	]) {
		expect(
			restoreToapisAttempt(
				{ ...estimate, referenceImages: { ...referenceImages, ...change } },
				model,
				2,
			),
		).toBeNull();
	}
	expect(restoreToapisAttempt({ ...estimate, referenceImages: null }, model, 2)).toBeNull();
});
