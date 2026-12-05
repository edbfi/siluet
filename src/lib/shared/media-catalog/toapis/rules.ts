// The reviewed rules a ToAPIs body is checked by (G10a D3): one per field whose page types custom
// sizes or a typed ratio beside its listed values, bound to the page's digest. The server and the
// deriver read them; the browser checks the same limits through each field's `custom` or `ratio`.
import { customSizeError, typedRatioError } from "../custom-size";
import type { ReviewedRule } from "../schema";
import { toapisAdmittedPages } from "./descriptors";

export const toapisRules: readonly ReviewedRule[] = toapisAdmittedPages.flatMap((page) =>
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
				operations: ["text-to-image", "reference-image-edit"],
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
