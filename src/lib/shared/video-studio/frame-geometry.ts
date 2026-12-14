import type { Cell } from "./cells";
import { type Frame, fitsLabelFrame } from "./frame-limits";

/**
 * The frame-bearing fields of a video row: tier, ratio or explicit frame, and dynamic range. A
 * ratio is `aspect_ratio` on most pages and `ratio` on Wan 3.0's (G11a Wan 3.0 amendment).
 */
export const frameFields = ["resolution", "aspect_ratio", "ratio", "dynamic_range"] as const;

/** A cell's ratio, on whichever ratio wire its row sends. */
export const cellRatio = (cell: Cell) => cell.aspect_ratio ?? cell.ratio;

/**
 * A tier's label height: `1080p` 1080, `1440p` 1440, `4K` 2160; null otherwise. `2K` names different
 * frames for different vendors, so it has no label reading.
 */
function tierHeight(tier: string) {
	const value = tier.toLowerCase();
	if (/^\d+p$/.test(value)) return Number(value.slice(0, -1));
	if (value === "4k") return 2160;
	return null;
}

/** A `W:H` ratio, or null for `auto`, `adaptive` and anything else. */
export function ratioOf(ratio: string) {
	const match = /^(\d+):(\d+)$/.exec(ratio);
	return match ? [Number(match[1]), Number(match[2])] : null;
}

/** The label reading of a tier and ratio: the tier is the short edge. */
export function labelFrame(tier: string, ratio: string): Frame | null {
	const height = tierHeight(tier);
	const parts = ratioOf(ratio);
	if (height === null || !parts) return null;
	const [a, b] = parts;
	return a >= b
		? { width: Math.round((height * a) / b), height }
		: { width: height, height: Math.round((height * b) / a) };
}

/** A label alone can offer a frame within the limits. Anything larger needs exact evidence. */
export function labelVerdict(tier: string, ratio: string, label = `${tier} × ${ratio}`) {
	const frame = labelFrame(tier, ratio);
	return frame && fitsLabelFrame(frame)
		? ({ state: "offered", frame } as const)
		: ({ state: "unknown", question: 11, reason: `${label}: no stated frame` } as const);
}

/** An explicit `W*H` value such as `832*480`, or null. */
export function explicitFrame(value: unknown): Frame | null {
	const match = typeof value === "string" ? /^(\d+)\*(\d+)$/.exec(value) : null;
	return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/** The tier a model ID carries, such as `kling-3.0/4K`. */
export const idTier = (model: string) => /\/(\d+[kK])$/.exec(model)?.[1] ?? null;
