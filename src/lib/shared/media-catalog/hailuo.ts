import type { VideoComposerRow } from "./queue-row";

// ToAPIs generation tables, Hailuo 02 lines 136–140 and 2.3 lines 122–125.
// Neither page offers a ratio. The provider chooses the output frame.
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

export const hailuoTextRows = [hailuo02Key, hailuo23Key].map((key) => {
	const standard = key.model === hailuo02Key.model;
	const tiers = standard ? ["512P", "768P", "1080P"] : ["768P", "1080P"];
	const durations = [6, 10];
	// Duration drives the menu. A change moves the tier to the nearest offered value.
	const combinations = [
		{ when: { duration: 10 }, refuses: { resolution: ["1080P"] } },
		...(standard ? [{ when: { duration: 6 }, refuses: { resolution: ["512P"] } }] : []),
	];
	return {
		key,
		prompt: { min: 1, max: 2000, maxBytes: 8000, documented: true },
		fields: [
			{ wire: "duration", kind: "enum", values: durations, preselect: 6 },
			{ wire: "resolution", kind: "enum", values: tiers, preselect: "1080P" },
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
			held: standard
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
});
