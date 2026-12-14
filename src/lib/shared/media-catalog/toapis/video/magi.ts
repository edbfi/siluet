import { operationRoles } from "../../frame-roles";
import { operations, route } from "../../magi";
import type { VideoComposerRow } from "../../queue-row";

// Generation 25–26, 72–88. Check 8 holds 21:9 on all three keys.
const offered = ["16:9", "4:3", "1:1", "3:4", "9:16"];
const cells = {
	fields: ["aspect_ratio"],
	offered: offered.map((aspect_ratio) => ({ aspect_ratio })),
	held: [
		{
			cell: { aspect_ratio: "21:9" },
			state: "pending" as const,
			envelope: true as const,
			reason: "1080p at 21:9 fails Gallery’s ordinary edge limit under G11a check 8.",
		},
	],
};
export const magiComposers = operations.map(
	(operation) =>
		({
			key: { provider: "toapis", model: "magi-2", route, operation },
			prompt: { min: 1, max: 8000, maxBytes: 32000, documented: true },
			fields: [
				{ wire: "duration", kind: "integer", min: 4, max: 30, preselect: 5 },
				{ wire: "aspect_ratio", kind: "enum", values: [...offered, "21:9"], preselect: "16:9" },
				{ wire: "generate_audio", kind: "boolean", preselect: true },
				{ wire: "seed", kind: "integer", min: 0, max: 2147483647, optional: true },
			],
			combinations: [],
			cells,
			...(operation !== "text-to-video" && {
				frames: operationRoles[operation].map((role) => ({ role })),
			}),
		}) as const satisfies VideoComposerRow,
);
