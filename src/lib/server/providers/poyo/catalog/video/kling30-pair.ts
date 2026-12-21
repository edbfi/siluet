import { kling30Pair, klingO3Pair } from "../../../../../shared/video-studio/kling30-pair";
import type { InputFollowing } from "../frames/evidence";
import { runway } from "../frames/sources";
import { kling30 } from "./schemas";

export const kling30Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-3-0.md",
	sha256: "7ae2c743a6979c57c615ebe03d3a5e51c218c77ea9820a7cb8cf23aefe06e9d3",
	quote: "HD resolution (\\~720p/1K)",
};
export const kling30Page = {
	url: "https://poyo.ai/models/kling-3-api/llms.txt",
	sha256: "e498a7f0bbac481b308761f3b50464605e4cad8a34066941aa09fa8b82629e35",
	quote: "Use `kling-3.0/standard` for HD resolution (~720p/1K)",
};
export const kling30Following = {
	model: kling30Pair.model,
	operations: [kling30Pair.operation],
	source: {
		kind: "schema",
		source: "rest",
		field: "aspect_ratio",
		sha256: kling30,
		quote: "the output will use the aspect ratio of the first frame image",
	},
} satisfies InputFollowing;

export const klingO3Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-o3.md",
	sha256: "ad11aafcbc4ff9c9dc9b04a050836a315064bef614ec5b051c77ff88bef54e41",
	quote: "In image mode they map to the main image and optional end frame",
};
export const klingO3Page = {
	url: "https://poyo.ai/models/kling-o3-api/llms.txt",
	sha256: "9d7b36882e4cfeca49f14a1b1552c22c17f52dafeb05ecc7d9b6164eb13b61b6",
	quote: "This field is ignored in `image-to-video`",
};
// The same keyframe sentence also appears under Pro. Bind it under the Standard
// image heading and keep its area evidence separate from the text edge limit.
export const klingO3Following = {
	model: klingO3Pair.model,
	operations: [klingO3Pair.operation],
	source: {
		kind: "page",
		...runway(
			[
				"#### POST /v1/image_to_video - model `klingO3_standard`",
				"When both keyframes are provided, output aspect ratio follows the first frame.",
				"- `ratio` (string) - one of `1280:720`, `720:1280`, `960:960`. The resolution of the output video.",
			].join("\n"),
		),
	},
} satisfies InputFollowing;

export const klingO3StartFraming =
	"Runway says the clip follows the starting frame’s shape. Siluet uses the 720p range based on Runway’s sizes for Kling O3 Standard. Poyo.ai may deliver a different shape. Use a starting frame between 3:8 and 8:3, inclusive, for files and links. With a 720 px short edge, either extreme leaves zero margin.";

export const klingO3Framing =
	"Runway says Kling O3 Standard follows the starting frame’s shape when both frames are supplied. Siluet uses the 720p range. Poyo.ai may deliver a different shape.";
