export const hailuoSpec = {
	path: "/api-manual/video-series/hailuo-2-3.json",
	sha256: "5ffddd4eb3a6f092c3cd0ecb14a5965b07761cc87b587f6f10e30badc67b2892",
	description:
		"The Hailuo 2.3 API generates a video from text, optionally guided by one first frame, at 768p for 6 or 10 seconds or at 1080p for 6 seconds.",
};

// Reviewed 2026-12-21, lines 7–15 and 76–130. The dimension examples do not
// establish a pixel grid for Poyo.ai. Only the image-mode shape is inferred.
export const hailuoHost = {
	url: "https://docs.leonardo.ai/v1.0/docs/hailuo-23.md",
	sha256: "683c843215598fec7f6f1132b10129b88f667fef39198dfb5829a2f565b52fbf",
	quotes: [
		"# Hailuo 2.3",
		"`hailuo-2_3` or `hailuo-2_3-fast`",
		"start\\_frame.id   | string  | Optional when using `hailuo-2_3`.",
		"| 768p       | 6s, 10s",
		"### Image-to-Video\n\nThe output video follows the aspect ratio of the input image used as the start frame.",
	],
};
