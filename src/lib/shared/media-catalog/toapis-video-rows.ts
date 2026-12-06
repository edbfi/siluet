import type { VideoComposerRow } from "./video-queue";

const mini = {
	key: {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	},
	prompt: { min: 1, max: 4000, maxBytes: 4000, documented: false },
	fields: [
		{ wire: "duration", kind: "integer", min: 4, max: 15, preselect: 10 },
		{ wire: "resolution", kind: "enum", values: ["480p", "720p"], preselect: "720p" },
		{
			wire: "aspect_ratio",
			kind: "enum",
			values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
			preselect: "16:9",
		},
		{ wire: "generate_audio", kind: "boolean", preselect: true },
	],
	combinations: [],
} as const satisfies VideoComposerRow;

export const toapisVideoRows = [mini] as const;
