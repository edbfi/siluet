import { ideogram } from "./image/ideogram";
import { elementQuote, klingSchema } from "./image/kling";
import { videoExclusions, videoOverrides } from "./video/exclusions";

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

export const nanoBanana2 = "08d834071d42fee8adfe8b1e46f4b35b5ba499025ddb2f59dc3e8d6bff6800b4";
export const nanoBanana2New = "5d0437e8c9ea8b71bff776cbec0f3ff9dd062c622e34614d5d972abc32f4a663";
export const proAuto = "Nano Banana Pro also supports `auto`";
export const proFourteen = "Nano Banana Pro edit supports up to 14 images";
export const newFourteen = "supports up to 14 images";
export const officialSizes =
	"`nano-banana-2-official` also supports `auto`, `4:1`, `1:4`, `8:1`, and `1:8`";
export const officialResolution = "`nano-banana-2-official` also supports `0.5K`";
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
	// Only the localized operation edits the region around the mask.
	...["reference-image-edit", "mask-image-edit"].map((operation) => ({
		model: "ideogram-v4.6-edit",
		operation,
		field: "context_window",
		schemaSha256: ideogram["ideogram-v4.6-edit"].catalog,
		excludes: ["auto"],
		quote: "auto requires mask_url and edit_precision high, edits only the region around the mask",
	})),
	...sharedOverrides(
		"ideogram-v4.6-edit",
		"localized-mask-image-edit",
		ideogram["ideogram-v4.6-edit"].catalog,
		[
			["context_window", ["none"], "none edits the whole image"],
			["edit_precision", ["regular"], "high uses precise editing and restores unchanged pixels"],
			[
				"size",
				["1:1", "1:1 HD", "4:3", "3:4", "16:9", "9:16"],
				"are only allowed for regular edits without mask_url",
			],
		],
	),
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
	readonly paired?: true;
	readonly model: string;
	readonly operation: string;
	readonly field: string;
	readonly schemaSha256: string;
	readonly quote: string;
	/** Where the quote stands: a top-level property, or null for the schema's own description. */
	readonly quoteAt?: string | null;
};

export const proOnly = "Nano Banana Pro only.";
export const officialOnly = "Nano Banana 2 Official only.";
export const reviewedFieldExclusions: readonly ReviewedFieldExclusion[] = [
	{
		model: "ideogram-v4.6-edit",
		operation: "localized-mask-image-edit",
		field: "background",
		schemaSha256: ideogram["ideogram-v4.6-edit"].catalog,
		quote: "regular edits only",
	},
	{
		model: "kling-4.0-image",
		operation: "text-to-image",
		field: "kling_elements",
		schemaSha256: klingSchema,
		quote: elementQuote,
		paired: true,
	},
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
	// These fields do not apply to the edits.
	{
		model: "flux-dev",
		operation: "reference-image-edit",
		field: "size",
		schemaSha256: "1ade6b3e107c3cc81934d8190e321c63d6e5309f3724ecfc86f5751cef32e673",
		quote: "Output image size for text-to-image generation.",
	},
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
