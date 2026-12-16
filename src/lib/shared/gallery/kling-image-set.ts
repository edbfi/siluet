import type { InventoryKey } from "../providers/inventory";
import { orderedSetSave } from "./image-set";

/** Poyo.ai Kling Image 4.0's ordered image series, saved as one ordered set. */
export const klingSetKey = {
	provider: "poyo",
	model: "kling-4.0-image",
	route: "POST /api/generate/submit",
	operation: "sequential-image-set",
} as const;

/** Independent edits share the series' reference limits, but always need an image. */
export function isKlingImageEdit(key: InventoryKey) {
	return (
		key.provider === klingSetKey.provider &&
		key.model === klingSetKey.model &&
		key.route === klingSetKey.route &&
		key.operation === "reference-image-edit"
	);
}

/** Unlike a job identity, an element request must include the exact route. */
export function isKlingElementKey(key: InventoryKey) {
	return isKlingImageEdit(key) || (key.route === klingSetKey.route && isKlingSet(key));
}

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
 * sets spec S9). `kling-4-0-image.md:54` and `:66`: "2–10" with `enable_sequential`, "returned in
 * `files` as PNG".
 */
export const klingSeriesSave = (count: number) => orderedSetSave(count, ["image/png"], "8k");
