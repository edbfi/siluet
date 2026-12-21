// Reviewed 2026-12-21. Poyo.ai binds Standard to the tier. Only the host guide
// describes output framing. Its input range is a conservative Siluet limit.
export const klingTurboPage = {
	url: "https://poyo.ai/models/kling-3-0-turbo/llms.txt",
	sha256: "9c1d248b16271c70008faea75ec1364f68e7b8f8a5636050e60836cbaf547bfe",
	quotes: ["Standard (720p) and Pro (1080p) models available."],
};
export const klingTurboManual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-3-0-turbo.md",
	sha256: "5d68d4aaa55a2301d3a2cd6df2e00f4efb622b0fb9b054357d9905833e6aa383",
	quotes: [
		"**kling-3.0-turbo/standard** - 720p Turbo video generation",
		"is used as the first-frame image",
	],
};
export const klingTurboHost = {
	url: "https://docs.toapis.com/docs/en/api-reference/videos/kling-3.0-turbo/generation.md",
	sha256: "7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
	quotes: [
		"Video generation model name, fixed as `kling-3.0-turbo`.",
		"image-to-video, which follows the first frame",
	],
};
