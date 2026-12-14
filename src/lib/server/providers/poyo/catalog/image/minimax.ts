import { sizeRule } from "./fields";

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
export const minimaxRules = (["catalog", "rest"] as const).map((source) =>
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
