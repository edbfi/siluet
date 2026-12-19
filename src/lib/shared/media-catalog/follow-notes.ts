/** A catalog value or omission that follows the first input image (G15). */
export type FollowNote = {
	readonly model: string;
	readonly operation: "reference-image-edit" | "first-frame-to-video";
	readonly field: "size" | "aspect_ratio";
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
		model: "muse-video-2",
		operation: "first-frame-to-video",
		field: "aspect_ratio",
		follows: "omit",
		schemaSha256: "f0cb1b6c5b9e5dd4f105070ee0c0d428f4180c89c59845fa8e8f0d8deefe9a76",
		quote:
			"omit when supplying image_urls, reference_video_urls, or video_url to follow the closest supported ratio of the input media.",
	},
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
