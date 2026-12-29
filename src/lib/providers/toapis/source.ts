import { docPages } from "../../../../pipeline/formats/doc-pages";
import { priceGuides } from "../../../../pipeline/prices/price-guides";
import type { SourceFile } from "../../../../pipeline/source";

/** Where CI reads ToAPIs' models and prices. The app does not use this file. */
export const source: SourceFile = {
	provider: "toapis",
	hosts: ["docs.toapis.com", "toapis.com"],
	models: docPages({
		index: "https://docs.toapis.com/docs/en/llms.txt",
		pages: ["/api-reference/images/", "/api-reference/videos/"],
		models: {
			url: "https://docs.toapis.com/docs/en/api-reference/models.md",
			headings: { image: "Image models", video: "Video models" },
		},
		referenceField: "client_business_id",
	}),
	prices: priceGuides({
		list: "https://toapis.com/api/pricing",
		guides: "https://toapis.com/model-guide/",
		field: "initialPricingRatesByModel",
	}),
};
