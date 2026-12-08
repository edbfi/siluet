import { expect, test } from "bun:test";
import bundledFeed from "../../../../pricing/v1/toapis.json";
import {
	buildDerivedFor,
	createDerivedDraft,
	derivedPricedInput,
	validateDerivedDraft,
} from "../image-studio/derived";
import { queueRowFor } from "../media-catalog/image-queue";
import { estimateDerivedPrice } from "./derived-estimate";
import { decodeToapisPricingFeed } from "./toapis-feed";

const feed = decodeToapisPricingFeed(bundledFeed);
if (!feed) throw new Error("The bundled ToAPIs feed does not decode.");
const now = Date.parse(feed.observedAt) + 1_000;

function generation(model: string, changes: Record<string, string>) {
	const row = queueRowFor({
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error(`Missing ToAPIs generation row for ${model}.`);
	const draft = createDerivedDraft(row, "A lighthouse on a rocky coast");
	const candidate = validateDerivedDraft(row, {
		...draft,
		options: { ...draft.options, ...changes },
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
			const { row, input } = generation(model, { resolution });
			expect(input.resolution).toBe(resolution);
			expect(estimateDerivedPrice({ toapis: feed }, row, input, now)).toMatchObject({
				status: "known",
				usd: { perRequest: usd },
			});
		}
	},
);

test("a derived ToAPIs quote distinguishes a missing feed from a missing rate", () => {
	const { row, input } = generation("gpt-image-2.5-flare", { resolution: "2K" });
	expect(estimateDerivedPrice({}, row, input, now)).toMatchObject({
		status: "unknown",
		reason: "missing-feed",
	});
	const official = generation("gpt-image-2.5-flare-official", { resolution: "2K" });
	expect(estimateDerivedPrice({ toapis: feed }, official.row, official.input, now)).toMatchObject({
		status: "unknown",
		reason: "rate-unavailable",
	});
});

test("Gemini quotes the image tier from metadata and keeps grounding totals unknown", () => {
	const model = "gemini-3.1-flash-image-preview";
	for (const grounding of ["none", "web", "image", "web_image"]) {
		const { row, input } = generation(model, {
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
	const { row, input } = generation("gpt-image-2.5-flare", { resolution: "2K" });
	const quote = (changes: Record<string, unknown>) =>
		estimateDerivedPrice({ toapis: feed }, row, { ...input, ...changes }, now);
	expect(quote({ n: 1 })).toMatchObject({ status: "known", usd: { perRequest: "0.03" } });
	expect(quote({ n: 2 })).toMatchObject({ status: "unknown", reason: "count-unpriced" });
	expect(
		quote({ metadata: { resolution: "2K", sequential_image_generation: "auto" } }),
	).toMatchObject({ status: "unknown", reason: "count-unpriced" });
});
