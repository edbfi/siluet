import type { SourceFile } from "../../../../pipeline/source";

/** Where CI reads ToAPIs' models. The app does not use this file. */
export const source: SourceFile = {
	provider: "toapis",
	priceToken: "TOAPIS_PRICING_TOKEN",
	hosts: ["docs.toapis.com", "toapis.com", "api.toapis.com"],
	format: "doc-pages",
	index: "https://docs.toapis.com/docs/en/llms.txt",
	pages: ["/api-reference/images/", "/api-reference/videos/"],
	models: {
		url: "https://docs.toapis.com/docs/en/api-reference/models.md",
		headings: { image: "Image models", video: "Video models" },
	},
	referenceField: "client_business_id",
	prices: {
		account: "https://api.toapis.com/api/v1/pricing",
		public: "https://toapis.com/api/pricing",
	},
};
