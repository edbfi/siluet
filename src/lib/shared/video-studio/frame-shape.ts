// The shape bound of an input-following frame operation's tier (catalog engine spec,
// "Input-following frames"): Poyo.ai states no image-mode frame size, so Siluet offers an `Np` tier
// only when its starting-frame range reaches 5:2. The tier N is the short edge, and
// each edge rounds up to 16 px: the frame at ratio r ≥ 1 is (roundUp16(r × roundUp16(N)),
// roundUp16(N)), transposed for r < 1. The area reading, (16/9)·N² at the frame's shape,
// caps it and binds only at 1080p; `areaFrame`, `fitsShape` and
// `widestAreaRatio` keep its tests' evidence for holding 1080p. G8 reads `statedShape` and
// `frameAt`. G8c checks a local starting frame against the stated shape as exact integers
// (`frameShapeFits`), at the tier `frameTier` reads, before any upload.
import { type Frame, fitsLabelFrame } from "./frame-limits";

/** Rounds a length up to the next multiple of 16 px. */
export const roundUp16 = (length: number) => Math.ceil(length / 16 - 1e-9) * 16;

/** A tier's stated shape: the widest starting-frame ratio Siluet accepts, and how Review words it. */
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

/**
 * A tier's stated shape as exact integers, long:short (G8c): 360p 5:1, 480p 4:1, 540p 7:2,
 * 720p 8:3, 768p 5:2. `shapeTiers` holds the same bounds as ratios.
 */
const exactShapes: Readonly<Record<string, readonly [number, number]>> = {
	"360p": [5, 1],
	"480p": [4, 1],
	"540p": [7, 2],
	"720p": [8, 3],
	"768p": [5, 2],
};

/**
 * Whether a local starting frame `width × height` fits the tier's stated shape `p:q`, in either
 * orientation: `max(w,h)·q ≤ p·min(w,h)`, in integers. A tier without one never fits.
 */
export function frameShapeFits(
	tier: string,
	width: number,
	height: number,
	shape = exactShapes[tier.toLowerCase()],
) {
	if (!shape || !(width > 0) || !(height > 0)) return false;
	const [p, q] = shape;
	return Math.max(width, height) * q <= p * Math.min(width, height);
}

/**
 * The `Np` tier a frame request is sent at, lowercased: the body's `resolution`, else the row's
 * fixed one, read case-insensitively; null when neither names one.
 */
export function frameTier(
	input: Readonly<Record<string, unknown>>,
	fixed?: Readonly<Record<string, unknown>>,
) {
	const value = input.resolution ?? fixed?.resolution;
	return typeof value === "string" && /^\d+p$/i.test(value) ? value.toLowerCase() : null;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * A frame's ratio as Review words it: long:short for landscape, short:long for portrait, reduced
 * when both terms are at most 20, otherwise long ÷ short rounded up to two decimals, so a frame
 * past a bound never prints as the bound.
 */
export function frameRatio(width: number, height: number) {
	const long = Math.max(width, height);
	const short = Math.min(width, height);
	const divisor = gcd(long, short);
	const [a, b] = [long / divisor, short / divisor];
	const term =
		a <= 20 && b <= 20 ? null : String(Math.ceil(Math.round((long / short) * 1e6) / 1e4) / 100);
	const [l, s] = term ? [term, "1"] : [String(a), String(b)];
	return width >= height ? `${l}:${s}` : `${s}:${l}`;
}

const span = ([p, q]: readonly [number, number]) => `${q}:${p} to ${p}:${q}`;

/**
 * Why a local starting frame cannot queue at this tier: its size and ratio, and the offered tiers
 * (in the row's order) it fits. It never suggests a link (G8c).
 */
export function frameShapeRefusal(
	tier: string,
	width: number,
	height: number,
	offered: readonly string[],
	providerLimit?: readonly [number, number],
	role: "starting" | "ending" = "starting",
) {
	const [p, q] = providerLimit ?? exactShapes[tier.toLowerCase()] ?? [0, 0];
	const named = role === "starting" ? "a starting" : "an ending";
	const frame = `This frame is ${width} × ${height} (${frameRatio(width, height)}).`;
	if (providerLimit)
		return `At ${tier} this model requires ${named} frame between ${q}:${p} and ${p}:${q}. ${frame} Crop it to fit that range.`;
	const fitting = offered.filter(
		(other) => other.toLowerCase() !== tier.toLowerCase() && frameShapeFits(other, width, height),
	);
	const advice = fitting.length
		? `Crop it or choose ${fitting
				.map((other) => `${other} (${span(exactShapes[other.toLowerCase()])})`)
				.join(" or ")}.`
		: "Crop it to an allowed shape.";
	return `At ${tier} Siluet accepts ${named} frame between ${q}:${p} and ${p}:${q}. ${frame} ${advice}`;
}
