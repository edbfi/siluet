import { orderedSetSave } from "./image-set";

/** Poyo.ai Kling Image 4.0's ordered image series, saved as one ordered set. */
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

export const klingSetRate = "kling-4.0-image:sequential-image-set";

/** Published Kling conversion: https://poyo.ai/hub/kling-4-0-image-api-pricing */
export const klingCreditsPerUsd = 200;

/**
 * The series' Save contract (v2): N PNGs in order on the 8K profile (G13b, multi-output image
 * sets spec S9). `kling-4-0-image.md:46` and `:58`: "2–10" with `enable_sequential`, "returned in
 * `files` as PNG".
 */
export const klingSeriesSave = (count: number) => orderedSetSave(count, ["image/png"], "8k");
