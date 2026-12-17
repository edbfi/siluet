import { fitsLabelFrame } from "../video-studio/frame-limits";
import { frameOperations, operationRoles } from "./frame-roles";
import { happyWanReferenceLimit } from "./happywan-reference";
import type { VideoComposerRow } from "./queue-row";

// ToAPIs HappyWan generation, lines 11–25, 45–128, 187–199.
const models = ["happywan", "happywan-prime"] as const;
const operations = ["text-to-video", ...frameOperations, "multimodal-reference-to-video"] as const;
const route = "POST /v1/videos/generations";

export function isHappyWanKey(value: unknown) {
	return (
		!!value &&
		typeof value === "object" &&
		"provider" in value &&
		value.provider === "toapis" &&
		"route" in value &&
		value.route === route &&
		"model" in value &&
		models.some((model) => value.model === model) &&
		"operation" in value &&
		operations.some((operation) => value.operation === operation)
	);
}

// ToAPIs and Alibaba publish the same dimensions, including the lower-tier rounding.
const pixels = {
	"480p": {
		"16:9": [854, 480],
		"4:3": [752, 560],
		"1:1": [640, 640],
		"3:4": [560, 752],
		"9:16": [480, 854],
		"21:9": [992, 432],
	},
	"720p": {
		"16:9": [1280, 720],
		"4:3": [1112, 834],
		"1:1": [960, 960],
		"3:4": [834, 1112],
		"9:16": [720, 1280],
		"21:9": [1470, 630],
	},
	"1080p": {
		"16:9": [1920, 1080],
		"4:3": [1664, 1248],
		"1:1": [1440, 1440],
		"3:4": [1248, 1664],
		"9:16": [1080, 1920],
		"21:9": [2206, 946],
	},
} as const;
export const happyWanDimensions = Object.entries(pixels).flatMap(([resolution, ratios]) =>
	Object.entries(ratios).map(([ratio, [width, height]]) => ({
		cell: { resolution, ratio },
		width,
		height,
	})),
);

export function happyWanFrame(input?: Readonly<Record<string, unknown>>) {
	return happyWanDimensions.find(
		({ cell }) => cell.resolution === input?.resolution && cell.ratio === input?.ratio,
	);
}
const cells = {
	fields: ["resolution", "ratio"],
	offered: happyWanDimensions.filter(fitsLabelFrame).map(({ cell }) => cell),
	held: happyWanDimensions
		.filter((frame) => !fitsLabelFrame(frame))
		.map(({ cell, width, height }) => ({
			cell,
			state: "pending" as const,
			envelope: true as const,
			reason: `${cell.resolution} × ${cell.ratio} exceeds Gallery's limits at ${width} × ${height} px.`,
		})),
};

const fields = [
	{
		wire: "duration",
		kind: "enum",
		values: [-1, ...Array.from({ length: 44 }, (_, i) => i + 2)],
		preselect: 5,
	},
	{ wire: "resolution", kind: "enum", values: Object.keys(pixels), preselect: "1080p" },
	{
		wire: "ratio",
		kind: "enum",
		values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		preselect: "16:9",
	},
	{ wire: "audio", kind: "boolean", preselect: true },
	{ wire: "watermark", kind: "boolean", preselect: false },
] as const;

export const happyWanComposers = models.flatMap((model) =>
	operations.map(
		(operation) =>
			({
				key: { provider: "toapis", model, route, operation },
				prompt: {
					min: 1,
					max: 25_000,
					maxBytes: 100_000,
					documented: true,
					...(operation !== "text-to-video" && { optional: true as const }),
				},
				fields,
				combinations: [],
				cells,
				...(operation === "multimodal-reference-to-video" && {
					references: {
						min: 1,
						max: happyWanReferenceLimit,
						httpsOnly: true,
						order: { promised: true },
						hint: { template: "Image {n}", first: 1 },
					},
				}),
				...(operation !== "text-to-video" &&
					operation !== "multimodal-reference-to-video" && {
						frames: operationRoles[operation].map((role) => ({ role })),
					}),
			}) as const satisfies VideoComposerRow,
	),
);
