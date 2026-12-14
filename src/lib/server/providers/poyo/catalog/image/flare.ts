import type { CustomRange } from "../../../../../shared/media-catalog/custom-size";
import type { DisputedCombination, ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { checkRule, patternConstruct, sizeRule, transparentFormats } from "./fields";

// gpt-image-2.5 and 2.6 Flare and Sunburst. Each pair shares its catalog and REST schemas: the
// 2.5 rules cover gpt-image-2.5-sunburst, and the 2.6 rules gpt-image-2.6-sunburst.
const flareSizes = [
	"auto",
	"1:1",
	"2:3",
	"3:2",
	"4:3",
	"3:4",
	"4:5",
	"5:4",
	"16:9",
	"9:16",
	"21:9",
];
const flarePattern =
	"^(?:auto|1:1|2:3|3:2|4:3|3:4|4:5|5:4|16:9|9:16|21:9|\\s*\\d+\\s*[xX]\\s*\\d+\\s*)$";
const flareRange: CustomRange = {
	multipleOf: 16,
	maxSide: 3840,
	maxAspect: 3,
	minPixels: 655_360,
	maxPixels: 8_294_400,
};
const flareQuote =
	"Custom sizes work at any resolution and need dimensions divisible by 16, max edge 3840, aspect ratio at most 3:1, and total pixels 655360–8294400";
const flareAutoQuote = "auto lets the model choose the size at any resolution and is billed at 1K";
const docsPage = (slug: string) => `https://docs.poyo.ai/api-manual/image-series/${slug}.md`;
const generationPage = (version: "2.5" | "2.6"): DisputedCombination["pages"][number] => ({
	url: `https://poyo.ai/models/gpt-image-${version.replace(".", "-")}`,
	accessedAt: "2026-11-28",
	quote:
		'Once Size is auto, Resolution shows option "1K" [selected], option "2K" [disabled] and option "4K" [disabled]; a prior 2K resets to 1K.',
});
/**
 * `auto` with 2K or 4K: the docs pages and both schemas allow it ("works with any resolution and
 * is billed at the 1K tier"), and the catalog billing note and Poyo.ai's generation pages refuse it.
 * Siluet refuses the pair while they disagree (question 8).
 */
const flareDisputed = (
	version: "2.5" | "2.6",
	basis: string,
	docs: DisputedCombination["docs"],
) => ({
	question: 8 as const,
	schema: flareAutoQuote,
	billing: { sha256: basis, quote: "auto size only supports 1K" },
	docs,
	pages: [
		generationPage(version),
		...(version === "2.5"
			? [
					{
						url: "https://poyo.ai/models/gpt-image-2-5/llms.txt",
						accessedAt: "2026-11-28",
						sha256: "b17a057bb87127f050ec4455ddb5ce11ae6b6de3fba555caaf57bc1c2c1aa0c9",
						quote: flareAutoQuote,
					},
				]
			: []),
	],
});
const flare = {
	"2.5": {
		catalog: "500799cc08895c8a4c8460088293017f4f0d28156aae326bf8d1537d50785b14",
		rest: "5fde72b19903bce06912be8d95ea787d6558ba8bd38a354bee80bd568a981022",
		basis: "01e466528dd99dc3eaf54903b141a29b2db65fc1fed50785e84610b82209d171",
		docs: [
			{
				model: "gpt-image-2.5-flare",
				url: docsPage("gpt-image-2-5-flare"),
				sha256: "b33566c22ce42c9430279db537edeb7b20712210d64bc32032b81697d91ea9b3",
			},
			{
				model: "gpt-image-2.5-sunburst",
				url: docsPage("gpt-image-2-5-sunburst"),
				sha256: "7689c95d7174e0757b486cf27957a0c9c29f8c1b66f3164ffccc723424444a07",
			},
		],
	},
	"2.6": {
		catalog: "137c5f6682d15a8181f2f287740779b4ee0017e0edf987efef40fbe9b25f2d6e",
		rest: "722e20de1fe41ebdd636a8eef58925556a5fb78438388668bf81efca5230e2b7",
		basis: "f3f9ac385f0139b2807d20008f95ccdd5882c7c492842c227c2233f5ce2f103e",
		docs: [
			{
				model: "gpt-image-2.6-flare",
				url: docsPage("gpt-image-2-6-flare"),
				sha256: "73dbf36980eedbf1b256727a65300fe4f6b55fbda72d07397db8d2d3a0bd083a",
			},
			{
				model: "gpt-image-2.6-sunburst",
				url: docsPage("gpt-image-2-6-sunburst"),
				sha256: "c576a0740c0004053cd8585224e26732c772752371d371cb313abb2bfc048f1f",
			},
		],
	},
} as const;
function flareRules(version: "2.5" | "2.6"): ReviewedRule[] {
	const { basis, docs, ...digests } = flare[version];
	const model = `gpt-image-${version}-flare`;
	return (["catalog", "rest"] as const).flatMap((source): ReviewedRule[] => [
		sizeRule({
			id: `${model}-size-${source}`,
			model,
			source,
			schemaSha256: digests[source],
			// The catalog types size by a pattern outside the validator; the REST input by prose.
			constructs: source === "catalog" ? [patternConstruct(flarePattern)] : [],
			quote: flareQuote,
			values: flareSizes,
			range: flareRange,
			also: (value, body) =>
				value === "auto" && body.resolution !== undefined && body.resolution !== "1K"
					? "auto is billed at 1K, and Poyo.ai's sources disagree whether it takes 2K or 4K"
					: null,
			combinations: [
				{
					when: { size: "auto" },
					refuses: { resolution: ["2K", "4K"] },
					disputed: flareDisputed(version, basis, docs),
				},
			],
		}),
		checkRule({
			id: `${model}-background-${source}`,
			model,
			source,
			schemaSha256: digests[source],
			field: "background",
			...transparentFormats("transparent requires png or webp output."),
		}),
	]);
}

// output_compression on gpt-image-2.6-flare (and -sunburst, which shares both schemas). Optional,
// and refused unless the format is jpeg or webp.
const compressionRule = (source: "catalog" | "rest", quote: string): ReviewedRule =>
	checkRule({
		id: `gpt-image-2.6-flare-output-compression-${source}`,
		model: "gpt-image-2.6-flare",
		source,
		schemaSha256: flare["2.6"][source],
		field: "output_compression",
		quote,
		optional: ["text-to-image", "reference-image-edit"],
		omitted: "the upstream default compression applies",
		check: (_value, body) =>
			body.output_format === "jpeg" || body.output_format === "webp"
				? null
				: "is allowed only with output_format jpeg or webp",
		combinations: [
			{ when: { output_format: "png" }, refuses: { output_compression: [{ any: true }] } },
		],
	});
// The catalog's own words for the default each optional enum takes (REST: `default`).
const flarePreselects: ReviewedRule[] = [
	["complexity", "high", "Omit to use the default (high)."],
	["moderation", "auto", "Omit to use the default (auto)."],
].map(([field, preselect, quote]) =>
	checkRule({
		id: `gpt-image-2.6-flare-${field}-catalog`,
		model: "gpt-image-2.6-flare",
		source: "catalog",
		schemaSha256: flare["2.6"].catalog,
		field,
		quote,
		preselect,
	}),
);

export const flareImageRules: readonly ReviewedRule[] = [
	...flareRules("2.5"),
	...flareRules("2.6"),
	compressionRule("catalog", "Requires output_format jpeg or webp."),
	compressionRule(
		"rest",
		"Only allowed when output_format is jpeg or webp; any other format returns 400.",
	),
	...flarePreselects,
];
