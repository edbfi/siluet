import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";

// G5. The common language codes are a reviewed subset. No output dimensions or format
// are promised. Bind the input, price and the exact guides to this operation's Review.
export const translator = {
	model: "poyo-ai/image-translator",
	operation: "image-translation",
	catalog: {
		revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
		sha256: "047873bdbf987b9389bf57bdc62b45b9c329c1d4c30fc60cbf10cf2daf545936",
	},
	basis: "81b8ddc10139cbd3e4750dc7d5a2ccd3f862b6ab3ab784bb62f350481e61c9ac",
	input: "ec93b6abe075900a126f64d2300ed92daa84613716d090e4b817cf36f06d9973",
	openapi: {
		url: "https://docs.poyo.ai/api-manual/tools-series/image-translator.json",
		sha256: "6b6c6908ccb32873bf7159be671103bc6f8f785c61c12c537e684398664ef978",
	},
	guide: {
		url: "https://docs.poyo.ai/api-manual/tools-series/image-translator.md",
		sha256: "89ca297a7d604f9e5804e1a523415e811720d7aa5fe74d67eef53c12acce5327",
		bodySha256: "8b38e6819ee37bd301f8bdf74b67868e02c8cc31a57fdfc1f8e480ad0dcad6b9",
	},
	page: {
		url: "https://poyo.ai/models/image-translator/llms.txt",
		sha256: "d3b29e779013c251ebc40c420031b3ea699b65c58cfd9be5ec4d85190f0f196d",
	},
	status: {
		url: "https://docs.poyo.ai/api-manual/task-management/status.md",
		sha256: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
		bodySha256: "26a5e20eb2ab053df2c58dbee267bbbb5008d8ca03f84cc9cd9a0f12e0bd7b66",
	},
} as const;

// Already signed in the queue row's schemas alongside the REST input.
export const translatorCatalogSchema =
	"146610b085b861183446f790e686574a24e6b3c10366532d231942cfd88387c6";

const languages = ["en", "zh", "ja", "ko", "fr", "de", "es", "pt", "ru"];
export const translationRules = ["source_language", "target_language"].map(
	(field): ReviewedRule => {
		const values = field === "source_language" ? ["auto", ...languages] : languages;
		return {
			id: `translator-${field}`,
			model: translator.model,
			source: "rest",
			schemaSha256: translator.input,
			field,
			constructs: [],
			quote: `Common values: ${values.map((code) => `\`${code}\``).join(", ")}.`,
			values,
			check: (value) =>
				typeof value === "string" && values.includes(value) ? null : "Choose a listed language.",
		};
	},
);
