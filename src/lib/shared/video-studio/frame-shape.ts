// The shape bound of an input-following frame operation's tier (catalog engine spec,
// "Input-following frames"): Poyo.ai states no image-mode frame size, so Siluet offers an `Np` tier
// only when the starting frames it expects to fit reach 5:2. The tier N is the short edge, and
// each edge rounds up to 16 px: the frame at ratio r ≥ 1 is (roundUp16(r × roundUp16(N)),
// roundUp16(N)), transposed for r < 1. The area reading, (16/9)·N² at the frame's shape as H3
// Max's area tier reads, caps it and binds only at 1080p. G8 reads `statedShape` and `frameAt`;
// `areaFrame`, `fitsShape` and `widestAreaRatio` serve G8c's local shape check, which measures a
// local frame against both readings.
import { type Frame, fitsLabelFrame } from "./frame-limits";

/** Rounds a length up to the next multiple of 16 px. */
export const roundUp16 = (length: number) => Math.ceil(length / 16 - 1e-9) * 16;

/** A tier's stated shape: the widest ratio Siluet expects to fit, and how Review words it. */
export type ShapeTier = { readonly ratio: number; readonly label: string };

/** Each `Np` tier's stated shape, or null where none is offered (1080p). */
export const shapeTiers: Readonly<Record<string, ShapeTier | null>> = {
	"360p": { ratio: 5, label: "about 1:5 and 5:1" },
	"480p": { ratio: 4, label: "1:4 and 4:1" },
	"540p": { ratio: 3.5, label: "about 2:7 and 7:2" },
	"720p": { ratio: 8 / 3, label: "3:8 and 8:3" },
	"768p": { ratio: 2.5, label: "2:5 and 5:2" },
	// Its widest fitting shape is about 1.76:1 (short edge) and 1.44:1 (area), and 16:9 rounds to
	// 1920 × 1088, over the area cap: held with question 11.
	"1080p": null,
};

/** The tier's short edge, from its `Np` label, or null. */
const shortEdge = (tier: string) => {
	const match = /^(\d+)p$/i.exec(tier);
	return match ? Number(match[1]) : null;
};

/** A tier's stated shape, or null when it offers none (1080p, a tier above it, or no `Np` label). */
export const statedShape = (tier: string) => shapeTiers[tier.toLowerCase()] ?? null;

/** The frame at ratio r under the short-edge reading, each edge rounded up to 16 px. */
export function frameAt(tier: string, ratio: number): Frame {
	const short = roundUp16(shortEdge(tier) ?? Number.NaN);
	const long = roundUp16(Math.max(ratio, 1 / ratio) * short);
	return ratio >= 1 ? { width: long, height: short } : { width: short, height: long };
}

/** The frame at ratio r under the area reading, (16/9)·N² at that shape, each edge rounded up. */
export function areaFrame(tier: string, ratio: number): Frame {
	const n = shortEdge(tier) ?? Number.NaN;
	const area = (16 / 9) * n * n;
	return { width: roundUp16(Math.sqrt(area * ratio)), height: roundUp16(Math.sqrt(area / ratio)) };
}

/** Whether a starting frame of ratio r (width over height) fits the tier under both readings. */
export const fitsShape = (tier: string, ratio: number) =>
	fitsLabelFrame(frameAt(tier, ratio)) && fitsLabelFrame(areaFrame(tier, ratio));

/**
 * The widest ratio whose area-reading frame fits: under that reading only frames whose edges are
 * already multiples of 16 fit, so it is the widest such pair of edges with the tier's area.
 */
export function widestAreaRatio(tier: string) {
	const n = shortEdge(tier) ?? Number.NaN;
	const area = (16 / 9) * n * n;
	let widest = 0;
	for (let height = 16; height * height <= area; height += 16) {
		const width = area / height;
		if (Number.isInteger(width) && width % 16 === 0 && fitsLabelFrame({ width, height }))
			widest = Math.max(widest, width / height);
	}
	return widest;
}
