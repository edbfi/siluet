import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";

// ecfa180 gives a dimension pattern. REST only describes that branch, so literal
// oneOf would reject every named preset. The manuals list the same six explicitly.
const presets = ["1:1", "1:1 HD", "4:3", "3:4", "16:9", "9:16"];
const listed = "Supported size values are `1:1`, `1:1 HD`, `4:3`, `3:4`, `16:9`, and `9:16`";
const pins = [
	{
		model: "flux-dev",
		catalog: "1ade6b3e107c3cc81934d8190e321c63d6e5309f3724ecfc86f5751cef32e673",
		rest: "c52991f74731d13d76f1373add0c1f705e672bd070a869b97b0c3d6448b0cfa8",
		manual: "8aab4a8d0b590ce1e453ca9f0b9090b94791567bd5bb27cb207835505e4364b0",
		quotes: [
			listed,
			"For image-to-image tasks, the source image guides the output and `input.size` is ignored.",
		],
	},
	{
		model: "flux-schnell",
		catalog: "d636b1ce1235ee65dad2e76f701e036b5e1f4651e68a348bc5c5c67ee3c67805",
		rest: "e82e64457b20498fc466210d314146442b1b3e1d07cdf0928e13e842e98c6968",
		manual: "066f52f02e91330e609a5c2f4c4764d7fedffd2536f72ea622fb8645334f8d31",
		quotes: [listed],
	},
];

export const flux1Rules = pins.flatMap((pin) =>
	(["catalog", "rest"] as const).map(
		(source): ReviewedRule => ({
			id: `${pin.model}-size-${source}`,
			model: pin.model,
			operations: ["text-to-image"],
			source,
			schemaSha256: pin[source],
			field: "size",
			constructs: ["oneOf"],
			quote: "Use 1:1 for standard square output and 1:1 HD for high-definition square output.",
			page: {
				url: `https://docs.poyo.ai/api-manual/image-series/${pin.model}.md`,
				sha256: pin.manual,
				quotes: pin.quotes,
			},
			check: (value) =>
				typeof value === "string" && presets.includes(value) ? null : "is not a listed size",
			values: presets,
			custom: { state: "unknown", reason: "custom sizes: no documented range", question: 11 },
		}),
	),
);
