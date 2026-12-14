import { galleryImageLimits } from "../../../../../shared/gallery/limits";
import {
	type CustomRange,
	canonicalSize,
	customSizeError,
	rangePixels,
} from "../../../../../shared/media-catalog/custom-size";
import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";

// Each rule is bound to one schema's SHA-256 on one source. Where two IDs share a schema, the one
// rule covers both, and its comment names the sibling.

const unqualifiedCustom = "class not yet qualified: custom size";
/**
 * A size rule's custom branch until the class is qualified. A documented range whose largest size
 * is over Gallery's limit is one envelope item for the whole range: custom sizes keep the
 * standard profile's 20 MP, which G13b leaves as it is.
 */
const customBranch = (range: CustomRange): NonNullable<ReviewedRule["custom"]> =>
	(rangePixels(range) ?? Number.POSITIVE_INFINITY) > galleryImageLimits.pixels
		? {
				state: "pending",
				reason: "custom sizes cross Gallery's image limits",
				envelope: true,
				range,
			}
		: { state: "pending", reason: unqualifiedCustom, range };

export const patternConstruct = (pattern: string) => `pattern ${JSON.stringify(pattern)}`;

/**
 * A listed-or-custom size rule: a listed value passes, and any other value must be a canonical
 * `WIDTHxHEIGHT` within the documented range. `also` adds the rule's cross-field checks.
 */
export function sizeRule(rule: {
	id: string;
	model: string;
	source: "catalog" | "rest";
	schemaSha256: string;
	constructs: readonly string[];
	quote: string;
	values: readonly string[];
	range: CustomRange;
	also?: (value: string, body: Body) => string | null;
	combinations?: ReviewedRule["combinations"];
	optional?: readonly string[];
	omitted?: string;
}): ReviewedRule {
	const { range, also, values, ...rest } = rule;
	return {
		...rest,
		field: "size",
		values,
		custom: customBranch(range),
		check: (value, body) => {
			if (typeof value !== "string") return "must be a string";
			if (!values.includes(value)) {
				if (!canonicalSize(value)) return "is neither a listed size nor a canonical WIDTHxHEIGHT";
				const error = customSizeError(range, value);
				if (error) return error;
			}
			return also?.(value, body) ?? null;
		},
	};
}

/** A construct-less rule: it only adds its check to a typed field, which keeps its kind. */
export const checkRule = (
	rule: Omit<ReviewedRule, "constructs" | "check"> & {
		check?: ReviewedRule["check"];
	},
): ReviewedRule => ({ constructs: [], check: () => null, ...rule });

export const transparentFormats = (
	quote: string,
	message = "transparent requires png or webp output",
) => ({
	quote,
	check: (value: unknown, body: Body) =>
		value === "transparent" && body.output_format === "jpeg" ? message : null,
	combinations: [{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } }],
});
