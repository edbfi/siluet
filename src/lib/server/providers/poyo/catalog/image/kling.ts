import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";

// kling-4.0-image: "When enable_sequential is true: 2–10" images, so true never goes with n: 1.
const klingSchema = "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c";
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

export const klingImageRules: readonly ReviewedRule[] = [...klingSequential, ...klingIndependent];
