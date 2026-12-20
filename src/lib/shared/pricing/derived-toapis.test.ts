import { expect, test } from "bun:test";
import bundledFeed from "../../../../pricing/v1/toapis.json";
import { priorOfficialText } from "../../../../tests/fixtures/toapis-nano-official";
import { standard, standardPricing } from "../../../../tests/fixtures/toapis-standard-pricing";
import { createDerivedDraft, validateDerivedDraft } from "../image-studio/derived";
import { buildDerivedFor, derivedPricedInput } from "../image-studio/derived-request";
import { reviewPriceExpiry } from "../image-studio/review-price";
import { queueRowFor } from "../media-catalog/image-queue";
import { estimateDerivedPrice } from "./derived-estimate";
import { decodeToapisPricingFeed, findToapisRate, toapisRateExpiryMs } from "./toapis-feed";

const feed = decodeToapisPricingFeed(bundledFeed);
if (!feed) throw new Error("The bundled ToAPIs feed does not decode.");
const now = Date.parse(feed.observedAt) + 1_000;

function imageRequest(model: string, changes: Record<string, string>, references = 0) {
	const row = queueRowFor({
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation: references ? "reference-image-edit" : "text-to-image",
	});
	if (!row) throw new Error(`Missing ToAPIs generation row for ${model}.`);
	const draft = createDerivedDraft(row, "A lighthouse on a rocky coast");
	const candidate = validateDerivedDraft(row, {
		...draft,
		options: { ...draft.options, ...changes },
		...(references && {
			references: Array.from({ length: references }, (_, i) =>
				i === 0 && references > 1
					? { kind: "file" }
					: { kind: "url", url: `https://images.example.com/orchard-${i}.png` },
			),
		}),
	});
	if (!candidate.ok)
		throw new Error(`Invalid draft for ${model}: ${JSON.stringify(candidate.errors)}`);
	return { row, input: derivedPricedInput(buildDerivedFor(row, candidate.draft)) };
}

test.each(["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"])(
	"quotes %s at the exact resolution from the validated generation body",
	(model) => {
		for (const [resolution, usd] of [
			["1K", "0.0225"],
			["2K", "0.03"],
			["4K", "0.0375"],
		]) {
			const { row, input } = imageRequest(model, { resolution });
			expect(input.resolution).toBe(resolution);
			expect(estimateDerivedPrice({ toapis: feed }, row, input, now)).toMatchObject({
				status: "known",
				usd: { perRequest: usd },
			});
		}
	},
);

test("a derived ToAPIs quote distinguishes a missing feed from a missing rate", () => {
	const { row, input } = imageRequest("gpt-image-2.5-flare", { resolution: "2K" });
	expect(estimateDerivedPrice({}, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "missing-feed",
	});
	const official = imageRequest("gpt-image-2.5-flare-official", { resolution: "2K" });
	expect(estimateDerivedPrice({ toapis: feed }, official.row, official.input, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
});

test("Gemini quotes the image tier from metadata and keeps grounding totals unknown", () => {
	const model = "gemini-3.1-flash-image-preview";
	for (const grounding of ["none", "web", "image", "web_image"]) {
		const { row, input } = imageRequest(model, {
			"metadata.resolution": "2K",
			"metadata.grounding": grounding,
		});
		expect(input.metadata).toMatchObject({ grounding, resolution: "2K" });
		const quote = estimateDerivedPrice({ toapis: feed }, row, input, now);
		if (grounding === "none")
			expect(quote).toMatchObject({ status: "known", usd: { perRequest: "0.03" } });
		else expect(quote).toMatchObject({ status: "unknown", reason: "unsupported-input" });
	}
});

test("a ToAPIs quote prices one image: n above 1 or a sequential set is unknown, never the per-request rate", () => {
	const { row, input } = imageRequest("gpt-image-2.5-flare", { resolution: "2K" });
	const quote = (changes: Record<string, unknown>) =>
		estimateDerivedPrice({ toapis: feed }, row, { ...input, ...changes }, now);
	expect(quote({ n: 1 })).toMatchObject({ status: "known", usd: { perRequest: "0.03" } });
	expect(quote({ n: 2 })).toMatchObject({ status: "unknown", reason: "count-unpriced" });
	expect(
		quote({ metadata: { resolution: "2K", sequential_image_generation: "auto" } }),
	).toMatchObject({ status: "unknown", reason: "count-unpriced" });
});

test.each([undefined, "delivered"])(
	"Standard basis %s quotes only the delivered unit for text and 1–14 references",
	(basis) => {
		const toapis = standardPricing(basis);
		const expires = toapisRateExpiryMs(toapis, standard);
		for (const [resolution, usd, approximateCredits] of [
			["1K", "0.02", "4"],
			["2K", "0.025", "5"],
			["4K", "0.04", "8"],
		]) {
			// A resolution-only reader cannot mistake the new rate for a request total.
			expect(!!findToapisRate(toapis, standard, { resolution })).toBe(!basis);
			for (let references = 0; references <= 14; references++) {
				const { row, input } = imageRequest(
					standard,
					{
						"metadata.resolution": resolution,
						"metadata.grounding": "web_image",
						"metadata.thinkingConfig": "high",
						...(references && { "metadata.media_resolution": "medium" }),
					},
					references,
				);
				expect(input.metadata).toEqual({
					resolution,
					grounding: "web_image",
					thinkingConfig: { thinkingLevel: "high" },
					...(references && { media_resolution: "medium" }),
				});
				expect(input.image_urls ?? []).toHaveLength(references);
				const quote = estimateDerivedPrice({ toapis }, row, input, expires - 1);
				expect(quote).toMatchObject({
					status: "unknown",
					reason: "delivery-count-unknown",
					maxAttempts: 1,
					advertisedUnitRate: {
						unit: "delivered-image",
						usd,
						approximateCredits,
						sourceDate: toapis.observedAt,
						source: { url: `https://toapis.com/model-guide/${standard}`, region: "global-site" },
					},
				});
				expect(reviewPriceExpiry(quote)).toBe(expires);
				for (const total of ["perRequest", "batch", "usd", "referenceImages"])
					expect(quote).not.toHaveProperty(total);
				expect(estimateDerivedPrice({ toapis }, row, input, expires)).toEqual({
					status: "unknown",
					reason: "expired-feed",
					maxAttempts: 1,
				});
			}
		}
	},
);

test("the Nano Banana 3 Standard rate covers neither a fifteenth reference nor Official", () => {
	const edit = imageRequest("gemini-nano-banana-3", { "metadata.resolution": "2K" }, 14);
	const image_urls = Array.from({ length: 15 }, () => "https://images.example.com/orchard.png");
	expect(
		estimateDerivedPrice({ toapis: feed }, edit.row, { ...edit.input, image_urls }, now),
	).toMatchObject({ status: "unknown", reason: "rate-unavailable" });
	const row = priorOfficialText();
	const input = { quality: "2K" };
	expect(estimateDerivedPrice({ toapis: feed }, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
});

test.each(["upscale", "layer", "svg_layering"])(
	"the Standard estimate refuses a forced %s task",
	(task) => {
		const { row, input } = imageRequest("gemini-nano-banana-3", { "metadata.resolution": "2K" }, 1);
		expect(estimateDerivedPrice({ toapis: feed }, row, { ...input, task }, now)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	},
);

test("Standard's ordinary rate requires one supported output and compatible reference terms", () => {
	const model = "gemini-nano-banana-3";
	const { row, input } = imageRequest(model, { "metadata.resolution": "2K" });
	for (const change of [
		{ n: 2 },
		{ n: "1" },
		{ n: undefined },
		{ metadata: { resolution: "8K" } },
		{ metadata: { resolution: "3K" } },
		{ metadata: { resolution: "2K", grounding: "all" } },
		{ metadata: { resolution: "2K", thinkingConfig: { thinkingLevel: "minimal" } } },
		{
			metadata: {
				resolution: "2K",
				thinkingConfig: { thinkingLevel: "high", includeThoughts: true },
			},
		},
		{ metadata: { resolution: "2K", media_resolution: "high" } },
	]) {
		const quote = estimateDerivedPrice({ toapis: feed }, row, { ...input, ...change }, now);
		expect(quote.status).toBe("unknown");
		expect(quote).not.toHaveProperty("advertisedUnitRate");
	}
	expect(estimateDerivedPrice({}, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "missing-feed",
	});
	const incompatible = (change: Partial<(typeof feed.models)[string]>) => ({
		...feed,
		models: { ...feed.models, [model]: { ...feed.models[model], ...change } },
	});
	for (const toapis of [
		incompatible({ references: { covered: 1 } }),
		incompatible({ references: { covered: 14, usdEach: "0.001" } }),
		incompatible({ source: "gemini-nano-banana-3-official" }),
		standardPricing("reserved"),
	]) {
		expect(estimateDerivedPrice({ toapis }, row, input, now)).toEqual({
			status: "unknown",
			reason: "rate-unavailable",
			maxAttempts: 1,
		});
	}
});

test.each([
	["doubao-seedream-5-0", "0.0315"],

	["doubao-seedream-5-0-pro", "0.085714"],
	["doubao-seedream-5-0-pro-global", null],
] as const)(
	"%s prompt optimization preserves the 2K price, reference limits and expiry",
	(model, usd) => {
		const explicit = { "metadata.optimize_prompt_options": "standard" };
		const resolution = { "metadata.resolution": "2K" };
		for (const references of [0, 1, 2]) {
			const quote = (settings: Record<string, string>, at = now) => {
				const { row, input } = imageRequest(model, { ...resolution, ...settings }, references);
				return estimateDerivedPrice({ toapis: feed }, row, input, at);
			};
			expect(quote(explicit)).toEqual(quote({}));
			const known = usd !== null && (!references || (references === 1 && model.endsWith("-pro")));
			expect(quote(explicit)).toMatchObject(
				known
					? { status: "known", usd: { perRequest: usd } }
					: { status: "unknown", reason: "rate-unavailable" },
			);
			if (known)
				expect(quote(explicit, toapisRateExpiryMs(feed, model))).toMatchObject({
					status: "unknown",
					reason: "expired-feed",
				});
		}
	},
);

test("Seedream web search cannot inherit a one-image quote, even before tool validation", () => {
	const { row, input } = imageRequest("doubao-seedream-5-0", {});
	const metadata = input.metadata;
	if (!metadata || typeof metadata !== "object") throw new Error("Missing Seedream metadata.");
	for (const tools of [[{ type: "web_search" }], [], null]) {
		const request = { ...input, metadata: { ...metadata, tools } };
		expect(estimateDerivedPrice({ toapis: feed }, row, request, now)).toMatchObject({
			status: "unknown",
			reason: "unsupported-input",
		});
	}
});
