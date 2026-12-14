import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";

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

export const gptImage2Rules: readonly ReviewedRule[] = [
	gptImage2("catalog", "c4276e0f15562652e10d52e884b3747a6cbe2634ed013b8865e9d6aef1f9a330"),
	gptImage2("rest", "b3f7168cd33c4f140d158960d5b5c0f54623eb54621e39550b5a85e739064883"),
];
