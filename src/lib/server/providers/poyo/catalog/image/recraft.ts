// G6. Only the raster text keys share these reviewed declarations. The two
// vector IDs use the same schema but have a different result contract.
import { recraftRasterModels } from "../../../../../shared/image-studio/recraft-colors";
import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";

const catalog = "e44ebab8d08058c0e80b3aca42ba18f0168a05a6e0c3e8d5d9d4db0d8fc28a54";
const rest = "e85925c933fe239a07267411d63403b5fc7431b95465083821bc6ae3ecbf6b0f";

function rgb(value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).length !== 3
	)
		return false;
	return ["r", "g", "b"].every((channel) => {
		const n = (value as Record<string, unknown>)[channel];
		return (
			Object.hasOwn(value, channel) &&
			typeof n === "number" &&
			Number.isInteger(n) &&
			n >= 0 &&
			n <= 255
		);
	});
}

export const recraftRules = (["catalog", "rest"] as const).flatMap((source): ReviewedRule[] => {
	const fromCatalog = source === "catalog";
	const scope = {
		source,
		model: recraftRasterModels[0],
		models: recraftRasterModels,
		schemaSha256: fromCatalog ? catalog : rest,
		...(fromCatalog && { restSha256: rest }),
		operations: ["text-to-image"],
		optional: ["text-to-image"],
	} as const;
	return [
		{
			...scope,
			id: `recraft-colors-${source}`,
			field: "colors",
			constructs: ["nested object"],
			quote: fromCatalog
				? "Optional preferred palette, up to 10 RGB colors"
				: "Omit or pass [] for no palette.",
			check: (value) =>
				Array.isArray(value) && value.length <= 10 && [...value].every(rgb)
					? null
					: "must be a palette of up to 10 RGB colors",
		},
		{
			...scope,
			id: `recraft-background-${source}`,
			field: "background_color",
			constructs: [fromCatalog ? "anyOf" : "nested object"],
			quote: fromCatalog
				? "Optional preferred background color as an RGB object, or null."
				: "Omit or pass null to let the model choose.",
			check: (value) => (value === null || rgb(value) ? null : "must be one RGB color or null"),
		},
	];
});
