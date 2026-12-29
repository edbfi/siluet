import { openApi } from "../../../../pipeline/formats/openapi";
import { tierPage } from "../../../../pipeline/prices/tiers";
import type { SourceFile } from "../../../../pipeline/source";

/** Where CI reads Siray.ai's models and prices. The app does not use this file. */
export const source: SourceFile = {
	provider: "siray",
	hosts: ["docs.siray.ai", "siray.ai"],
	models: openApi({
		index: "https://docs.siray.ai/_llms/api-reference.txt",
		pages: "https://docs.siray.ai/api-reference/model-api/",
		specs: "https://docs.siray.ai/api-reference/openapi-spec/",
	}),
	prices: tierPage({ url: "https://siray.ai/pricing/" }),
};
