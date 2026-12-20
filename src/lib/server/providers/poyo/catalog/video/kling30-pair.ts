import { kling30Pair } from "../../../../../shared/video-studio/kling30-pair";
import type { InputFollowing } from "../frames/evidence";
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
