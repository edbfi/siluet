import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { checkRule, patternConstruct, sizeRule, transparentFormats } from "./fields";

// MAI Image 2.6 and 2.7, each with its Flash ID on the same schemas.
const maiRatios = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"];
const maiPattern = "^(?:1:1|4:3|3:4|3:2|2:3|16:9|9:16|\\s*\\d+\\s*[xX]\\s*\\d+\\s*)$";
const mai = {
	"2.6": {
		catalog: "2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8",
		rest: "b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b",
		range: { multipleOf: 32, minSide: 768, maxPixels: 2_359_296 },
		quote:
			"Custom sizes need both sides divisible by 32, each side at least 768, and total pixels at most 2359296",
	},
	"2.7": {
		catalog: "7bdd86234c2887f8fa744442f66af8dcb0a219b327b8082b14da1af48491284a",
		rest: "aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf",
		range: { multipleOf: 16, minSide: 768, maxPixels: 4_194_304 },
		quote:
			"Custom sizes need both sides divisible by 16, each side at least 768, and total pixels at most 4194304",
	},
} as const;
function maiRules(version: "2.6" | "2.7"): ReviewedRule[] {
	const { range, quote, ...digests } = mai[version];
	const model = `mai-image-${version}`;
	return (["catalog", "rest"] as const).flatMap((source): ReviewedRule[] => [
		sizeRule({
			id: `${model}-size-${source}`,
			model,
			source,
			schemaSha256: digests[source],
			constructs: source === "catalog" ? [patternConstruct(maiPattern)] : [],
			quote,
			values: maiRatios,
			range,
			// MAI 2.7 edits may leave size out: "With image_urls and no size, the output follows the
			// aspect ratio of the first reference image at about 1 megapixel."
			...(version === "2.7" && {
				optional: ["reference-image-edit"],
				omitted:
					"the output follows the aspect ratio of the first reference image at about 1 megapixel",
			}),
		}),
		...(version === "2.7"
			? [
					checkRule({
						id: `${model}-background-${source}`,
						model,
						source,
						schemaSha256: digests[source],
						field: "background",
						...transparentFormats("requires output_format png or webp"),
					}),
				]
			: []),
	]);
}

export const maiImageRules: readonly ReviewedRule[] = [...maiRules("2.6"), ...maiRules("2.7")];
