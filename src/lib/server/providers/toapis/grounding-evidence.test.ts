import { expect, test } from "bun:test";
import { toapisAdmittedPages } from "../../../shared/media-catalog/toapis/descriptors";
import {
	toapisGroundingDepositQueries,
	toapisGroundingUsdPerQuery,
} from "../../../shared/pricing/toapis-grounding-rate";
import { toapisGroundingBillingEvidence } from "./grounding-evidence";

const rateOf = (model: string) =>
	toapisGroundingBillingEvidence.find((evidence) => evidence.model === model)?.rate;

test("grounding billing evidence matches every admitted ToAPIs grounding page", () => {
	const groundingModels = toapisAdmittedPages
		.filter((page) => page.fields.some((field) => field.wire === "metadata.grounding"))
		.flatMap((page) => page.models);
	expect(toapisGroundingBillingEvidence.map((evidence) => evidence.model).sort()).toEqual(
		groundingModels.sort(),
	);
	for (const evidence of toapisGroundingBillingEvidence) {
		const page = toapisAdmittedPages.find((page) => page.models.includes(evidence.model));
		expect(page).toMatchObject({
			url: evidence.url,
			markdownSha256: evidence.markdownSha256,
			accessed: evidence.observedAt,
		});
		// Since 2026-12-09 the API pages state the deposit and point elsewhere for the rate.
		expect(evidence.quote).toContain(
			"Billed per executed search query (see the model pricing page",
		);
		expect(evidence.quote).toContain(`up to ${toapisGroundingDepositQueries} queries`);
		expect(evidence.quote).toContain("unused queries are refunded at settlement");
		expect(evidence.quote).not.toContain("$");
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
	]);
	for (const { rate } of published) {
		if (rate.state !== "published") throw new Error("unreachable");
		expect(rate.url).toStartWith("https://toapis.com/model-guide/");
		expect(rate.quote).toBe(
			`Web search (Grounding) · 2.8 credits / query · $${rate.usdPerExecutedQuery} / query`,
		);
		expect(rate.observedAt).toBe("2026-12-09");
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
