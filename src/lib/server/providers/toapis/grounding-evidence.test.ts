import { expect, test } from "bun:test";
import { toapisAdmittedPages } from "../../../shared/media-catalog/toapis/descriptors";
import {
	toapisGroundingDepositQueries,
	toapisGroundingUsdPerQuery,
} from "../../../shared/pricing/toapis-grounding-rate";
import {
	nanoStandardGroundingEvidence,
	toapisGroundingBillingEvidence,
} from "./grounding-evidence";

const rateOf = (model: string) =>
	toapisGroundingBillingEvidence.find((evidence) => evidence.model === model)?.rate;

test("billing evidence matches every ToAPIs page offering grounding", () => {
	const allEvidence = [...toapisGroundingBillingEvidence, nanoStandardGroundingEvidence];
	const groundingModels = toapisAdmittedPages
		.filter((page) =>
			page.fields.some((field) => field.wire === "metadata.grounding" && !field.gap),
		)
		.flatMap((page) => page.models);
	expect(allEvidence.map(({ model }) => model).sort()).toEqual(groundingModels.sort());
	for (const { model, url, markdownSha256, observedAt } of allEvidence) {
		const page = toapisAdmittedPages.find((page) => page.models.includes(model));
		expect(page).toMatchObject({ url, markdownSha256, accessed: observedAt });
	}
	expect(nanoStandardGroundingEvidence.model).toBe("gemini-nano-banana-3");
	expect(nanoStandardGroundingEvidence.quote).toContain("at no extra surcharge");
	expect(nanoStandardGroundingEvidence.quote).toContain(
		"do not return `grounding_metadata` citation links",
	);
	expect(rateOf(nanoStandardGroundingEvidence.model)).toBeUndefined();
	for (const evidence of toapisGroundingBillingEvidence) {
		expect(evidence.quote).toContain("Billed per executed search query");
		expect(evidence.quote.replaceAll("`", "")).toContain(
			`up to ${toapisGroundingDepositQueries} queries`,
		);
		expect(evidence.quote).toContain("unused queries are refunded at settlement");
	}
});

test("the grounding rate comes from each official model guide, and is unpublished for the preview", () => {
	const published = toapisGroundingBillingEvidence.filter(
		(evidence) => evidence.rate.state === "published",
	);
	expect(published.map((evidence) => evidence.model).sort()).toEqual([
		"gemini-3-pro-image-official",
		"gemini-3.1-flash-image-official",
		"gemini-nano-banana-2.1-official",
		"gemini-nano-banana-3-official",
	]);
	for (const { rate, observedAt, model, quote } of published) {
		if (rate.state !== "published") throw new Error("unreachable");
		expect(rate.url).toStartWith("https://toapis.com/model-guide/");
		expect(rate.quote).toBe(
			`Web search (Grounding) · 2.8 credits / query · $${rate.usdPerExecutedQuery} / query`,
		);
		if (model === "gemini-nano-banana-3-official") {
			// The re-pinned API page itself confirms the previously observed guide rate.
			expect(rate.observedAt).toBe("2026-12-11");
			expect(quote).toContain(`$${rate.usdPerExecutedQuery}`);
		} else expect(rate.observedAt).toBe(observedAt);
	}
	expect(rateOf("gemini-3.1-flash-image-preview")).toMatchObject({
		state: "unpublished",
	});
	expect(rateOf("gemini-2.5-flash-image-preview")).toBeUndefined();
});

test("Review's grounding rates are exactly the published guide rates", () => {
	expect(toapisGroundingUsdPerQuery).toEqual(
		Object.fromEntries(
			toapisGroundingBillingEvidence.flatMap(({ model, rate }) =>
				rate.state === "published" ? [[model, rate.usdPerExecutedQuery]] : [],
			),
		),
	);
});
