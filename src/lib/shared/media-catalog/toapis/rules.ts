// The reviewed rules a ToAPIs body is checked by (G10a D3): one per field whose page types custom
// sizes or a typed ratio beside its listed values, bound to the page's digest. The server and the
// deriver read them; the browser checks the same limits through each field's `custom` or `ratio`.
import { customSizeError, typedRatioError } from "../custom-size";
import type { ReviewedRule } from "../schema";
import { toapisAdmittedPages } from "./descriptors";

/**
 * A sequential set's `metadata.sequential_image_generation_options` (T3): exactly `{max_images: N}`
 * with N a whole number from 2 to the page's maximum. The server checks N equals `n`. Its
 * `image_urls` and `n` stay within the page's total, as on Poyo.ai's `seedream-4-edit`
 * (`rules.ts`); that rule replaces no construct, it adds the check.
 */
const sequentialRules = toapisAdmittedPages.flatMap((page): ReviewedRule[] => {
	const sequential = page.sequential;
	if (!sequential) return [];
	return [
		{
			id: `toapis ${page.models.join(", ")} sequential_image_generation_options`,
			model: page.models[0],
			models: page.models,
			operations: ["sequential-image-set"],
			source: "catalog",
			schemaSha256: page.markdownSha256,
			field: "sequential_image_generation_options",
			constructs: ["nested object"],
			quote: sequential.maxImages.quote,
			check: (value) => {
				const max =
					typeof value === "object" && value !== null && !Array.isArray(value)
						? (value as Record<string, unknown>).max_images
						: undefined;
				return Object.keys(value ?? {}).length === 1 &&
					typeof max === "number" &&
					Number.isSafeInteger(max) &&
					max >= 2 &&
					max <= sequential.max
					? null
					: `is not {max_images: N} with N from 2 to ${sequential.max}`;
			},
		},
		{
			id: `toapis ${page.models.join(", ")} image_urls total`,
			model: page.models[0],
			models: page.models,
			operations: ["sequential-image-set"],
			source: "catalog",
			schemaSha256: page.markdownSha256,
			field: "image_urls",
			constructs: [],
			quote: sequential.totalQuote.quote,
			check: (value, body) =>
				Array.isArray(value) &&
				value.length + (typeof body.n === "number" ? body.n : 1) > sequential.total
					? `with n exceeds the documented total of ${sequential.total}`
					: null,
		},
	];
});

const fieldRules = toapisAdmittedPages.flatMap((page) =>
	page.fields.flatMap((field): ReviewedRule[] => {
		const range = field.custom && "range" in field.custom ? field.custom.range : undefined;
		const ratio = field.customRatio;
		if (!range && !ratio) return [];
		const values = (field.values ?? []) as readonly (string | number)[];
		const custom = (value: unknown) =>
			(!!range && customSizeError(range, value) === null) ||
			(!!ratio && typedRatioError(ratio, value) === null);
		return [
			{
				id: `toapis ${page.models.join(", ")} ${field.wire}`,
				model: page.models[0],
				models: page.models,
				operations: ["text-to-image", "reference-image-edit", "sequential-image-set"],
				source: "catalog",
				schemaSha256: page.markdownSha256,
				field: field.wire,
				constructs: [],
				quote: field.quote.quote,
				values,
				check: (value) =>
					values.includes(value as string) || custom(value)
						? null
						: range
							? "is neither a listed value nor a WIDTHxHEIGHT within the page's range"
							: "is neither a listed value nor a W:H ratio within the page's range",
			},
		];
	}),
);

export const toapisRules: readonly ReviewedRule[] = [...fieldRules, ...sequentialRules];
