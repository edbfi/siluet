import { createHash } from "node:crypto";
import { elementSources, parseReferenceUrl } from "../../../../../shared/image-studio/references";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";

// Elements on Kling O1 and O3. The manuals (kling-o1.md:33,193–219, kling-o3.md:34,87–93)
// name a frontal view and optional others, and state no counts or file limits. The spec names the
// source of each Siluet limit. Every pin here binds requests with elements alone.
const fal = "https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/kling-image";
const o3 = {
	catalog: "26cc8c186945c63718b5f9920dcb66caf693027fcb69d45c317d0bba5a5ce8b4",
	rest: "09be1f794c0bc319d6cb20d10c4efeef1a647763989729f138e898819b946343",
	basis: "3ad367d62f1360f17e698e147babb29ffac63fafe144d34123b2b79c71b826dd",
	spec: "/api-manual/image-series/kling-o3.json",
	document: "d1d35020bf9e8573a477ca2b5067f96570676bfe50b250c5e67fd2ce75e4fff1",
};
const o3Manual = {
	"https://docs.poyo.ai/api-manual/image-series/kling-o3.md":
		"291dba58aba0677f5704cd322373af7f9f3641c483feea4ed6827442993132f4",
};
export const klingNamedEvidence = {
	"kling-o1-image-edit": {
		catalog: "b310747557e44f8df9a2953af9f32858abfad4f4ce31fc24d56abdcf7ac71b45",
		rest: "d4697067d8d71c27bea4e162e424a3a9754338916056ef90d9db043717db7ff2",
		basis: "4c4205540378fa9893022f49cc7201b3dde581ae927829429a8db840fead0e27",
		spec: "/api-manual/image-series/kling-o1.json",
		document: "13294dcd0e86dedab4455f6ea6145976fed442099468026093b999bfe7534218",
		pages: {
			"https://docs.poyo.ai/api-manual/image-series/kling-o1.md":
				"e70da87f1b3cd465577e24a8affd0cbf622a812229f107d033134e07b97b6e30",
			"https://kling.ai/document-api/api/image/o1/image-generation/create-image-generation.md":
				"ca9ece8cc84bb66c70aef3b63d991bc345dedc1abbf404d1509cec232710dcb2",
			"https://kling.ai/document-api/api/image/o1/elements/create-element.md":
				"520769ea55d73ef7687f7e265beb2a3ffe72360a5b4e147c0dcf4440f9070a58",
			[`${fal}/o1`]: "30c3685852d1110766c53c110a23479e587f45ea178827db87ff17f3b1e5a8ea",
		},
	},
	"kling-o3-image-edit": {
		...o3,
		pages: {
			...o3Manual,
			[`${fal}/o3/image-to-image`]:
				"b6cea4c7406d0df3ef1bd0ab62ec4b44e91c38210c0638a674152d29555b245f",
		},
	},
	// The manual calls this model “Prompt-only” (24) and still lists elements (34).
	"kling-o3-image": {
		...o3,
		pages: {
			...o3Manual,
			"https://poyo.ai/models/kling-o3-image/llms.txt":
				"73eda60b86bc92c6904100f56151bd1d47790b5e8817f6a5a7f873afcab10bb5",
			[`${fal}/o3/text-to-image`]:
				"47c6ff4148af50e912ecb12a4c66c56069f54570531df9b2a40a34ab0088beba",
		},
	},
} as const;

export const namedEvidenceFor = (model: string) =>
	Object.hasOwn(klingNamedEvidence, model)
		? klingNamedEvidence[model as keyof typeof klingNamedEvidence]
		: undefined;

/** Bind element sources to a request with elements. A plain edit keeps its row's own digest. */
export const namedElementContract = (model: string, contract: string) =>
	createHash("sha256")
		.update(canonicalJson({ contract, elements: namedEvidenceFor(model) ?? null }))
		.digest("hex");

const fields = ["frontal_image_url", "reference_image_urls"];
export const klingNamedRules = Object.entries(klingNamedEvidence).flatMap(([model, pins]) =>
	(["catalog", "rest"] as const).map(
		(source): ReviewedRule => ({
			id: `${model}-elements-${source}`,
			model,
			operations: [model === "kling-o3-image" ? "text-to-image" : "reference-image-edit"],
			source,
			schemaSha256: pins[source],
			field: "elements",
			constructs: ["nested object"],
			quote: "Recommended fields are `frontal_image_url` and optional `reference_image_urls`.",
			check(value, body) {
				const { image_urls } = body as Body;
				const text = model === "kling-o3-image";
				if (!text && !Array.isArray(image_urls)) return "needs a reference image";
				if (!Array.isArray(value)) return "invalid elements";
				const urls: unknown[] = Array.isArray(image_urls) ? [...image_urls] : [];
				const views: number[] = [];
				for (const item of value) {
					if (
						!item ||
						typeof item !== "object" ||
						Object.keys(item).some((key) => !fields.includes(key)) ||
						(Object.hasOwn(item, "reference_image_urls") &&
							(!Array.isArray(item.reference_image_urls) || !item.reference_image_urls.length))
					)
						return "invalid element views";
					const group = [item.frontal_image_url, ...(item.reference_image_urls ?? [])];
					views.push(group.length);
					urls.push(...group);
				}
				return elementSources(urls.length, views, 1, text ? 0 : 1) &&
					new Set(urls).size === urls.length &&
					urls.every((url) => typeof url === "string" && parseReferenceUrl(url)?.url === url)
					? null
					: "needs distinct public image URLs within the edit limits";
			},
		}),
	),
);
