// Original synthetic Queue requests captured from the one-link Mini build at origin/main
// 9c5020e4d82adc468a672c28b4f965b6762b5e38. Preserve the signed draft's field order and whitespace.
const operationKey = {
	provider: "toapis",
	model: "seedance-2-mini",
	route: "POST /v1/videos/generations",
	operation: "video-reference-to-video",
};
const request = {
	operationKey,
	draft: {
		model: operationKey.model,
		operation: operationKey.operation,
		prompt: "A paper model turns beside a window",
		options: { resolution: "720p", duration: 10, aspect_ratio: "16:9", generate_audio: true },
		references: [
			"  http://mini-replay.example.com/old-clip.mov?sig=old-mini-synthetic%2Fsignature#old-video  ",
		],
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: true,
};

export const claimedMiniClient = {
	...request,
	token:
		"49f2f193-6025-4db4-bf44-e85a394c8165.03a5ea538beba3d2fc39101b5fe534d1ba7eb6d53af7d278b0b83d88cb03d601.58e7a75b826eca4886fb43b00dae6878313adc22c0cc1b23b2f8720f3c206ce6",
};

export const unclaimedMiniClient = {
	...request,
	token:
		"49f2f193-6025-4db4-bf44-e85a394c8166.03a5ea538beba3d2fc39101b5fe534d1ba7eb6d53af7d278b0b83d88cb03d601.b0c47958936d2e95a77e07fe759c58433e667fd166d3ed2c6960bfd8354cef54",
};
