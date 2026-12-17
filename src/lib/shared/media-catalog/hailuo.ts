import { frameOperations, operationRoles } from "./frame-roles";
import type { VideoComposerRow } from "./queue-row";

// ToAPIs generation tables, Hailuo 02 lines 136–140 and 2.3 lines 122–125.
// Neither page offers a ratio. Only the 02 pair follows the starting image.
export const hailuo02Key = {
	provider: "toapis",
	model: "MiniMax-Hailuo-02",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;
export const hailuo23Key = { ...hailuo02Key, model: "MiniMax-Hailuo-2.3" } as const;

export function isHailuoModel(model?: string) {
	return model === hailuo02Key.model || model === hailuo23Key.model;
}

export function isHailuoText(
	selection:
		| { provider?: string; model?: string; operation?: string | null; route?: string }
		| undefined,
) {
	return (
		selection?.provider === "toapis" &&
		selection.route === hailuo02Key.route &&
		selection.operation === "text-to-video" &&
		isHailuoModel(selection.model)
	);
}

export function isHailuoFrame(selection: Parameters<typeof isHailuoText>[0]) {
	return (
		selection?.provider === "toapis" &&
		selection.route === hailuo02Key.route &&
		((selection.operation === frameOperations[0] && isHailuoModel(selection.model)) ||
			(selection.operation === frameOperations[1] && selection.model === hailuo02Key.model))
	);
}

type HailuoKey = typeof hailuo02Key | typeof hailuo23Key;
function settings(key: HailuoKey, mode: "text" | "start" | "pair") {
	const pair = mode === "pair";
	const refusedText = mode === "text" && key.model === hailuo02Key.model;
	const standard = key.model === hailuo02Key.model;
	const tiers = pair ? ["768P"] : standard ? ["512P", "768P", "1080P"] : ["768P", "1080P"];
	const durations = [6, 10];
	// Duration drives the menu. A change moves the tier to the nearest offered value.
	const combinations = pair
		? []
		: [
				{ when: { duration: 10 }, refuses: { resolution: ["1080P"] } },
				...(refusedText ? [{ when: { duration: 6 }, refuses: { resolution: ["512P"] } }] : []),
			];
	return {
		key,
		prompt: { min: 1, max: 2000, maxBytes: 8000, documented: true },
		fields: [
			{ wire: "duration", kind: "enum", values: durations, preselect: 6 },
			{ wire: "resolution", kind: "enum", values: tiers, preselect: pair ? "768P" : "1080P" },
			// Optional metadata siblings, 02 lines 104–120 and 2.3 lines 91–107.
			{
				wire: "metadata.prompt_optimizer",
				kind: "boolean",
				optional: true,
				omitted: "provider default on",
			},
			{
				wire: "metadata.fast_pretreatment",
				kind: "boolean",
				optional: true,
				omitted: "provider default off",
			},
			{
				wire: "metadata.aigc_watermark",
				kind: "boolean",
				optional: true,
				omitted: "provider default off",
			},
		],
		combinations,
		cells: {
			fields: ["resolution", "duration"],
			offered: durations.flatMap((duration) =>
				tiers
					.filter(
						(tier) =>
							!combinations.some(
								({ when, refuses }) =>
									when.duration === duration && refuses.resolution.includes(tier),
							),
					)
					.map((resolution) => ({ resolution, duration })),
			),
			held: pair
				? [
						{
							cell: { resolution: "1080P", duration: 6 },
							state: "pending",
							envelope: true,
							reason:
								"At 1080P the starting image can produce a frame beyond Gallery’s video limits.",
						},
					]
				: refusedText
					? [
							{
								cell: { resolution: "512P", duration: 6 },
								state: "unknown",
								question: 11,
								reason: "ToAPIs refused the 512P, 6 s request with code 2013 and gave no cause.",
							},
						]
					: [],
		},
	} as const satisfies VideoComposerRow;
}

export const hailuoTextRows = [hailuo02Key, hailuo23Key].map((key) => settings(key, "text"));

export const hailuoFrameRows = [hailuo02Key, hailuo23Key].flatMap((key) =>
	frameOperations
		.filter((operation) => isHailuoFrame({ ...key, operation }))
		.map((operation) => {
			const pair = operation === "first-and-last-frame-to-video";
			return {
				...settings(key, pair ? "pair" : "start"),
				key: { ...key, operation },
				frames: operationRoles[operation].map((role) => ({ role })),
				...(pair && { following: true }),
			} as const satisfies VideoComposerRow;
		}),
);
