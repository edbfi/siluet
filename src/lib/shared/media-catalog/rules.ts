// Reviewed rules and overrides, each bound to the SHA-256 of the canonical schema it was checked
// against. A changed schema makes it stale: the construct it replaced is uncovered again, and
// the override no longer narrows the row. Overrides may only narrow.
import type { Body, ReviewedRule } from "./schema";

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
	custom: { state: "pending", reason: "class not yet qualified: custom size" },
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
 * image_urls plus n must not exceed 15". `image_urls` keeps `maxItems: 10`, so with Siluet's
 * pinned `n: 1` all 10 references are allowed. The rule replaces no construct: it adds the check.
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
		sha256: "a275bf0e5ef120afd7d08d8880a4492ef7e61f4e5865705a11df4bb90554e3d8",
		quotes: gptImage2Constraints,
	},
	check: gptImage2Size,
	values: gptImage2Presets,
	custom: { state: "pending", reason: "class not yet qualified: custom size" },
	combinations: [
		{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
		// The composer refuses 4K beside the presets the page does not give it.
		...gptImage2Presets
			.filter((size) => size !== "auto" && !gptImage2FourK.includes(size))
			.map((size) => ({ when: { size }, refuses: { resolution: ["4K"] } })),
	],
});

export const reviewedRules: readonly ReviewedRule[] = [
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
];

/**
 * Option values over Gallery's image limits (spec, "Gallery size limits"): `kling-4.0-image`'s
 * 8K tier ("8K is 8192x8192 at 1:1", 67,108,864 px) is over G13's 20,000,000 pixels. On image
 * rows it is never offered and stays a tag-blocking envelope item of G13b, which measures it.
 */
export const galleryEnvelope = {
	fields: ["resolution", "size"],
	values: ["8K"],
	slice: "G13b",
	reason: "G13b: 8K is over Gallery's image limits",
} as const;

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

/** A tier whose largest output the provider documents within Gallery's limit, on one schema. */
export type DocumentedTier = {
	readonly model: string;
	readonly operation: string;
	readonly field: string;
	readonly value: string;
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

/** flux-3-klein's text-to-image and edit schemas each carry the same 4K quote. */
export const documentedTiers: readonly DocumentedTier[] = [
	kleinTier("text-to-image", "6b2cc771fdd5b78bc6d461bf3fa7c33fd3414d3843046d43554b4aeb8224593e"),
	kleinTier(
		"reference-image-edit",
		"d9cc07c5812aa2771d9804ef771e0608172db1a5acfcf77ca2883bfe5320ce57",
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
	{
		model: "h3-max",
		operation: "text-to-video",
		field: "aspect_ratio",
		schemaSha256: "a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
		excludes: ["adaptive"],
		quote: "Text mode defaults to 16:9 and does not accept adaptive.",
	},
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
		| { readonly to: "slice"; readonly slice: string; readonly reason: string };
};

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
	later(veoOfficial, "properties/duration", "supports 8 seconds only", "G7", "per-mode durations"),
	later(veoOfficial, "properties/image_urls", "supports duration 8 only", "G8", "frame modes"),
	later(
		"41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8",
		"properties/image_urls",
		"wan2.6-image-to-video only",
		"G8",
		"applies to image-to-video",
	),
	later(
		"41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8",
		"properties/video_urls",
		"wan2.6-video-to-video only",
		"P3 · source-video operations on Poyo.ai",
		"applies to video-to-video",
	),
	later(
		"6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804",
		"properties/end_image_url",
		"only supported by kling-1.6/pro",
		"G8",
		"applies to first-and-last-frame video",
	),
	later(
		"82119d2525581cc169f1f42706c599bd265cd40d8db492f5fcd3315b107473c3",
		"properties/end_image_url",
		"Only supported by kling-2.1/pro",
		"G8",
		"applies to first-and-last-frame video",
	),
	later(
		"9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225",
		"properties/kling_elements",
		"Only allowed in `reference-to-video`",
		"G8b",
		"applies to reference-to-video",
	),
	every(
		"9c7e19355c63b53b8ea70530cca46d6069ae7787a2d3b0a832ee1ac345b307a3",
		"properties/image_urls",
		"only 1 image allowed",
		"both Wan Animate models take one image",
	),
	later(
		flux3,
		"properties/image_urls",
		"image-to-video and first-last-frame-to-video only",
		"G8",
		"applies to frame modes",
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
	later(
		"f852ca467199b1b66f484e41a65210bbddae2722ccbe1db856fae81557652a0f",
		"properties/image_urls",
		"provide only the start frame URL",
		"G8",
		"applies to frame modes",
	),
	...["reference_audio_urls", "reference_image_urls", "reference_video_urls"].map((field) =>
		every(
			"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
			`properties/${field}`,
			"Supports up to",
			"a reference limit both Seedance 2 IDs share",
		),
	),
	later(
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
		"properties/resolution",
		"`seedance-2-fast` supports `480p` and `720p` only",
		"G7",
		"narrows seedance-2-fast",
	),
	later(hailuo02, "properties/duration", "(hailuo-02 only)", "G7", "narrows hailuo-02-pro"),
	later(
		hailuo02,
		"properties/end_image_url",
		"(image-to-video only)",
		"G8",
		"applies to first-and-last-frame video",
	),
	later(
		hailuo02,
		"properties/resolution",
		"(hailuo-02 image-to-video only)",
		"G8",
		"applies to image-to-video",
	),
];

/**
 * A reviewed reading of one edit row's `image_urls` description: its documented maximum where no
 * `maxItems` states it, or a promise that the references are used in order. It binds its source,
 * that source's schema digest, the model and the operation; the quote must stand in that
 * source's `image_urls` description. Any other note is stale and derivation fails.
 */
export type ReferenceNote = {
	readonly source: "catalog" | "rest";
	readonly schemaSha256: string;
	readonly model: string;
	readonly operation: string;
	readonly quote: string;
	readonly documentedMax?: number;
	readonly order?: true;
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
];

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
	/** The output type the quote states, for a mode with no `output_format` option. */
	readonly expected?: "png";
};

const openapiInfo = (path: string, sha256: string) =>
	({ kind: "openapi-info", spec: `/api-manual/image-series/${path}.json`, sha256 }) as const;

// The conditional rows' pages are pinned in page-reviews.json, per operation. Each is silent on
// the output count but gpt-image-2's: "Each request returns a single image", for both modes.
const gptImage2Page = {
	kind: "page",
	url: "https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md",
	sha256: "a275bf0e5ef120afd7d08d8880a4492ef7e61f4e5865705a11df4bb90554e3d8",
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
// Recraft V4.1 has no OpenAPI spec; each catalog entry's billing statement says so, at its basis.
const recraftOne = "each request returns exactly one image";
const recraft = [
	["recraft-v4.1", "8721ab133d0dc5fd5637a2b8bf0751527279434969e5b6acfdc400aa8691c976"],
	["recraft-v4.1-flash", "ab417b04f644f556fb11c3d197aac2ddf8c52ee2e46a97054bf312db2df88f5b"],
	["recraft-v4.1-pro", "6708afc6e5e8743309f4d211f13b9e0b11c8f5d1592a9209404e547a7d52d2d3"],
] as const;

export const outputNotes: readonly OutputNote[] = [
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
	...recraft.map(([model, sha256]) => ({
		model,
		operation: "text-to-image",
		quote: recraftOne,
		source: { kind: "billing", sha256 } as const,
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
