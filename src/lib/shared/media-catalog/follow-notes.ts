// The reviewed notes on edit fields whose documented value follows the input image (G15,
// decision 1). Only the deriver reads them: it marks each field's `follows` on the shipped row,
// outside the contract digest, while the row's catalog schema keeps the digest the note is bound
// to. The composer then keeps that value when reference 1's shape is known.

/** One edit field whose value, or leaving it out, follows reference 1, quoted from its schema. */
export type FollowNote = {
	readonly model: string;
	readonly operation: "reference-image-edit";
	readonly field: "size";
	/** The offered value that follows the input, or `omit` where leaving the field out does. */
	readonly follows: "auto" | "omit";
	/** The SHA-256 of the row's catalog schema, which quotes it. */
	readonly schemaSha256: string;
	readonly quote: string;
};

const edit = "reference-image-edit" as const;
const mai27 = "7bdd86234c2887f8fa744442f66af8dcb0a219b327b8082b14da1af48491284a";
const maiQuote =
	"With image_urls and no size, the output follows the aspect ratio of the first reference image at about 1 megapixel.";

export const followNotes: readonly FollowNote[] = [
	{
		model: "ideogram-v4.5-edit",
		operation: edit,
		field: "size",
		follows: "auto",
		schemaSha256: "897bea75c6b9964bf69ab93e4d17b9fdae1d9e600936f8e87caba7c6bdcc1d10",
		quote: "auto preserves the source size.",
	},
	{
		model: "ideogram-v4.6-edit",
		operation: edit,
		field: "size",
		follows: "auto",
		schemaSha256: "6d63d0daaccb6b15f7cd61d9fc5d89f972ebc5a27afe21d3ff86c236a2c898bf",
		quote: "auto keeps the source geometry.",
	},
	{
		model: "minimax-h3-image",
		operation: edit,
		field: "size",
		follows: "auto",
		schemaSha256: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
		quote:
			"auto applies to image editing and follows the aspect ratio of <Picture 1> at about the pixel area of the selected resolution tier.",
	},
	...["mai-image-2.7", "mai-image-2.7-flash"].map((model) => ({
		model,
		operation: edit,
		field: "size" as const,
		follows: "omit" as const,
		schemaSha256: mai27,
		quote: maiQuote,
	})),
];
