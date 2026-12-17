import { operationRoles } from "../../frame-roles";
import { klingFrameKeys, klingFrameRoute } from "../../legacy-kling-frames";
import type { VideoComposerRow } from "../../queue-row";

export const klingNegative = {
	wire: "metadata.negative_prompt",
	kind: "free-text",
	optional: true,
	maxLength: 2500,
	maxBytes: 10000,
	omitted: "Up to 2,500 characters. Leave empty to omit. ToAPIs does not state a default.",
} as const;

export const adherence = {
	wire: "metadata.cfg_scale",
	kind: "number",
	min: 0,
	max: 1,
	optional: true,
	omitted: "default 0.5",
} as const;

export const klingFrameComposers = klingFrameKeys.map(([model, operation]) => {
	const turbo = model === "kling-3.0-turbo";
	const wire = turbo ? "resolution" : "mode";
	const value = turbo ? "720p" : "std";
	const held = turbo ? ["1080p"] : model === "kling-v3" ? ["pro", "4k"] : ["pro"];
	const max = turbo ? 3072 : 2500;
	return {
		key: { provider: "toapis", model, route: klingFrameRoute, operation },
		prompt: { min: 1, max, maxBytes: 4 * max, documented: true },
		fields: [
			model === "kling-v2-6"
				? { wire: "duration", kind: "enum", values: [5, 10], preselect: 5 }
				: { wire: "duration", kind: "integer", min: 3, max: 15, preselect: 5 },
			{ wire, kind: "enum", values: [value], preselect: value },
			...(model === "kling-v3"
				? [{ wire: "audio", kind: "boolean", preselect: false } as const]
				: []),
			{ wire: "watermark", kind: "boolean", preselect: false },
			...(turbo ? [] : [adherence, klingNegative]),
		],
		frames: operationRoles[operation].map((role) => ({ role })),
		following: true,
		combinations: [],
		cells: {
			fields: [wire],
			offered: [{ [wire]: value }],
			held: held.map((tier) => ({
				cell: { [wire]: tier },
				state: "pending" as const,
				envelope: true as const,
				reason: `${tier === "pro" ? "pro (1080p)" : tier} has no frame bound covering 2:5 to 5:2 within Gallery's limits.`,
			})),
		},
	} as const satisfies VideoComposerRow;
});
