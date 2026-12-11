// Reviewed rules and overrides, each bound to the SHA-256 of the canonical schema it was checked
// against. A changed schema makes it stale: the construct it replaced is uncovered again, and
// the override no longer narrows the row. Overrides may only narrow.
import { galleryImageLimits } from "../gallery/limits";
import { type ReferenceHint, referenceOperations } from "../video-studio/poyo-references";
import { type CustomRange, canonicalSize, customSizeError, rangePixels } from "./custom-size";
import imageNotes from "./image-output-notes.json";
import type { StatedType, ValueMatch } from "./queue-row";
import { videoReferenceNotes } from "./reference-notes";
import type { Body, DisputedCombination, ReviewedRule } from "./schema";
import videoNotes from "./video-output-notes.json";
import { videoExclusions, videoOverrides, videoRules } from "./video-rules";

const ratios = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
const tier = (longEdge: number) => (longEdge <= 1024 ? "1K" : longEdge <= 2048 ? "2K" : "4K");

/**
 * flux-3-klein `size`: exactly `oneOf` [an enum of seven ratios, `pattern: ^\d+x\d+$`]. Siluet
 * sends canonical `WxH`. Catalog `ec73207`, unchanged since `747e5d7`: "Custom dimensions must
 * each be 256-4096, divisible by 16, and accompanied by an explicit matching resolution";
 * `resolution`: "For custom dimensions, the long edge selects the tier: at most 1024 = 1K,
 * above 1024 through 2048 = 2K, above 2048 through 4096 = 4K."
 */
function fluxKleinSize(value: unknown, body: Body) {
	if (typeof value !== "string") return "must be a string";
	if (ratios.includes(value)) return null;
	const match = /^(\d+)x(\d+)$/.exec(value);
	if (!match) return "is neither a listed ratio nor WIDTHxHEIGHT";
	// Siluet sends canonical WxH only.
	if (/^0|x0/.test(value)) return "has a side with a leading zero";
	const [width, height] = [Number(match[1]), Number(match[2])];
	if ([width, height].some((side) => side < 256 || side > 4096))
		return "has a side outside 256-4096";
	if ([width, height].some((side) => side % 16)) return "has a side not divisible by 16";
	if (body.resolution !== tier(Math.max(width, height)))
		return `needs resolution ${tier(Math.max(width, height))}`;
	return null;
}

const fluxKleinQuote =
	"Custom dimensions must each be 256-4096, divisible by 16, and accompanied by an explicit matching resolution.";

// The OpenAPI input's `size` is a `oneOf` of the same ratios and a described WIDTHxHEIGHT
// branch, with the same sentence, so the rule replaces both sources' constructs.
const fluxKlein = (
	model: string,
	source: "catalog" | "rest",
	schemaSha256: string,
): ReviewedRule => ({
	id: `${model}-size-${source}`,
	model,
	source,
	schemaSha256,
	field: "size",
	constructs: ["oneOf"],
	quote: fluxKleinQuote,
	check: fluxKleinSize,
	values: ratios,
	custom: {
		state: "pending",
		reason: "class not yet qualified: custom size",
		range: { minSide: 256, maxSide: 4096, multipleOf: 16 },
	},
	// "accompanied by an explicit matching resolution": the long edge selects the tier.
	combinations: [
		{
			when: { size: { custom: true, longEdgeAtMost: 1024 } },
			refuses: { resolution: ["2K", "4K"] },
		},
		{
			when: { size: { custom: true, longEdgeAbove: 1024, longEdgeAtMost: 2048 } },
			refuses: { resolution: ["1K", "4K"] },
		},
		{
			when: { size: { custom: true, longEdgeAbove: 2048 } },
			refuses: { resolution: ["1K", "2K"] },
		},
	],
});

/**
 * seedream-4.5 and seedream-5.0-lite `size` (and their edit IDs, on the same schemas): `oneOf`
 * [an enum of tiers and ratios, a `WIDTHxHEIGHT` string, an object of width and height]. Neither
 * source documents a range or tier for custom sizes (question 11), and the object is a nested
 * object, so only the listed values are accepted.
 */
function seedreamSize(listed: readonly string[]) {
	return (value: unknown) =>
		typeof value === "string" && listed.includes(value)
			? null
			: typeof value === "string" && /^\s*\d+\s*[xX]\s*\d+\s*$/.test(value)
				? "is a custom size, which Siluet does not send (question 11)"
				: "is not a listed size";
}
const seedreamRatios = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"];
const seedream = (
	model: string,
	source: "catalog" | "rest",
	schemaSha256: string,
	tiers: readonly string[],
): ReviewedRule => {
	const values = [...tiers, ...seedreamRatios];
	return {
		id: `${model}-size-${source}`,
		model,
		source,
		schemaSha256,
		field: "size",
		constructs: ["oneOf"],
		quote: "Ratio preset: `1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`, `21:9`",
		check: seedreamSize(values),
		values,
		custom: { state: "unknown", reason: "custom sizes: no documented range or tier", question: 11 },
	};
};

/**
 * seedream-4-edit `image_urls` (catalog and REST share schema `25ebbc68`): "The total of
 * image_urls plus n must not exceed 15". `image_urls` keeps `maxItems: 10`, so one image allows
 * all 10 references and 10 references allow at most 5 images; Review refuses more first
 * (`image-counts.ts`). The rule replaces no construct: it adds the check.
 */
const seedream4Total = "The total of image_urls plus n must not exceed 15.";
const seedream4Edit = (source: "catalog" | "rest"): ReviewedRule => ({
	id: `seedream-4-edit-image-urls-${source}`,
	model: "seedream-4-edit",
	source,
	schemaSha256: "25ebbc685c4f0ae8bb1067ad3a1aa95e9b39b0f6b397eec960db266dbed86eb6",
	field: "image_urls",
	constructs: [],
	quote: seedream4Total,
	check: (value, body) =>
		Array.isArray(value) && value.length + (typeof body.n === "number" ? body.n : 1) > 15
			? "with n exceeds the documented total of 15"
			: null,
});

/**
 * gpt-image-2 and gpt-image-2-edit `size` (both IDs share catalog `c4276e0f` and REST `b3f7168c`):
 * a prose-only string. "Preset values: `auto`, `1:1`, `2:3`, `3:2`, `4:3`, `3:4`, `4:5`, `5:4`,
 * `16:9`, `9:16`, `21:9`." Custom sizes follow the pinned page's "Custom Size Constraints" and
 * "Resolution Rules", quoted in `gptImage2Constraints`. Siluet offers the presets; custom sizes
 * wait for the class (G6). `auto` refuses any resolution but 1K, and 4K on a preset other than
 * `16:9`, `9:16` or `21:9` is downgraded to 2K, so it is refused there. `4K` is offered where it
 * applies; no source gives its pixel size, so Review states Gallery's limit (`undocumentedTiers`).
 */
const gptImage2Presets = [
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
const gptImage2FourK = ["16:9", "9:16", "21:9"];
/** The pinned page's words, at its SHA-256 (page-reviews.json records the same text). */
export const gptImage2Constraints = [
	"Images with `size` set to `auto` or without a `size` parameter will always use **1K** resolution",
	"Both dimensions must be divisible by 16",
	"Maximum edge length: 3840 pixels",
	"Aspect ratio: up to 3:1",
	"Total pixels: between 655,360 and 8,294,400",
	"Custom size (`WIDTHxHEIGHT`) requires `resolution` to be `2K` or `4K`.",
	"`4K` applies to `16:9`, `9:16`, `21:9`, or custom sizes with a 3840-pixel edge. All other 4K selections are automatically downgraded to 2K.",
];
function gptImage2Size(value: unknown, body: Body) {
	if (typeof value !== "string") return "must be a string";
	const fourK = "4K applies only to 16:9, 9:16, 21:9 or a 3840-pixel edge";
	if (gptImage2Presets.includes(value)) {
		if (value === "auto" && body.resolution !== undefined && body.resolution !== "1K")
			return "auto always uses 1K resolution";
		if (body.resolution === "4K" && !gptImage2FourK.includes(value)) return fourK;
		return null;
	}
	// Siluet sends canonical WIDTHxHEIGHT only.
	const match = /^([1-9]\d*)x([1-9]\d*)$/.exec(value);
	if (!match) return "is not a listed size or a canonical WIDTHxHEIGHT";
	const [width, height] = [Number(match[1]), Number(match[2])];
	const [long, short] = [Math.max(width, height), Math.min(width, height)];
	if (width % 16 || height % 16) return "has a side not divisible by 16";
	if (long > 3840) return "has an edge over 3840 pixels";
	if (long > 3 * short) return "has an aspect ratio over 3:1";
	if (width * height < 655_360) return "has fewer than 655,360 pixels";
	if (width * height > 8_294_400) return "has more than 8,294,400 pixels";
	if (body.resolution !== "2K" && body.resolution !== "4K") return "needs resolution 2K or 4K";
	if (body.resolution === "4K" && long !== 3840) return fourK;
	return null;
}
const gptImage2 = (source: "catalog" | "rest", schemaSha256: string): ReviewedRule => ({
	id: `gpt-image-2-size-${source}`,
	model: "gpt-image-2",
	source,
	schemaSha256,
	field: "size",
	constructs: [],
	quote:
		"Preset values: `auto`, `1:1`, `2:3`, `3:2`, `4:3`, `3:4`, `4:5`, `5:4`, `16:9`, `9:16`, `21:9`.",
	page: {
		url: "https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md",
		sha256: "991a81b61c8f85cfd76ae64ec31d3110f0c879ca5c9e8dd3ed9c95f28ffa0c45",
		quotes: gptImage2Constraints,
	},
	check: gptImage2Size,
	values: gptImage2Presets,
	custom: {
		state: "pending",
		reason: "class not yet qualified: custom size",
		range: {
			multipleOf: 16,
			maxSide: 3840,
			maxAspect: 3,
			minPixels: 655_360,
			maxPixels: 8_294_400,
		},
	},
	combinations: [
		{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
		// "Custom size (WIDTHxHEIGHT) requires resolution to be 2K or 4K", and "4K applies to ...
		// custom sizes with a 3840-pixel edge" (R3.2).
		{ when: { size: { custom: true } }, refuses: { resolution: ["1K"] } },
		{ when: { size: { custom: true, longEdgeNot: 3840 } }, refuses: { resolution: ["4K"] } },
		// The composer refuses 4K beside the presets the page does not give it.
		...gptImage2Presets
			.filter((size) => size !== "auto" && !gptImage2FourK.includes(size))
			.map((size) => ({ when: { size }, refuses: { resolution: ["4K"] } })),
	],
});

// ── Closed-absent image rows (G6) ───────────────────────────────────────────────────────────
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

const patternConstruct = (pattern: string) => `pattern ${JSON.stringify(pattern)}`;

/**
 * A listed-or-custom size rule: a listed value passes, and any other value must be a canonical
 * `WIDTHxHEIGHT` within the documented range. `also` adds the rule's cross-field checks.
 */
function sizeRule(rule: {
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
const checkRule = (
	rule: Omit<ReviewedRule, "constructs" | "check"> & {
		check?: ReviewedRule["check"];
	},
): ReviewedRule => ({ constructs: [], check: () => null, ...rule });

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
const transparentFormats = (
	quote: string,
	message = "transparent requires png or webp output",
) => ({
	quote,
	check: (value: unknown, body: Body) =>
		value === "transparent" && body.output_format === "jpeg" ? message : null,
	combinations: [{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } }],
});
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

// Ideogram v4.5-edit, v4.6 and v4.6-edit: one rule per ID and source.
const ideogramSizes = ["auto", "1:1", "1:1 HD", "4:3", "3:4", "16:9", "9:16"];
const ideogramPattern = "^(auto|1:1|1:1 HD|4:3|3:4|16:9|9:16|[0-9]+x[0-9]+)$";
const ideogramRange: CustomRange = { minSide: 256, maxSide: 4096, multipleOf: 32, maxAspect: 6 };
const ideogram45EditRange: CustomRange = {
	minSide: 256,
	multipleOf: 32,
	maxPixels: 4_194_304,
	maxAspect: 6,
};
const ideogram = {
	"ideogram-v4.5-edit": {
		catalog: "897bea75c6b9964bf69ab93e4d17b9fdae1d9e600936f8e87caba7c6bdcc1d10",
		rest: "a94479ff18e454b562428e5b8ad0df88d87dfb298f05c11feacacf57856dbe9c",
	},
	"ideogram-v4.6": {
		catalog: "3b382dae71633bb42f146778c2bf0494fa7be2fc4ccb6f962fa7bce0f9030c4a",
		rest: "839dd045d13b2f59da0267122f5dcd488bec595dc13f7c4630ae74c518114ee9",
	},
	"ideogram-v4.6-edit": {
		catalog: "6d63d0daaccb6b15f7cd61d9fc5d89f972ebc5a27afe21d3ff86c236a2c898bf",
		rest: "6aeb4e58fff5160b86dd4e5ca76f612c5ae60324d3845f16a2681aa272717ce6",
	},
} as const;
type IdeogramModel = keyof typeof ideogram;
/** `edit_precision: "high"` forces `size: "auto"`: every listed ratio and custom size is refused. */
const forcedAuto = [...ideogramSizes.filter((size) => size !== "auto"), { custom: true as const }];
// "very_low is only available for outputs up to 4,194,304 pixels": auto and the ratio presets are
// always 2K, so only an explicit size above it refuses very_low (ruling 3).
const veryLowPixels = 4_194_304;
const veryLowQuote = {
	catalog:
		"very_low is only available for outputs up to 2048x2048 pixels in area (4,194,304 pixels).",
	rest: "very_low is only available for outputs up to 4,194,304 pixels (2048x2048 in area).",
} as const;
const qualityRule = (model: IdeogramModel, source: "catalog" | "rest"): ReviewedRule =>
	checkRule({
		id: `${model}-quality-${source}`,
		model,
		source,
		schemaSha256: ideogram[model][source],
		field: "quality",
		quote: veryLowQuote[source],
		check: (value, body) => {
			const size = canonicalSize(body.size);
			return value === "very_low" && size && size.width * size.height > veryLowPixels
				? "very_low is not available above 4,194,304 pixels"
				: null;
		},
		combinations: [
			{
				when: { size: { custom: true, pixelsAbove: veryLowPixels } },
				refuses: { quality: ["very_low"] },
			},
		],
	});
const ideogramSizeQuote: Record<IdeogramModel, Record<"catalog" | "rest", string>> = {
	"ideogram-v4.5-edit": {
		catalog:
			"Minimum dimension 256; multiples of 32; at most 4194304 pixels; aspect ratio at most 6:1.",
		rest: "Minimum dimension 256; multiples of 32; at most 4194304 pixels; aspect ratio at most 6:1.",
	},
	"ideogram-v4.6": {
		catalog:
			"WIDTHxHEIGHT with sides of 256-4096 pixels, multiples of 32, and an aspect ratio within 1:6 and 6:1",
		rest: "Custom sides must be 256-4096 pixels and multiples of 32, with an aspect ratio within 1:6 and 6:1",
	},
	"ideogram-v4.6-edit": {
		catalog:
			"WIDTHxHEIGHT (sides of 256-4096 pixels, multiples of 32, aspect ratio within 1:6 and 6:1) are only allowed for regular edits without mask_url",
		rest: "WIDTHxHEIGHT (sides of 256-4096 pixels, multiples of 32, aspect ratio within 1:6 and 6:1) are only allowed for regular edits without mask_url",
	},
};
/** Siluet sends only public URLs; local files go through Poyo.ai uploads, never a data URI. */
const ideogramUrlPatterns: Record<IdeogramModel, string | null> = {
	"ideogram-v4.5-edit": "^(https?://\\S+|data:image/\\S+)$",
	"ideogram-v4.6": null,
	"ideogram-v4.6-edit": "^(https?://\\S+|data:image/[A-Za-z0-9.+-]+;base64,\\S+)$",
};
function urlError(value: unknown, base64: boolean) {
	const urls = Array.isArray(value) ? value : [value];
	for (const url of urls) {
		if (typeof url !== "string") return "must be a URL";
		if (/^https?:\/\/\S+$/.test(url)) continue;
		if (
			base64 &&
			/^data:image\//.test(url) &&
			!/^data:image\/[A-Za-z0-9.+-]+;base64,\S+$/.test(url)
		)
			return "does not match the data:image/<type>;base64, form";
		return /^data:image\//.test(url)
			? "is a data:image URI, which Siluet never sends"
			: "does not match its pattern";
	}
	return null;
}
const ideogramUrlQuotes: Record<string, Record<string, string>> = {
	"ideogram-v4.5-edit": {
		image_urls: "Exactly one primary source image.",
		mask_url: "Same dimensions as the source.",
		reference_image_urls: "Up to four reference images; at most three when mask_url is provided.",
	},
	"ideogram-v4.6-edit": {
		image_urls: "Exactly one source image",
		mask_url: "Optional mask with the same dimensions as the source.",
		reference_image_urls: "Optional reference images",
	},
};
/**
 * The edit IDs' top-level `allOf`: a mask forces `size: auto` and at most three references, and
 * `edit_precision: high` forces `size: auto` (and, on v4.6-edit, refuses `background`). On v4.6-edit
 * `context_window: auto` needs a mask and `high`.
 */
function ideogramAllOf(model: IdeogramModel, body: Body) {
	const explicit = body.size !== undefined && body.size !== "auto";
	if (body.mask_url !== undefined) {
		if (explicit) return "allows only size auto with a mask";
		if (Array.isArray(body.reference_image_urls) && body.reference_image_urls.length > 3)
			return "allows at most three reference images with a mask";
	}
	if (body.edit_precision === "high") {
		if (explicit) return "allows only size auto with edit_precision high";
		if (model === "ideogram-v4.6-edit" && body.background !== undefined)
			return "refuses background with edit_precision high";
	}
	if (
		model === "ideogram-v4.6-edit" &&
		body.context_window === "auto" &&
		(body.mask_url === undefined || body.edit_precision !== "high")
	)
		return "needs mask_url and edit_precision high for context_window auto";
	return null;
}
function ideogramRules(model: IdeogramModel): ReviewedRule[] {
	const edit = model !== "ideogram-v4.6";
	const pattern = ideogramUrlPatterns[model];
	return (["catalog", "rest"] as const).flatMap((source): ReviewedRule[] => {
		const schemaSha256 = ideogram[model][source];
		// ideogram-v4.5-edit's REST input types size and its URLs without a pattern.
		const patterned = source === "catalog" || model !== "ideogram-v4.5-edit";
		return [
			sizeRule({
				id: `${model}-size-${source}`,
				model,
				source,
				schemaSha256,
				constructs: patterned ? [patternConstruct(ideogramPattern)] : [],
				quote: ideogramSizeQuote[model][source],
				values: ideogramSizes,
				range: model === "ideogram-v4.5-edit" ? ideogram45EditRange : ideogramRange,
				...(edit && {
					combinations: [
						{
							when: { edit_precision: "high" },
							refuses: {
								size: forcedAuto,
								...(model === "ideogram-v4.6-edit" && { background: [{ any: true }] }),
							} as Record<string, readonly ValueMatch[]>,
						},
					],
				}),
			}),
			...(model === "ideogram-v4.5-edit" ? [] : [qualityRule(model, source)]),
			...(model === "ideogram-v4.5-edit"
				? []
				: [
						checkRule({
							id: `${model}-background-${source}`,
							model,
							source,
							schemaSha256,
							field: "background",
							quote:
								model === "ideogram-v4.6"
									? "Omit for the model default."
									: "Optional, regular edits only",
							optional: [edit ? "reference-image-edit" : "text-to-image"],
							omitted: "the model chooses the background",
						}),
					]),
			...(edit
				? [
						{
							id: `${model}-allof-${source}`,
							model,
							source,
							schemaSha256,
							field: null,
							constructs: ["allOf"],
							quoteAt: "size",
							quote:
								model === "ideogram-v4.5-edit"
									? "Explicit sizes require an unmasked regular edit."
									: "are only allowed for regular edits without mask_url",
							check: (_value: unknown, body: Body) => ideogramAllOf(model, body),
						} satisfies ReviewedRule,
					]
				: []),
			...(edit && pattern && patterned
				? ["image_urls", "mask_url", "reference_image_urls"].map(
						(field): ReviewedRule => ({
							id: `${model}-${field.replaceAll("_", "-")}-${source}`,
							model,
							source,
							schemaSha256,
							field,
							constructs: [patternConstruct(pattern)],
							quote: ideogramUrlQuotes[model][field],
							check: (value) => urlError(value, model === "ideogram-v4.6-edit"),
						}),
					)
				: []),
		];
	});
}

// minimax-h3-image: one schema on both sources, whose size is prose. auto applies to editing.
const minimaxSchema = "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f";
const minimaxSizes = [
	"auto",
	"1:1",
	"5:4",
	"4:5",
	"4:3",
	"3:4",
	"3:2",
	"2:3",
	"16:9",
	"9:16",
	"21:9",
];
const minimaxRules = (["catalog", "rest"] as const).map((source) =>
	sizeRule({
		id: `minimax-h3-image-size-${source}`,
		model: "minimax-h3-image",
		source,
		schemaSha256: minimaxSchema,
		constructs: [],
		quote:
			"Custom WIDTHxHEIGHT uses integers with total pixels from 655360 to 20000000 and an aspect ratio between 1:3 and 3:1",
		values: minimaxSizes,
		range: { minPixels: 655_360, maxPixels: 20_000_000, maxAspect: 3 },
	}),
);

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

/** The G6 rules, in the order their rows sort. */
const closedAbsentRules: ReviewedRule[] = [
	...flareRules("2.5"),
	...flareRules("2.6"),
	compressionRule("catalog", "Requires output_format jpeg or webp."),
	compressionRule(
		"rest",
		"Only allowed when output_format is jpeg or webp; any other format returns 400.",
	),
	...flarePreselects,
	...ideogramRules("ideogram-v4.5-edit"),
	...ideogramRules("ideogram-v4.6"),
	...ideogramRules("ideogram-v4.6-edit"),
	...klingSequential,
	...klingIndependent,
	...maiRules("2.6"),
	...maiRules("2.7"),
	...minimaxRules,
];

/**
 * The models each image rule binds on its hash. A rule binds its own model alone unless it names
 * the sibling that shares the hash (G7).
 */
const hashSiblings: Readonly<Record<string, readonly string[]>> = {
	"seedream-4.5": ["seedream-4.5", "seedream-4.5-edit"],
	"seedream-5.0-lite": ["seedream-5.0-lite", "seedream-5.0-lite-edit"],
	// A seedream-4 text-to-image body sends no image_urls, so the check never fires there.
	"seedream-4-edit": ["seedream-4-edit", "seedream-4"],
	"gpt-image-2": ["gpt-image-2", "gpt-image-2-edit"],
	"gpt-image-2.5-flare": ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"],
	"gpt-image-2.6-flare": ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
	"mai-image-2.6": ["mai-image-2.6", "mai-image-2.6-flash"],
	"mai-image-2.7": ["mai-image-2.7", "mai-image-2.7-flash"],
};
const named = (rule: ReviewedRule): ReviewedRule =>
	!rule.models && Object.hasOwn(hashSiblings, rule.model)
		? { ...rule, models: hashSiblings[rule.model] }
		: rule;

const imageRules: readonly ReviewedRule[] = [
	fluxKlein(
		"flux-3-klein",
		"catalog",
		"6b2cc771fdd5b78bc6d461bf3fa7c33fd3414d3843046d43554b4aeb8224593e",
	),
	fluxKlein(
		"flux-3-klein",
		"rest",
		"d0a89b2f6d4267e2016874ea9216bd38a51603beef3eea29cb3bc297e4cfb0c5",
	),
	fluxKlein(
		"flux-3-klein-edit",
		"catalog",
		"d9cc07c5812aa2771d9804ef771e0608172db1a5acfcf77ca2883bfe5320ce57",
	),
	fluxKlein(
		"flux-3-klein-edit",
		"rest",
		"100d9e6596b34decbca5f04ef3481b341841fef3ca946b2aabbcd3b5a3f9c2c4",
	),
	// Each schema is shared with the model's edit ID, which the same rule covers.
	seedream(
		"seedream-4.5",
		"catalog",
		"a778b9f61f26a069c815332f5874503f0c8cfa6e4bbf1174bc2aa7cba78d6f7d",
		["2K", "4K"],
	),
	seedream(
		"seedream-4.5",
		"rest",
		"742546b92103ec7b6acbc08073ba674e3690cd9bd63138b911d5567e9029ad8a",
		["2K", "4K"],
	),
	seedream(
		"seedream-5.0-lite",
		"catalog",
		"31e20ce1083a35a8976ee32724c7c6347b3cc3c31ba284db218dd1342a9175b8",
		["2K", "3K"],
	),
	seedream(
		"seedream-5.0-lite",
		"rest",
		"e25a91ea03ff2feca87b6c7b1ff3922cdd11e5f2304ab1ba7a0e93791f5be06b",
		["2K", "3K"],
	),
	seedream4Edit("catalog"),
	seedream4Edit("rest"),
	gptImage2("catalog", "c4276e0f15562652e10d52e884b3747a6cbe2634ed013b8865e9d6aef1f9a330"),
	gptImage2("rest", "b3f7168cd33c4f140d158960d5b5c0f54623eb54621e39550b5a85e739064883"),
	...closedAbsentRules,
	// Nano Banana 3 offers png and jpeg; its schemas require png for a transparent background.
	...(
		[
			[
				"catalog",
				"7b9d2ad33342fb65a79d5c3f7ab7f8feb23a38dc5b5b26e61c3e8544ea771a04",
				"Use transparent at 1K, 2K, or 4K with output_format png",
			],
			[
				"rest",
				"6729a2757e61002e9cba612d3423c8fc495293f73b11ecfa41e17a8d11de8b7c",
				"Pair transparent with 1K, 2K, or 4K resolution and output_format png",
			],
		] as const
	).map(([source, schemaSha256, quote]) =>
		checkRule({
			id: `nano-banana-3-background-${source}`,
			model: "nano-banana-3",
			source,
			schemaSha256,
			field: "background",
			...transparentFormats(quote, "transparent requires png output"),
		}),
	),
];

export const reviewedRules: readonly ReviewedRule[] = [...imageRules.map(named), ...videoRules];

/**
 * Tiers offered on image rows although no source documents their output size: Review states
 * Gallery's limit (spec, "Gallery size limits"), and coverage keeps each offered one without a
 * covered path under question 11. A tier documented within the limit is listed in `documentedTiers` instead.
 */
export const undocumentedTiers = {
	fields: ["resolution", "size"],
	values: ["4K"],
	reason: "4K: output size not documented; Review states Gallery's limit",
	question: 11,
} as const;

/**
 * A listed tier no Gallery profile can save, whether its size is unstated or over the limit: held as
 * one envelope item and never offered (G13d), bound to the row's catalog schema.
 */
export type HeldTier = {
	readonly model: string;
	readonly field: string;
	readonly values: readonly string[];
	readonly schemaSha256: string;
	readonly reason: string;
};

/**
 * Nano Banana 3's 8K is JPEG only ("`8K` defaults to and uses `jpeg`", docs line 53), and its model
 * page publishes it "Up to 8192×8192 pixels at 1:1 and 10880×6120 at 16:9"
 * (https://poyo.ai/models/nano-banana-3, its quoted section `Four resolution tiers: › Up to `,
 * sha256 2ef8492a…, re-read 2026-12-10): 67,108,864 and 66,585,600 px, each over the 20,000,000 px
 * every profile saves as JPEG. So the tier is held.
 */
export const heldTiers: readonly HeldTier[] = [
	{
		model: "nano-banana-3",
		field: "resolution",
		values: ["8K"],
		schemaSha256: "7b9d2ad33342fb65a79d5c3f7ab7f8feb23a38dc5b5b26e61c3e8544ea771a04",
		reason:
			"G13d: 8K is 8192 × 8192 at 1:1 and 10880 × 6120 at 16:9, both over the 20 MP Gallery saves as JPEG",
	},
];

/**
 * A tier whose largest output the provider documents within its row's Gallery profile, on one
 * schema.
 */
export type DocumentedTier = {
	readonly model: string;
	readonly operation: string;
	readonly field: string;
	readonly value: string;
	/**
	 * The one value of the row's `size` option the quote documents the tier at. The tier is
	 * covered there; at every other size it is offered with Review's statement and stays unknown
	 * (question 11).
	 */
	readonly size?: string;
	readonly schemaSha256: string;
	/** The largest output the quote allows. */
	readonly pixels: number;
	readonly quote: string;
};

const kleinTier = (operation: string, schemaSha256: string): DocumentedTier => ({
	model: operation === "text-to-image" ? "flux-3-klein" : "flux-3-klein-edit",
	operation,
	field: "resolution",
	value: "4K",
	schemaSha256,
	// 4096×4096 at 1:1; every other ratio is smaller.
	pixels: 4096 * 4096,
	quote: "For an aspect ratio, the long edge is 1024, 2048, or 4096 pixels",
});

/**
 * flux-3-klein's text-to-image and edit schemas each carry the same 4K quote. kling-4.0-image's
 * resolution reads "8K is 8192x8192 at 1:1", 67,108,864 px, which only its 8K Gallery profile
 * saves (G13b); Poyo.ai documents no 8K size at another ratio or at `auto`.
 */
export const documentedTiers: readonly DocumentedTier[] = [
	// minimax-h3-image's resolution lists every 4K size; 3:2's 5024x3360 is the largest.
	...(["text-to-image", "reference-image-edit"] as const).map(
		(operation): DocumentedTier => ({
			model: "minimax-h3-image",
			operation,
			field: "resolution",
			value: "4K",
			schemaSha256: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
			pixels: 5024 * 3360,
			quote: "3:2 5024x3360",
		}),
	),
	kleinTier("text-to-image", "6b2cc771fdd5b78bc6d461bf3fa7c33fd3414d3843046d43554b4aeb8224593e"),
	kleinTier(
		"reference-image-edit",
		"d9cc07c5812aa2771d9804ef771e0608172db1a5acfcf77ca2883bfe5320ce57",
	),
	// The series takes the same resolution field and 8K statement (multi-output image sets S9).
	...(["text-to-image", "reference-image-edit", "sequential-image-set"] as const).map(
		(operation): DocumentedTier => ({
			model: "kling-4.0-image",
			operation,
			field: "resolution",
			value: "8K",
			size: "1:1",
			schemaSha256: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
			pixels: 8192 * 8192,
			quote: "8K is 8192x8192 at 1:1",
		}),
	),
];

/** A reviewed narrowing of one option's documented domain on one operation. */
export type ReviewedOverride = {
	readonly model: string;
	readonly operation: string;
	readonly field: string;
	readonly schemaSha256: string;
	/** Values removed from the documented domain, because the provider says they do not apply. */
	readonly excludes: readonly unknown[];
	readonly quote: string;
	/**
	 * A docs page whose review records the quote under `overrides`, at the SHA-256 it was read at;
	 * without it, the quote stands in the field's catalog description.
	 */
	readonly page?: { readonly url: string; readonly sha256: string };
};

const nanoBanana2 = "08d834071d42fee8adfe8b1e46f4b35b5ba499025ddb2f59dc3e8d6bff6800b4";
const nanoBanana2New = "5d0437e8c9ea8b71bff776cbec0f3ff9dd062c622e34614d5d972abc32f4a663";
const proAuto = "Nano Banana Pro also supports `auto`";
const proFourteen = "Nano Banana Pro edit supports up to 14 images";
const newFourteen = "supports up to 14 images";
const officialSizes =
	"`nano-banana-2-official` also supports `auto`, `4:1`, `1:4`, `8:1`, and `1:8`";
const officialResolution = "`nano-banana-2-official` also supports `0.5K`";
// A model-scoped qualifier in a shared schema applies to every model on that hash, edits included.
const sharedOverrides = (
	model: string,
	operation: string,
	schemaSha256: string,
	narrowings: [field: string, excludes: unknown[], quote: string][],
): ReviewedOverride[] =>
	narrowings.map(([field, excludes, quote]) => ({
		model,
		operation,
		field,
		schemaSha256,
		excludes,
		quote,
	}));
const flux2 = "939f96ce680b4be57af2f2e1593d90db12753ca2836bbbf297ae94e8dba6fccc";
const firstInputImage = "Use 'auto' to automatically detect based on first input image";

export const reviewedOverrides: readonly ReviewedOverride[] = [
	...sharedOverrides("nano-banana-2", "text-to-image", nanoBanana2, [["size", ["auto"], proAuto]]),
	...sharedOverrides("nano-banana-2-edit", "reference-image-edit", nanoBanana2, [
		["size", ["auto"], proAuto],
	]),
	...(["nano-banana-2-new", "nano-banana-2-new-edit"] as const).flatMap((model) =>
		sharedOverrides(
			model,
			model === "nano-banana-2-new" ? "text-to-image" : "reference-image-edit",
			nanoBanana2New,
			[
				["resolution", ["0.5K"], officialResolution],
				["size", ["auto", "4:1", "1:4", "8:1", "1:8"], officialSizes],
			],
		),
	),
	{
		model: "kling-o3-image",
		operation: "text-to-image",
		field: "size",
		schemaSha256: "26cc8c186945c63718b5f9920dcb66caf693027fcb69d45c317d0bba5a5ce8b4",
		excludes: ["auto"],
		quote: "`auto` is only supported when `model` is `kling-o3-image-edit`",
	},
	// Text-to-image sends no input image for `auto` to follow.
	...["flux-2-flex", "flux-2-pro"].map((model) => ({
		model,
		operation: "text-to-image",
		field: "size",
		schemaSha256: flux2,
		excludes: ["auto"],
		quote: firstInputImage,
	})),
	{
		model: "qwen-image-2.1",
		operation: "text-to-image",
		field: "size",
		schemaSha256: "68295d1b10b36dafd8fd5a1790d4fa76c8e79aa4fc94637686541a60501e02c1",
		excludes: ["auto"],
		quote: "auto requires at least one reference image",
	},
	{
		model: "seedream-5.5",
		operation: "text-to-image",
		field: "size",
		schemaSha256: "5aed72c999e5a0e16e6755d6c0e1df2660c2ef363cd3fdd10913c96741edda44",
		excludes: ["auto"],
		quote: "auto applies to image editing and follows the reference images",
	},
	// G6: auto follows reference images, so text-to-image drops it.
	{
		model: "minimax-h3-image",
		operation: "text-to-image",
		field: "size",
		schemaSha256: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
		excludes: ["auto"],
		quote: "auto applies to image editing",
	},
	{
		model: "nano-banana-2.1",
		operation: "text-to-image",
		field: "size",
		schemaSha256: "1af616dcccc9daec77cd1818a5f28afdc980bb5975a4cae4fa5f64469c5db009",
		excludes: ["auto"],
		quote: "auto is only supported for image editing.",
	},
	// context_window auto needs a mask and edit_precision high: a mask edit (Phase 3).
	{
		model: "ideogram-v4.6-edit",
		operation: "reference-image-edit",
		field: "context_window",
		schemaSha256: "6d63d0daaccb6b15f7cd61d9fc5d89f972ebc5a27afe21d3ff86c236a2c898bf",
		excludes: ["auto"],
		quote: "auto requires mask_url and edit_precision high",
	},
	// "When true, generate a coherent image series": that is sequential-image-set (Phase 3).
	...(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
		model: "kling-4.0-image",
		operation,
		field: "enable_sequential",
		schemaSha256: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
		excludes: [true],
		quote: "When true, generate a coherent image series",
	})),
	// The series itself always sends true: false generates independent images, which text and
	// edit cover.
	{
		model: "kling-4.0-image",
		operation: "sequential-image-set",
		field: "enable_sequential",
		schemaSha256: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
		excludes: [false],
		quote: "When false, generate n independent images.",
	},
	{
		model: "h3-max",
		operation: "text-to-video",
		field: "aspect_ratio",
		schemaSha256: "a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
		excludes: ["adaptive"],
		quote: "Text mode defaults to 16:9 and does not accept adaptive.",
	},
	...videoOverrides,
];

/**
 * A reviewed removal of one whole option from one operation, because a shared schema says the
 * field belongs to another model on the same hash. Like a value override, it only narrows.
 */
export type ReviewedFieldExclusion = {
	readonly model: string;
	readonly operation: string;
	readonly field: string;
	readonly schemaSha256: string;
	readonly quote: string;
	/** Where the quote stands: a top-level property, or null for the schema's own description. */
	readonly quoteAt?: string | null;
};

const proOnly = "Nano Banana Pro only.";
const officialOnly = "Nano Banana 2 Official only.";
export const reviewedFieldExclusions: readonly ReviewedFieldExclusion[] = [
	...(["nano-banana-2", "nano-banana-2-edit"] as const).flatMap((model) =>
		["enable_web_search", "output_format"].map((field) => ({
			model,
			operation: model === "nano-banana-2" ? "text-to-image" : "reference-image-edit",
			field,
			schemaSha256: nanoBanana2,
			quote: proOnly,
		})),
	),
	...(["nano-banana-2-new", "nano-banana-2-new-edit"] as const).flatMap((model) =>
		["seed", "output_format"].map((field) => ({
			model,
			operation: model === "nano-banana-2-new" ? "text-to-image" : "reference-image-edit",
			field,
			schemaSha256: nanoBanana2New,
			quote: officialOnly,
		})),
	),
	// G6, per operation: these fields do not apply to the edits.
	{
		model: "minimax-h3-image",
		operation: "reference-image-edit",
		field: "enable_prompt_expansion",
		schemaSha256: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
		quote: "Image editing requests always expand the prompt.",
	},
	...["mai-image-2.6", "mai-image-2.6-flash"].flatMap((model) => [
		{
			model,
			operation: "reference-image-edit",
			field: "size",
			schemaSha256: "2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8",
			quote: "Ignored when image_urls is provided.",
		},
		{
			model,
			operation: "reference-image-edit",
			field: "resolution",
			schemaSha256: "2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8",
			quote: "Ignored for custom WIDTHxHEIGHT sizes and when image_urls is provided",
			quoteAt: "resolution",
		},
	]),
	...videoExclusions,
];

/**
 * How a model-scoped qualifier ("only", "also supports") in a schema several models share is
 * resolved: by exclusions on the named models, as true of every model on the hash, or by the
 * later slice that owns the operation it qualifies, which resolves it there.
 */
export type QualifierDisposition = {
	readonly schemaSha256: string;
	/** The description's path in the schema, such as `properties/size`. */
	readonly path: string;
	/** The qualifier's words, a substring of the description. */
	readonly quote: string;
	readonly applies:
		| { readonly to: "narrowed"; readonly models: readonly string[] }
		/** A reference maximum that applies only to the named models, each with its bound note. */
		| { readonly to: "documented-max"; readonly models: readonly string[] }
		| { readonly to: "every-model"; readonly reason: string }
		| { readonly to: "slice"; readonly slice: string; readonly reason: string }
		/**
		 * A cross-field rule states the clause: one rule per source on the same hash, binding every
		 * operation this disposition scopes and exactly these models. The reason says why the clause
		 * does not apply to the other models on the hash.
		 */
		| {
				readonly to: "ruled";
				readonly rules: { readonly catalog?: string; readonly rest?: string };
				readonly models: readonly string[];
				readonly reason: string;
		  };
	/** The operations the disposition covers; without it, every operation of each sharing model. */
	readonly operations?: readonly string[];
};

const scoped = (
	operations: readonly string[],
	disposition: QualifierDisposition,
): QualifierDisposition => ({ ...disposition, operations });
const frameModes = ["first-frame-to-video", "first-and-last-frame-to-video"];

const narrowed = (
	schemaSha256: string,
	path: string,
	quote: string,
	models: readonly string[],
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "narrowed", models } });
const every = (
	schemaSha256: string,
	path: string,
	quote: string,
	reason: string,
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "every-model", reason } });
const documentedMax = (
	schemaSha256: string,
	quote: string,
	models: readonly string[],
): QualifierDisposition => ({
	schemaSha256,
	path: "properties/image_urls",
	quote,
	applies: { to: "documented-max", models },
});
const later = (
	schemaSha256: string,
	path: string,
	quote: string,
	slice: string,
	reason: string,
): QualifierDisposition => ({ schemaSha256, path, quote, applies: { to: "slice", slice, reason } });

const klingO3Auto = "`auto` is only supported when `model` is `kling-o3-image-edit`";
const flux3 = "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c";
const veoOfficial = "0637c6a9e37f88c8f3c50c25b19bf27799c4e82942861b5fe3086d6442f7b841";
const hailuo02 = "fdc2e5aebec6f3cfc3b7ea0ca3719c9281a422def88ba4699cb0250f139e6fc1";
const wan26 = "41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8";
const kling16 = "6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804";
const kling30 = "f852ca467199b1b66f484e41a65210bbddae2722ccbe1db856fae81557652a0f";
const happyWanCatalog = "e64abb04c3ea5ba6e706d582e430cd71da8c061d09f3dbd4c4bdf1ca7534e326";
const happyWanRest = "d75122ba159732eb8f5a10da427106f996ae5c801d1b513697eb427d70cbb958";
const ltxRest = "449bdbec5f6264e5085737562ad521e53d04a1f78d8304e532aff1a61aa91150";

export const qualifierDispositions: readonly QualifierDisposition[] = [
	// Images (G4 and G5 narrow their own rows; closed-schema rows wait for G6).
	...["enable_web_search", "output_format"].map((field) =>
		narrowed(nanoBanana2, `properties/${field}`, proOnly, ["nano-banana-2", "nano-banana-2-edit"]),
	),
	narrowed(nanoBanana2, "properties/size", proAuto, ["nano-banana-2", "nano-banana-2-edit"]),
	// 14 references apply to nano-banana-pro-edit only; nano-banana-2-edit stays undocumented.
	documentedMax(nanoBanana2, proFourteen, ["nano-banana-pro-edit"]),
	// Both edit IDs on the hash take up to 14; text-to-image sends none.
	documentedMax(nanoBanana2New, newFourteen, [
		"nano-banana-2-new-edit",
		"nano-banana-2-official-edit",
	]),
	...["seed", "output_format"].map((field) =>
		narrowed(nanoBanana2New, `properties/${field}`, officialOnly, [
			"nano-banana-2-new",
			"nano-banana-2-new-edit",
		]),
	),
	narrowed(nanoBanana2New, "properties/resolution", officialResolution, [
		"nano-banana-2-new",
		"nano-banana-2-new-edit",
	]),
	narrowed(nanoBanana2New, "properties/size", officialSizes, [
		"nano-banana-2-new",
		"nano-banana-2-new-edit",
	]),
	narrowed(
		"26cc8c186945c63718b5f9920dcb66caf693027fcb69d45c317d0bba5a5ce8b4",
		"properties/size",
		klingO3Auto,
		["kling-o3-image"],
	),
	narrowed(
		"09be1f794c0bc319d6cb20d10c4efeef1a647763989729f138e898819b946343",
		"properties/size",
		klingO3Auto,
		["kling-o3-image"],
	),
	every(
		"c4276e0f15562652e10d52e884b3747a6cbe2634ed013b8865e9d6aef1f9a330",
		"properties/resolution",
		"applies only to",
		"a billing note on the 4K tier, the same for generation and edit",
	),
	every(
		"137c5f6682d15a8181f2f287740779b4ee0017e0edf987efef40fbe9b25f2d6e",
		"properties/output_format",
		"gif is text-to-image only",
		"Flare and Sunburst share it; gif is never offered",
	),
	every(
		"722e20de1fe41ebdd636a8eef58925556a5fb78438388668bf81efca5230e2b7",
		"properties/output_compression",
		"Only allowed when output_format is jpeg or webp",
		"a cross-field rule on Flare and Sunburst alike (G6)",
	),
	every(
		"cd875db0230a102f2a6c5409dc30165973e7225fc4aac8953858113aa3b859c7",
		"properties/image_urls",
		"Only the first image is used",
		"both Kontext edit IDs take exactly one reference, and text-to-image sends none",
	),
	every(
		"43b01090d5928aa2cad963a49e9a17cd4d4f8f9dccce4ceb1caefb1fbb671813",
		"properties/image_urls",
		"Required for seedream-5.0-flash-edit only",
		"the edit ID requires 1–10 references, and text-to-image sends none",
	),
	later(
		"e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778",
		"properties/mode",
		"Image to vector only",
		"P3 · GIF and SVG output",
		"applies to image-to-vector",
	),
	// Video (G7 and later own these operations).
	// Text-to-video: the 1080p clause names only veo3.1-lite-official, and the image_urls clauses
	// are the frame and reference modes'.
	scoped(["text-to-video"], {
		schemaSha256: veoOfficial,
		path: "properties/duration",
		quote: "supports 8 seconds only",
		applies: {
			to: "ruled",
			rules: {
				catalog: "veo3.1-lite-official-1080p-duration-catalog",
				rest: "veo3.1-lite-official-1080p-duration-rest",
			},
			models: ["veo3.1-lite-official"],
			reason:
				"The 1080p clause names only veo3.1-lite-official, so in text mode it does not apply to veo3.1-fast-official or veo3.1-quality-official, and neither do the two image_urls clauses.",
		},
	}),
	scoped(
		frameModes,
		later(
			veoOfficial,
			"properties/duration",
			"supports 8 seconds only",
			"question 11",
			"the six Veo 3.1 Official frame keys are held: their example output is WebM and no frame size is documented",
		),
	),
	// G8b: reference mode's three-image clause names `generation_type: "reference"`, which only
	// veo3.1-fast-official and -quality-official take.
	scoped(["reference-to-video"], {
		schemaSha256: veoOfficial,
		path: "properties/duration",
		quote: "supports 8 seconds only",
		applies: {
			to: "ruled",
			rules: {
				catalog: "veo3.1-official-reference-duration-catalog",
				rest: "veo3.1-official-reference-duration-rest",
			},
			models: ["veo3.1-fast-official", "veo3.1-quality-official"],
			reason:
				"The three-image clause names generation_type reference, which veo3.1-lite-official does not support; it has no reference mode.",
		},
	}),
	scoped(
		["text-to-video"],
		every(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"text mode sends no image_urls, so neither count clause applies to it",
		),
	),
	scoped(
		frameModes,
		later(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"question 11",
			"the two-image clause qualifies first-and-last frames, whose keys are held: WebM example output and no documented frame size",
		),
	),
	scoped(
		referenceOperations,
		later(
			veoOfficial,
			"properties/image_urls",
			"supports duration 8 only",
			"question 11",
			"the three-image clause qualifies reference-to-video, whose two Official keys are held: their example output is WebM, and no note quotes the role of their image_urls references",
		),
	),
	scoped(
		["first-frame-to-video"],
		later(
			wan26,
			"properties/image_urls",
			"wan2.6-image-to-video only",
			"question 11",
			"its first-frame key is held with no documented frame size, and its image_urls reads as a reference, not a start frame",
		),
	),
	scoped(
		["text-to-video", "video-edit"],
		every(
			wan26,
			"properties/image_urls",
			"wan2.6-image-to-video only",
			"text and video-edit modes send no image_urls",
		),
	),
	later(
		wan26,
		"properties/video_urls",
		"wan2.6-video-to-video only",
		"P3 · source-video operations on Poyo.ai",
		"applies to video-to-video",
	),
	scoped(
		frameModes,
		later(
			kling16,
			"properties/end_image_url",
			"only supported by kling-1.6/pro",
			"question 3",
			"Kling 1.6's frame keys send cfg_scale, a number, whose class has no representative until a frame size is documented",
		),
	),
	scoped(
		["text-to-video"],
		every(
			kling16,
			"properties/end_image_url",
			"only supported by kling-1.6/pro",
			"text mode sends no end_image_url",
		),
	),
	later(
		"82119d2525581cc169f1f42706c599bd265cd40d8db492f5fcd3315b107473c3",
		"properties/end_image_url",
		"Only supported by kling-2.1/pro",
		"question 11",
		"Kling 2.1's frame keys are held with no documented frame size",
	),
	...(
		[
			[["text-to-video", ...frameModes], null],
			[referenceOperations, "P3 · character and object elements"],
			[["multi-shot-video-generation"], "P3 · multi-shot"],
		] as const
	).map(([operations, slice]) =>
		scoped(
			operations,
			slice
				? later(
						"9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
						"properties/kling_elements",
						"Only allowed in `reference-to-video`",
						slice,
						"applies to reference-to-video",
					)
				: narrowed(
						"9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
						"properties/kling_elements",
						"Only allowed in `reference-to-video`",
						["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"],
					),
		),
	),
	every(
		"9c7e19355c63b53b8ea70530cca46d6069ae7787a2d3b0a832ee1ac345b307a3",
		"properties/image_urls",
		"only 1 image allowed",
		"both Wan Animate models take one image",
	),
	// Each frame ID's count is a rule tied to its role note; the other IDs send no image_urls.
	...(
		[
			["flux-3/image-to-video", "first-frame-to-video"],
			["flux-3/first-last-frame-to-video", "first-and-last-frame-to-video"],
		] as const
	).map(([model, operation]) =>
		scoped([operation], {
			schemaSha256: flux3,
			path: "properties/image_urls",
			quote: "image-to-video and first-last-frame-to-video only",
			applies: {
				to: "ruled",
				rules: { catalog: `${model}-image-urls-catalog`, rest: `${model}-image-urls-rest` },
				models: [model],
				reason:
					"Each Flux 3 frame ID has its own operation, and its count rule binds that ID alone.",
			},
		}),
	),
	scoped(
		["text-to-video", "positioned-keyframes-to-video", "video-extension"],
		every(
			flux3,
			"properties/image_urls",
			"image-to-video and first-last-frame-to-video only",
			"the text, keyframes and extend IDs send no image_urls",
		),
	),
	later(
		flux3,
		"properties/keyframes",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/keyframes/items/properties/frame_index",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/keyframes/items/properties/image_url",
		"flux-3/keyframes-to-video only",
		"P3 · positioned, last-frame and multi keyframes",
		"applies to positioned keyframes",
	),
	later(
		flux3,
		"properties/video_url",
		"flux-3/extend-video only",
		"P3 · video extension",
		"applies to video extension",
	),
	every(
		"c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979",
		"properties/image_urls",
		"Only one image is supported",
		"both Kling 3.0 Turbo tiers take one first frame",
	),
	scoped(
		["multi-shot-video-generation"],
		later(
			kling30,
			"properties/image_urls",
			"provide only the start frame URL",
			"P3 · multi-shot",
			"the clause qualifies multi-shot mode",
		),
	),
	scoped(
		["text-to-video", ...frameModes],
		every(
			kling30,
			"properties/image_urls",
			"provide only the start frame URL",
			"text mode sends no image_urls, and the frame modes are single-shot, whose frames the role notes quote",
		),
	),
	...["reference_audio_urls", "reference_image_urls", "reference_video_urls"].map((field) =>
		every(
			"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
			`properties/${field}`,
			"Supports up to",
			"a reference limit both Seedance 2 IDs share",
		),
	),
	narrowed(
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
		"properties/resolution",
		"`seedance-2-fast` supports `480p` and `720p` only",
		["seedance-2-fast"],
	),
	narrowed(hailuo02, "properties/duration", "(hailuo-02 only)", ["hailuo-02-pro"]),
	scoped(
		frameModes,
		later(
			hailuo02,
			"properties/end_image_url",
			"(image-to-video only)",
			"question 11",
			"Hailuo 02's frame keys are held with no documented frame size",
		),
	),
	scoped(
		["text-to-video"],
		every(
			hailuo02,
			"properties/end_image_url",
			"(image-to-video only)",
			"text mode sends no end_image_url",
		),
	),
	scoped(
		["text-to-video"],
		narrowed(hailuo02, "properties/resolution", "(hailuo-02 image-to-video only)", [
			"hailuo-02",
			"hailuo-02-pro",
		]),
	),
	scoped(
		["first-frame-to-video"],
		narrowed(hailuo02, "properties/resolution", "(hailuo-02 image-to-video only)", [
			"hailuo-02-pro",
		]),
	),
	// First and last frames send end_image_url, which the 512P clause excludes; Hailuo 02 Pro's
	// resolution exclusion still stands there.
	scoped(
		["first-and-last-frame-to-video"],
		later(
			hailuo02,
			"properties/resolution",
			"512P is only available without end_image_url",
			"question 11",
			"Hailuo 02's frame keys are held with no documented frame size",
		),
	),
	// HappyWan and HappyWan Prime share both schemas (31c3c39, OpenAPI 2026-12-09). Each "only"
	// names a mode's media or a video-only file, never one of the two IDs.
	...[happyWanCatalog, happyWanRest].flatMap((digest) => [
		every(
			digest,
			"properties/generate_audio",
			"video-only",
			"a video-only file is what `false` returns, the same for both IDs",
		),
		every(
			digest,
			"properties/reference_task_type",
			"`reference_video_urls` only",
			"extension takes source clips as its only media, the same for both IDs",
		),
	]),
	// LTX 2.5 Fast and Pro share the OpenAPI input added on 2026-12-09. Both clauses scope the
	// audio-to-video mode, the same for both IDs.
	every(
		ltxRest,
		"properties/audio_url",
		"Only `prompt`, `image_urls`, and `aspect_ratio` can be sent with it",
		"the fields audio-to-video accepts, the same for both IDs",
	),
	every(
		ltxRest,
		"properties/prompt",
		"required only when `image_urls` is not provided",
		"when audio-to-video needs a prompt, the same for both IDs",
	),
];

/**
 * A reviewed reading of one row's references: on an edit, its `image_urls` description's documented
 * maximum where no `maxItems` states it, or a promise that the references are used in order; on a
 * video reference mode (G8b), that `reference_image_urls` are its ordered image references, with
 * the documented maximum, the order promise and the prompt's naming hint where its sources give
 * them. It binds its source, that source's schema digest, the model and the operation; the quote
 * must stand in that source's description of the wire, or of the field `quoteAt` names. A video
 * note may also bind a page's words at the page's reviewed SHA-256, as page-reviews.json records
 * them under `references`; where the schema describes the wire not at all, the page alone carries
 * the note. A promised order is the page's quote where the note binds a page, else its own, and a
 * hint's first token must stand in one of them. Any other note is stale and derivation fails.
 */
export type ReferenceNote = {
	readonly source: "catalog" | "rest";
	readonly schemaSha256: string;
	readonly model: string;
	readonly operation: string;
	/** The wire the note reads; an edit's `image_urls` when absent. */
	readonly wire?: "image_urls" | "reference_image_urls";
	/** The top-level field whose description holds the quote, where it is not the wire's own. */
	readonly quoteAt?: string;
	readonly quote: string;
	readonly documentedMax?: number;
	readonly order?: true;
	readonly hint?: ReferenceHint;
	readonly page?: { readonly url: string; readonly sha256: string; readonly quote: string };
};

const kleinOrder = "Reference images in prompt order";
const wan27 = "1a659ddcd1a18ba409b9b4d5facc9ca53d5eecbbb0795099986f14c8afb37727";
const wan27Pro = "b425a74d40ae800550a2f901c4651f97e6a086db8f0ab7791db64eeab7fd3d6a";
const ordered = (
	model: string,
	quote: string,
	digests: Readonly<Record<"catalog" | "rest", string>>,
): ReferenceNote[] =>
	(["catalog", "rest"] as const).map((source) => ({
		source,
		schemaSha256: digests[source],
		model,
		operation: "reference-image-edit",
		quote,
		order: true,
	}));

export const reviewedReferenceNotes: readonly ReferenceNote[] = [
	...ordered("flux-3-klein-edit", kleinOrder, {
		catalog: "d9cc07c5812aa2771d9804ef771e0608172db1a5acfcf77ca2883bfe5320ce57",
		rest: "100d9e6596b34decbca5f04ef3481b341841fef3ca946b2aabbcd3b5a3f9c2c4",
	}),
	// Each Wan 2.7 schema is the same in both sources.
	...ordered("wan-2.7-image", "Order matters", {
		catalog: wan27,
		rest: wan27,
	}),
	...ordered("wan-2.7-image-pro", "Order matters", {
		catalog: wan27Pro,
		rest: wan27Pro,
	}),
	// G6: each schema is the same in both sources.
	...ordered("kling-4.0-image", "Images are numbered by their order in the array", {
		catalog: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
		rest: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
	}),
	...ordered("minimax-h3-image", "Images are numbered by their order in the array", {
		catalog: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
		rest: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
	}),
	{
		source: "catalog",
		schemaSha256: nanoBanana2,
		model: "nano-banana-pro-edit",
		operation: "reference-image-edit",
		quote: proFourteen,
		documentedMax: 14,
	},
	...["nano-banana-2-new-edit", "nano-banana-2-official-edit"].map(
		(model): ReferenceNote => ({
			source: "catalog",
			schemaSha256: nanoBanana2New,
			model,
			operation: "reference-image-edit",
			quote: newFourteen,
			documentedMax: 14,
		}),
	),
	...videoReferenceNotes,
];

/**
 * A reviewed reading of one edit row's second-role input as reference images that guide the edit
 * (G6b; spec, "Families and admission"): the engine reads no wire name as a role. It binds its
 * source, that source's schema digest, the model, the operation and the wire, and its quote must
 * stand in that source's description of the wire. A note may also bind a model page's role sentence
 * at the page's reviewed SHA-256, as page-reviews.json records it under `roles`. Derive emits the
 * input only when a note binds each pinned source; any other note is stale and derivation fails.
 */
export type RoleNote = {
	readonly source: "catalog" | "rest";
	readonly schemaSha256: string;
	readonly model: string;
	readonly operation: "reference-image-edit";
	readonly wire: "reference_image_urls";
	readonly quote: string;
	readonly page?: { readonly url: string; readonly sha256: string; readonly quote: string };
};

// ideogram-v4.6-edit's page, read anonymously on 2026-11-29 and re-read on 2026-12-11 at this digest.
const ideogram46EditPage = {
	url: "https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6-edit.md",
	sha256: "486e5ffadcdac0b4340ceb57df23499519a653d64fbd06da8a2ede72fddbcd55",
	quote: "Reference images guide the style or content",
} as const;

/**
 * Ideogram's `reference_image_urls` on its two edit IDs. v4.6-edit's page states the role; v4.5's
 * page says only "edit one primary image with references", so its note quotes the schema alone.
 * No source states an order, so Review states the caveat.
 */
export const reviewedRoleNotes: readonly RoleNote[] = (
	[
		["ideogram-v4.5-edit", "Up to four reference images", undefined],
		["ideogram-v4.6-edit", "Optional reference images", ideogram46EditPage],
	] as const
).flatMap(([model, quote, page]) =>
	(["catalog", "rest"] as const).map(
		(source): RoleNote => ({
			source,
			schemaSha256: ideogram[model][source],
			model,
			operation: "reference-image-edit",
			wire: "reference_image_urls",
			quote,
			...(page && { page }),
		}),
	),
);

/** Where a one-output quote stands, bound to the digest of the source it was read from. */
export type OutputSource =
	/** The model's OpenAPI spec's `info.description`, at the spec's manifest SHA-256. */
	| { readonly kind: "openapi-info"; readonly spec: string; readonly sha256: string }
	/** A model page recorded in page-reviews.json, at its Markdown SHA-256. */
	| { readonly kind: "page"; readonly url: string; readonly sha256: string }
	/** The input schema's own top-level description, at that source's schema digest. */
	| {
			readonly kind: "schema";
			readonly source: "catalog" | "rest";
			readonly sha256: string;
	  }
	/** The catalog entry's billing statement, at the row's price basis (`row.basis`). */
	| { readonly kind: "billing"; readonly sha256: string };

/**
 * Evidence that one mode of a row without a count field returns one output (spec, "One output
 * per request"). The quote must stand in its bound source; a changed digest makes the note stale.
 */
export type OutputNote = {
	readonly model: string;
	readonly operation: string;
	readonly quote: string;
	readonly source: OutputSource;
	/**
	 * The output type the quote, or the spec at the source's digest, states for a mode with no
	 * `output_format` option.
	 */
	readonly expected?: StatedType;
	/**
	 * The sentence that states the page's one response shape, from the same Output Schema section
	 * as `quote`. A note bound to a Poyo.ai model page (`poyo.ai/models/<slug>/llms.txt`) needs it.
	 */
	readonly shape?: string;
};

const openapiInfo = (path: string, sha256: string) =>
	({ kind: "openapi-info", spec: `/api-manual/image-series/${path}.json`, sha256 }) as const;

// The conditional rows' pages are pinned in page-reviews.json, per operation. Each is silent on
// the output count but gpt-image-2's: "Each request returns a single image", for both modes.
const gptImage2Page = {
	kind: "page",
	url: "https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md",
	sha256: "991a81b61c8f85cfd76ae64ec31d3110f0c879ca5c9e8dd3ed9c95f28ffa0c45",
} as const;
// Closed-absent image rows (G6). The gpt Flare and Sunburst specs each say "generates one image
// from a prompt"; their edits are question 9.
const flareSunburst = [
	[
		"gpt-image-2.5-flare",
		"The GPT Image 2.5 Flare API generates one image from a prompt",
		"gpt-image-2-5-flare",
		"eb55eb22e9175c7c83bb34a0aae4164e83c89d8e80a98b0c6661618a63666e33",
	],
	[
		"gpt-image-2.5-sunburst",
		"The GPT Image 2.5 Sunburst API generates one image from a prompt",
		"gpt-image-2-5-sunburst",
		"aee9105956050aa42167321fb9b2a2b933d73995bf4d004158d82f54c23619d6",
	],
	[
		"gpt-image-2.6-flare",
		"The GPT Image 2.6 Flare API generates one image from a prompt",
		"gpt-image-2-6-flare",
		"baf0974a796185a51a38f38092ac8f3808debd2a35e0ce6b1f41a3dab1ba06b1",
	],
	[
		"gpt-image-2.6-sunburst",
		"The GPT Image 2.6 Sunburst API generates one image from a prompt",
		"gpt-image-2-6-sunburst",
		"fd68e3a9d3dd942a3aa7ca786937c91c3bc0890d12312166f8ecbb376f4cba8d",
	],
] as const;
/** A top-level input description: "Generate one image" belongs to generation (spec, S:57). */
const inputSchema = (source: "catalog" | "rest", sha256: string) =>
	({ kind: "schema", source, sha256 }) as const;
const generateOne = "Generate one image";
// "Generate one [PNG] image. With image_urls, edit or combine the reference images." covers both
// modes, as the spec reads minimax-h3-image's. Each pair of IDs shares its REST schema.
const bothModes = [
	[
		"mai-image-2.6",
		"Generate one PNG image. With image_urls, edit or combine the reference images.",
		"b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b",
	],
	[
		"mai-image-2.6-flash",
		"Generate one PNG image. With image_urls, edit or combine the reference images.",
		"b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b",
	],
	[
		"mai-image-2.7",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf",
	],
	[
		"mai-image-2.7-flash",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf",
	],
	[
		"minimax-h3-image",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
	],
] as const;
// Recraft V4.1's spec states one raster image. At this digest its `model` description also says
// "recraft-v4.1-flash, recraft-v4.1, and recraft-v4.1-pro return a WebP raster image", so a
// changed spec drops both the count and the type.
const recraftOne = "generates one raster image";
const recraftSpec = openapiInfo(
	"recraft-v4-1",
	"3ded48d0820e5b0df4ef3bbd8b9bb9191de72fa30adcc548ca9e6168a3db5912",
);
const recraft = ["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"] as const;

/**
 * G7: each derived text-to-video row's own model page shows one `files` item and states the one
 * response shape (spec, "A model page's result example"). `bind-pages.ts` writes them.
 */
const videoOutputNotes = videoNotes as readonly OutputNote[];
/**
 * Image rows whose own model page shows one `files` image and states the one response shape, under
 * the image modes' prose. `bind-pages.ts` writes them too.
 */
const imageOutputNotes = imageNotes as readonly OutputNote[];

export const outputNotes: readonly OutputNote[] = [
	...videoOutputNotes,
	...imageOutputNotes,
	...flareSunburst.map(([model, quote, path, sha256]) => ({
		model,
		operation: "text-to-image",
		quote,
		source: openapiInfo(path, sha256),
	})),
	// The -fixed REST inputs carry no description; the catalog input's "one image" is generation's.
	...(
		[
			["gpt-image-2.5-fixed", "21e7b1d47bd9af442b1f24b651713bc9768578f81a6bb610d36c64da205e4e28"],
			["gpt-image-2.6-fixed", "a9e3e1e3ff46312f5d4e6e6e39ae730bc9bce9ac1c5d1824b96df8421e1c4d8b"],
		] as const
	).map(([model, sha256]) => ({
		model,
		operation: "text-to-image",
		quote: generateOne,
		source: inputSchema("catalog", sha256),
	})),
	...bothModes.flatMap(([model, quote, sha256]) =>
		(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
			model,
			operation,
			quote,
			source: inputSchema("rest", sha256),
			// "Generate one PNG image": MAI Image 2.6 has no output_format option.
			...(quote.includes("PNG") && { expected: "png" as const }),
		})),
	),
	...recraft.map((model) => ({
		model,
		operation: "text-to-image",
		quote: recraftOne,
		expected: "webp" as const,
		source: recraftSpec,
	})),
	...(
		[
			["gpt-image-2", "text-to-image"],
			["gpt-image-2-edit", "reference-image-edit"],
		] as const
	).map(([model, operation]) => ({
		model,
		operation,
		quote: "Each request returns a single image.",
		source: gptImage2Page,
	})),
	// Nano Banana 3, closed-absent and added at 31c3c39: its docs page's Output section (line 66)
	// states one image per request, and its Notes repeat it (line 163). MAGI-2's one MP4 binds
	// through its model page (G7), whose example also names the container.
	...(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
		model: "nano-banana-3",
		operation,
		quote: "Each request returns one image",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/image-series/nano-banana-3.md",
			sha256: "5488b2e7d3e51e8cd84575be8205ae20e6c39fa1dcc6febad3b153c6689ef16c",
		} as const,
	})),
	{
		model: "qwen-image-2.1",
		operation: "text-to-image",
		quote: "The Qwen Image 2.1 API generates one image from text",
		source: openapiInfo(
			"qwen-image-2-1",
			"93a072aed810078eac0fc927c7a81298bacfdeaaeaba51e512dff6380d6919aa",
		),
	},
	{
		model: "seedream-5.0-flash",
		operation: "text-to-image",
		quote: "The Seedream 5.0 Flash API generates one image from text",
		source: openapiInfo(
			"seedream-5-0-flash",
			"767b459336c42f30a351e70ec65fbb3a0e0536f4bc147e953416b48dabab2e1b",
		),
	},
	// The transparent PNG is its one output, at the input's size (G5 places the row; G6 queues it).
	{
		model: "bria-rmbg-3.0",
		operation: "image-background-removal",
		quote: "removes the background from one image and returns a transparent PNG at the input size",
		expected: "png",
		source: openapiInfo(
			"bria-rmbg-3-0",
			"06544075ddab1b371327bd46b42d7c7ed1024779853a9cafd62bb90a7835436e",
		),
	},
];

/**
 * Operations whose sources state no output count for that mode, held by an open question, by
 * `model operation`. Question 6: no qwen-image-3 source states a count. Question 9: "generates one
 * image from text, combines up to 10 reference images" (`qwen-image-2.1`) and "generates one
 * image from text or edits 1 to 10 reference images" (`seedream-5.0-flash`) put one image with
 * generation only.
 */
export const outputQuestions: Readonly<Record<string, number>> = {
	"qwen-image-3 text-to-image": 6,
	"qwen-image-3 reference-image-edit": 6,
	"qwen-image-3-pro text-to-image": 6,
	"qwen-image-3-pro reference-image-edit": 6,
	"qwen-image-2.1 reference-image-edit": 9,
	"seedream-5.0-flash-edit reference-image-edit": 9,
	// "Generate one image, or edit reference images when image_urls is non-empty" (2.5-fixed: "or
	// use reference images"): the one image belongs to generation (spec, S:57).
	...Object.fromEntries(
		["2.5-fixed", "2.5-flare", "2.5-sunburst", "2.6-fixed", "2.6-flare", "2.6-sunburst"].map(
			(version) => [`gpt-image-${version} reference-image-edit`, 9],
		),
	),
};
