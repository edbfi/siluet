import { type CustomRange, canonicalSize } from "../../../../../shared/media-catalog/custom-size";
import type { ValueMatch } from "../../../../../shared/media-catalog/queue-row";
import type { Body, ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { checkRule, patternConstruct, sizeRule } from "./fields";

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
export const ideogram = {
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

export const ideogramImageRules: readonly ReviewedRule[] = [
	...ideogramRules("ideogram-v4.5-edit"),
	...ideogramRules("ideogram-v4.6"),
	...ideogramRules("ideogram-v4.6-edit"),
];
