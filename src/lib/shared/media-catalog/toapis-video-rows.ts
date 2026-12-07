import { frameOperations, operationRoles } from "./frame-roles";
import type { VideoComposerRow } from "./queue-row";

const miniFields = [
	{ wire: "duration", kind: "integer", min: 4, max: 15, preselect: 10 },
	{ wire: "resolution", kind: "enum", values: ["480p", "720p"], preselect: "720p" },
	{
		wire: "aspect_ratio",
		kind: "enum",
		values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		preselect: "16:9",
	},
	{ wire: "generate_audio", kind: "boolean", preselect: true },
] as const;

const mini = {
	key: {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	},
	prompt: { min: 1, max: 4000, maxBytes: 4000, documented: false },
	fields: miniFields,
	combinations: [],
} as const satisfies VideoComposerRow;

export const miniSeedLimits = { min: -1, max: 4_294_967_295 } as const;
export const miniVideoReferenceLimits = { min: 1, max: 3 } as const;

export const miniTextKey = mini.key;
export const miniLocalFrameKey = { ...mini.key, operation: "first-frame-to-video" } as const;
export const miniImageAudioKey = {
	...mini.key,
	operation: "multimodal-reference-to-video",
} as const;

/** Mini's documented fields, the full domain a narrowed row's coverage reads. */
export const miniDocumentedFields = miniFields;

// G11c's first image-and-audio cell: 720p at 16:9 only. Other cells stay pending.
const imageAudioFields = [
	miniFields[0],
	{ ...miniFields[1], values: ["720p"] },
	{ ...miniFields[2], values: ["16:9"] },
	miniFields[3],
] as const;

const miniReferences = [
	{
		...mini,
		key: { ...mini.key, operation: "image-reference-to-video" },
		references: {
			min: 1,
			max: 9,
			hint: { template: "image {n}", first: 1 },
			order: { caveat: true },
		},
	},
	{
		...mini,
		key: { ...mini.key, operation: "video-reference-to-video" },
		references: miniVideoReferenceLimits,
	},
	{
		...mini,
		key: miniImageAudioKey,
		fields: imageAudioFields,
		// One reference image, then one audio reference, in fixed slots.
		references: { min: 2, max: 2, media: ["image", "audio"] },
	},
] as const satisfies readonly VideoComposerRow[];

const miniFrames = frameOperations.map(
	(operation) =>
		({
			...mini,
			key: { ...mini.key, operation },
			frames: operationRoles[operation].map((role) => ({ role })),
			...(operation === miniLocalFrameKey.operation && { localFrames: true as const }),
		}) satisfies VideoComposerRow,
);

export const toapisVideoRows = [
	{
		...mini,
		fields: [
			...miniFields,
			{ wire: "seed", kind: "integer", optional: true, ...miniSeedLimits },
			{ wire: "watermark", kind: "boolean", optional: true },
		],
	},
	...miniFrames,
	...miniReferences,
] as const satisfies readonly VideoComposerRow[];
