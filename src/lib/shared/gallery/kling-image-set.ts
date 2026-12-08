import { orderedSetSave } from "./image-set";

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

/**
 * The series' Save contract (v2): two PNGs in order on the standard profile. The default stays 2
 * for spending safety (multi-output image sets spec, open question 2).
 */
export const klingSetSave = orderedSetSave(2, ["image/png"], "standard");
