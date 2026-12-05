import { expect, test } from "bun:test";
import { toapisAdmittedPages } from "../media-catalog/toapis/descriptors";
import { toapisGroundingBillingEvidence } from "./toapis-grounding-evidence";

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
		expect(evidence.quote).toContain(`$${evidence.usdPerExecutedQuery} per query`);
		expect(evidence.quote).toContain(`up to ${evidence.depositQueries} queries`);
		expect(evidence.quote).toContain("unused queries are refunded at settlement");
	}
});
