/** The two-panel Poyo.ai cell qualified for ordered, atomic Save. */
export const klingSetKey = {
	provider: "poyo",
	model: "kling-4.0-image",
	route: "POST /api/generate/submit",
	operation: "sequential-image-set",
} as const;

export function isKlingSet(key: {
	provider?: string;
	model?: string;
	route?: string;
	operation?: string | null;
}) {
	return (
		key.provider === klingSetKey.provider &&
		key.model === klingSetKey.model &&
		(key.route === undefined || key.route === klingSetKey.route) &&
		key.operation === klingSetKey.operation
	);
}

export const klingSetOptions = { enable_sequential: true, resolution: "2K", size: "1:1" } as const;
export const klingSetRate = "kling-4.0-image:sequential-image-set";

/** Published Kling conversion: https://poyo.ai/hub/kling-4-0-image-api-pricing */
export const klingCreditsPerUsd = 200;

export const klingSetSave = {
	version: 1,
	kind: "ordered-png-pair",
	count: 2,
	mime: "image/png",
	width: 2048,
	height: 2048,
} as const;

export type SetPosition = 1 | 2;
export const setPositions = [1, 2] as const;
