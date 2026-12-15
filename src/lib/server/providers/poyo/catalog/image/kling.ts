import {
	elementSources,
	maxInputPositions,
	parseReferenceUrl,
} from "../../../../../shared/image-studio/references";
import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";

// kling-4.0-image: "When enable_sequential is true: 2–10" images, so true never goes with n: 1.
export const klingSchema = "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c";
const klingSequential = (["catalog", "rest"] as const).map(
	(source): ReviewedRule => ({
		id: `kling-4.0-image-sequential-${source}`,
		model: "kling-4.0-image",
		source,
		schemaSha256: klingSchema,
		field: null,
		constructs: [],
		quoteAt: "n",
		quote: "When enable_sequential is true: 2–10, default 4.",
		check: (body) =>
			(body as Body).enable_sequential === true && (body as Body).n === 1
				? "enable_sequential true needs n from 2 to 10"
				: null,
	}),
);
// "When enable_sequential is false: 1–9" (`kling-4-0-image.md:54`): n = 10 belongs to the series,
// so text and edit, which send false, offer 1–9 and sequential-image-set covers 10 (multi-output
// image sets spec, "Combined rules").
const klingIndependent = (["catalog", "rest"] as const).map(
	(source): ReviewedRule => ({
		id: `kling-4.0-image-independent-${source}`,
		model: "kling-4.0-image",
		operations: ["text-to-image", "reference-image-edit"],
		source,
		schemaSha256: klingSchema,
		field: "n",
		constructs: [],
		quote: "When enable_sequential is false: 1–9, default 1.",
		maximum: 9,
		check: (value, body) =>
			(body as Body).enable_sequential !== true && typeof value === "number" && value > 9
				? "is above 9 without enable_sequential"
				: null,
	}),
);

// Pinned catalog ecfa180:22439–22495,22589–22608 and OpenAPI :143–201,229–238.
// The manual (40–54, 66, 85–129) illustrates edits with elements and series separately.
const documentDigest = "798fd5e252a871e54a12b22ae7146914c39926ba3bc8fd258b5e7f8a3480470b";
export const klingElementEvidence = {
	spec: "/api-manual/image-series/kling-4-0-image.json",
	manualUrl: "https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md",
	schema: klingSchema,
	openapi: documentDigest,
	manual: "7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7",
	basis: "9fa9e4a3eb4352e70df62ee1afe0a3e05780ef6ba255bd55977c24d36e9e3e52",
	slots: maxInputPositions,
	schemaQuote: "used together with image_urls",
	manualQuote: "at least one image in `image_urls`",
};
export const elementQuote = klingElementEvidence.schemaQuote;
export const klingSeriesInference = {
	quotes: [
		"Selects image-to-image mode.",
		"`true` generates a coherent image series of `n` images, returned in order.",
		"Images are returned in `files` as PNG. An image series is returned in order.",
	],
	combination:
		"Editing follows image_urls independently of enable_sequential. Combining elements and ordered output is inferred.",
};
const klingElements = (series: boolean) =>
	(["catalog", "rest"] as const).map(
		(source): ReviewedRule => ({
			id: `kling-4.0-image-${series ? "series-" : ""}elements-${source}`,
			model: "kling-4.0-image",
			operations: [series ? "sequential-image-set" : "reference-image-edit"],
			source,
			schemaSha256: klingSchema,
			field: "kling_elements",
			constructs: ["nested object"],
			quote: elementQuote,
			page: {
				url: klingElementEvidence.manualUrl,
				sha256: klingElementEvidence.manual,
				quotes: [klingElementEvidence.manualQuote, ...(series ? klingSeriesInference.quotes : [])],
			},
			check(value, body) {
				const { image_urls, enable_sequential, prompt, n, size, resolution } = body as Body;
				if (
					!Array.isArray(image_urls) ||
					!Array.isArray(value) ||
					value.length > 7 ||
					image_urls.length > 9 ||
					enable_sequential !== series ||
					typeof prompt !== "string" ||
					!prompt.trim() ||
					typeof n !== "number" ||
					typeof size !== "string" ||
					typeof resolution !== "string"
				)
					return "needs a reference image and the selected output mode";
				const urls = [...image_urls],
					views = [];
				for (const item of value) {
					if (
						!item ||
						typeof item !== "object" ||
						Object.keys(item).length !== 1 ||
						!Object.hasOwn(item, "element_input_urls") ||
						!Array.isArray(item.element_input_urls) ||
						item.element_input_urls.length > 4
					)
						return "invalid element views";
					views.push(item.element_input_urls.length);
					urls.push(...item.element_input_urls);
				}
				const roles = elementSources(urls.length, views);
				if (
					!roles ||
					new Set(urls).size !== urls.length ||
					urls.some((url) => typeof url !== "string" || parseReferenceUrl(url)?.url !== url)
				)
					return "needs distinct public image URLs within the edit limits";
				return null;
			},
		}),
	);
export const klingImageRules: readonly ReviewedRule[] = [
	...klingSequential,
	...klingIndependent,
	...klingElements(false),
	...klingElements(true),
];
