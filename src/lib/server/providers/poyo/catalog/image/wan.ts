import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";

// ecfa180 and the corresponding REST inputs agree, including the disjoint object
// branch. Neither manual (2026-12-15, lines 26–27 and 44–66) bounds that branch.
export const wan27 = "1a659ddcd1a18ba409b9b4d5facc9ca53d5eecbbb0795099986f14c8afb37727";
export const wan27Pro = "b425a74d40ae800550a2f901c4651f97e6a086db8f0ab7791db64eeab7fd3d6a";
const pins = [
	{
		model: "wan-2.7-image",
		input: wan27,
		manual: "aa6e227dd3d2908ba12d5e546ab88d70c6c446ddaed77ef2576cf06d019a8b6f",
	},
	{
		model: "wan-2.7-image-pro",
		input: wan27Pro,
		manual: "3b617373a06ad8859f87cb5952594323fa3bc16b4ada93bd7aac28affebd9a96",
	},
];
const presets = ["512x512", "1024x1024", "768x1024", "1024x768", "576x1024", "1024x576"];
const quotes = [
	"If `input.image_urls` is omitted, the request is handled as text-to-image",
	"If `input.image_urls` is provided, the request is handled as edit mode automatically",
	presets.map((size) => `* \`${size}\``).join("\n"),
	"Default value: `1024x1024`",
	"For custom image sizes, you can pass `width` and `height` as an object",
];

export const wanImageRules = pins.flatMap(({ model, input, manual }) =>
	(["catalog", "rest"] as const).map(
		(source): ReviewedRule => ({
			id: `${model}-size-${source}`,
			model,
			operations: ["text-to-image", "reference-image-edit"],
			source,
			schemaSha256: input,
			field: "size",
			constructs: ["oneOf"],
			quote:
				"Supported preset values: `512x512`, `1024x1024`, `768x1024`, `1024x768`, `576x1024`, `1024x576`.",
			page: {
				url: `https://docs.poyo.ai/api-manual/image-series/${model.replace("2.7", "2-7")}.md`,
				sha256: manual,
				quotes,
			},
			check: (value) =>
				typeof value === "string" && presets.includes(value) ? null : "is not a listed size",
			values: presets,
			custom: { state: "unknown", reason: "custom sizes: no documented range", question: 11 },
		}),
	),
);
