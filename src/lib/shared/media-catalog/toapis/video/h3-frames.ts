import { frameOperations, operationRoles } from "../../frame-roles";
import { models, route } from "../../h3-frames";
import type { VideoComposerRow } from "../../queue-row";

// Generation 166–180. Max text and both frame modes share this field.
// Explicit balanced and omission have distinct wire bodies.
export const promptExpansion = {
	wire: "metadata.extra.prompt_expansion_mode",
	kind: "enum",
	values: ["disabled", "balanced", "quality"],
	optional: true,
	omitted: "provider default balanced",
} as const;

export const h3FrameComposers = models.flatMap(([model, tiers, min, held]) =>
	frameOperations.map(
		(operation) =>
			({
				key: { provider: "toapis", model, route, operation },
				prompt: { min: 1, max: 7000, maxBytes: 28000, documented: true },
				fields: [
					{ wire: "duration", kind: "integer", min, max: 15, preselect: 5 },
					{ wire: "resolution", kind: "enum", values: tiers, preselect: tiers.at(-1) },
					{ wire: "watermark", kind: "boolean", preselect: false },
					...(model === "MiniMax-H3-Max"
						? [promptExpansion]
						: [{ wire: "seed", kind: "integer", optional: true } as const]),
				],
				frames: operationRoles[operation].map((role) => ({ role })),
				following: true,
				// Line 152 applies independently of Gallery’s hold on Max 1080P.
				combinations:
					model === "MiniMax-H3-Max"
						? [{ when: { resolution: "1080P" }, refuses: { watermark: [true] } }]
						: [],
				cells: {
					fields: ["resolution"],
					offered: tiers.map((resolution) => ({ resolution })),
					held: held
						? [
								{
									cell: { resolution: held },
									state: "pending",
									envelope: true,
									reason: `${held} has no frame bound covering 2:5 to 5:2 within Gallery's limits.`,
								},
							]
						: [],
				},
			}) as const satisfies VideoComposerRow,
	),
);
