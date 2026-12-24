// Reviewed 2026-12-23. Poyo.ai's form corroborated Kling's three text ratios.
// Its API documents a string and one example, without an enum or a default.
export const kling25Model = "kling-2.5-turbo-pro";
export const kling25Text = {
	provider: "poyo",
	model: kling25Model,
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;
export const kling25Input = "ea8ba139fa21becb1ce08747b34d3137e8fedb6f0c687bcf8c641461181a71fe";
export const kling25Description = "Optional aspect ratio string";
export const kling25Default = "16:9";
export const kling25Spec = {
	path: "/api-manual/video-series/kling-2-5-turbo-pro.json",
	url: "https://docs.poyo.ai/api-manual/video-series/kling-2-5-turbo-pro.json",
	sha256: "c2cd9e105222d9d51c438a681475f09fd521e5b76349d7fab939c4dd1975b203",
};
export const kling25Page = {
	url: "https://poyo.ai/models/kling-2-5-turbo-pro/llms.txt",
	sha256: "32a8d04237fc448a0664a2adf879772c19c90ee870d22af89cd7eed6c78c96ca",
	quotes: ['Optional aspect ratio string\n  - Examples: "16:9"'],
};
export const kling25Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-2-5-turbo-pro.md",
	sha256: "aeb0358f00a6833827deb10b66a26f8be548fbc957aa44eb1f0c5fd37474320c",
	quotes: ["description: Optional aspect ratio string\n              example: '16:9'"],
};
export const kling25Maker = {
	url: "https://kling.ai/document-api/api/video/2-5-turbo/text-to-video.md",
	sha256: "240b2d2e773dba8f1a6b7da51a1ca98ecfa89e854f76e19fbc08de3d1cbd04f2",
	quotes: [
		"| `settings.resolution` | string | No | `720p` | `720p`, `1080p` | The resolution of the generated video |",
		"| `settings.aspect_ratio` | string | No | `16:9` | `16:9`, `9:16`, `1:1` | The aspect ratio (width:height) of the generated video frames |",
	],
};
export const kling25Ratios: readonly string[] = ["16:9", "9:16", "1:1"];
