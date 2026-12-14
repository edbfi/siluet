import { expect, test } from "bun:test";
import bundledFeed from "../../../../pricing/v1/toapis.json";
import { priorOfficialText } from "../../../../tests/fixtures/toapis-nano-official";
import { createDerivedDraft, validateDerivedDraft } from "../image-studio/derived";
import { buildDerivedFor, derivedPricedInput } from "../image-studio/derived-request";
import { queueRowFor } from "../media-catalog/image-queue";
import { estimateDerivedPrice } from "./derived-estimate";
import { decodeToapisPricingFeed, toapisRateExpiryMs } from "./toapis-feed";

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

test.each([
	["1K", "0.02", "4"],
	["2K", "0.025", "5"],
	["4K", "0.04", "8"],
])(
	"Nano Banana 3 Standard quotes %s for text and edits with one to fourteen references",
	(resolution, usd, credits) => {
		const model = "gemini-nano-banana-3";
		const expires = toapisRateExpiryMs(feed, model);
		for (let references = 0; references <= 14; references++) {
			const { row, input } = imageRequest(model, { "metadata.resolution": resolution }, references);
			expect(input.metadata).toEqual({ resolution });
			expect(input.image_urls ?? []).toHaveLength(references);
			const estimate = estimateDerivedPrice({ toapis: feed }, row, input, expires - 1);
			expect(estimate).toMatchObject({
				status: "known",
				perRequest: credits,
				usd: { perRequest: usd },
				source: { url: `https://toapis.com/model-guide/${model}`, region: "global-site" },
			});
			expect(estimate).not.toHaveProperty("referenceImages");
			expect(estimateDerivedPrice({ toapis: feed }, row, input, expires)).toMatchObject({
				status: "unknown",
				reason: "expired-feed",
			});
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
		{ metadata: { resolution: "8K" } },
		{ metadata: { resolution: "3K" } },
	]) {
		expect(estimateDerivedPrice({ toapis: feed }, row, { ...input, ...change }, now).status).toBe(
			"unknown",
		);
	}
	expect(estimateDerivedPrice({}, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "missing-feed",
	});
	const incompatible = {
		...feed,
		models: { ...feed.models, [model]: { ...feed.models[model], references: { covered: 1 } } },
	};
	expect(estimateDerivedPrice({ toapis: incompatible }, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
});

test.each([
	["doubao-seedream-4-5", "0.0357"],
	["doubao-seedream-5-0", "0.0315"],
	["doubao-seedream-5-0-lite", null],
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
