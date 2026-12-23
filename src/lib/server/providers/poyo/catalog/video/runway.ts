import { runwayRatios, runwayReference } from "../../../../../shared/video-studio/runway";
import { runway } from "../frames/sources";

// 2026-12-23. The catalog and OpenAPI input agree on one optional image. Poyo.ai's
// full example (81–92) sends it with an explicit ratio. Bind this evidence to reference mode alone.
export const runwayInput = "9b88c20e4c19738420be7abe249e400ba723a7e4d81535335cbf07403ec20903";
export const runwayManual = {
	url: "https://docs.poyo.ai/api-manual/video-series/runway-gen-4-5.md",
	sha256: "da1154ee5450678a65e1a69935312c8844006d1cbc1b5174219380fc91e2c748",
	quote:
		"`runway-gen-4.5` is exposed through the unified submit endpoint with text-to-video and optional single-image guidance.",
};
export const runwayRatio = {
	model: runwayReference.model,
	operations: [runwayReference.operation],
	rule: "example",
	exampleSha256: "2c5bdce76c8719e6903e01ab58eecf0ae2f54ef952210eeeb5b0b85c3f29fad1",
	source: {
		kind: "page",
		url: "https://poyo.ai/models/runway-gen-4-5/llms.txt",
		accessedAt: "2026-12-23",
		sha256: "ef89d8eb3e7ceb23b4ddefbe66b0047ecdc4781951fdfa6b8682873d1062e7ff",
		quote: '"model": "runway-gen-4.5"',
	},
} as const;

// Runway API 613–620. Keep the endpoint, first position and six shapes together.
export const runwayImageBound = {
	model: runwayReference.model,
	operations: [runwayReference.operation],
	tier: null,
	ratios: runwayRatios,
	edge: 1584,
	area: 1584 * 672,
	sources: [
		runway(
			[
				"#### POST /v1/image_to_video - model `gen4.5`",
				"",
				"- `promptText` (string, required) - max length 1000. A non-empty string up to 1000 characters (measured in UTF-16 code units). This should describe in detail what should appear in the output.",
				"- `promptImage` (string or array of object, required)",
				"  - `uri` (string, required) - A HTTPS URL, Runway or data URI containing an encoded image. See [our docs](/assets/inputs#images) on image inputs for more information.",
				'  - `position` (string, required) - one of `first`. The position of the image in the output video. "first" will use the image as the first frame of the video.',
				"- `seed` (integer) - 0-4294967295. If unspecified, a random number is chosen. Varying the seed integer is a way to get different results for the same other request parameters. Using the same seed integer for an identical request will produce similar results.",
				"- `ratio` (string, required) - one of `1280:720`, `720:1280`, `1104:832`, `960:960`, `832:1104`, `1584:672`. The resolution of the output video.",
			].join("\n"),
		),
	],
} as const;
