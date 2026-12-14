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
type HeldTier = {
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
