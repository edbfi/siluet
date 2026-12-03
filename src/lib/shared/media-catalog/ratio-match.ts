// How the output ratio follows the input image (G15): the shape an offered value names, the
// offered value closest to an input's shape, and the source of a shape field's value. Pure: the
// image and video composers pass their own filter, so this module reads neither of them.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** An input image's oriented size in pixels. */
export type Shape = { readonly width: number; readonly height: number };

const preset = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)(?: HD)?$/;
const pixels = /^([1-9]\d*)x([1-9]\d*)$/;

/**
 * The width-to-height ratio an offered value names: `p:q`, `p:q HD` or a canonical `WxH`. Null
 * for everything else, so a tier (`2K`), `auto` and `adaptive` are never candidates.
 */
export function shapeOf(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const named = preset.exec(value) ?? pixels.exec(value);
	if (!named) return null;
	const [width, height] = [Number(named[1]), Number(named[2])];
	return width > 0 && height > 0 ? width / height : null;
}

/**
 * Whether two log-ratio distances are equal: within `1e-9 × max(1, a, b)`. The same rule ranks
 * G16's tiers and G15's matches, so the two cannot drift. Unequal infinite distances never tie.
 */
export function sameDistance(a: number, b: number) {
	if (a === b) return true;
	if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
	return Math.abs(a - b) <= 1e-9 * Math.max(1, a, b);
}

/** The shape's ratio, or null when it is unknown, zero or not a finite size. */
export function knownRatio(shape: Shape | null | undefined) {
	if (!shape) return null;
	const { width, height } = shape;
	return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
		? width / height
		: null;
}

const orientation = (ratio: number) => Math.sign(Math.log(ratio));

/**
 * The candidate closest in ratio to the shape, by `|ln(w/h) − ln(p/q)|`, among those that name a
 * shape and pass the caller's filter. A tie goes to the value with the input's orientation, then
 * to the preselect, then to schema order. The preselect when the shape is unknown; undefined when
 * no candidate passes.
 */
export function closestValue(
	candidates: readonly Json[],
	shape: Shape | null | undefined,
	preselect: Json | undefined,
	passes: (value: Json) => boolean,
): Json | undefined {
	const target = knownRatio(shape);
	if (target === null) return preselect;
	let best: { value: Json; gap: number; same: boolean; preselected: boolean } | undefined;
	for (const value of candidates) {
		const ratio = shapeOf(value);
		if (ratio === null || !passes(value)) continue;
		const next = {
			value,
			gap: Math.abs(Math.log(target / ratio)),
			same: orientation(ratio) === orientation(target),
			preselected: value === preselect,
		};
		if (
			!best ||
			(sameDistance(next.gap, best.gap)
				? (next.same && !best.same) ||
					(next.same === best.same && next.preselected && !best.preselected)
				: next.gap < best.gap)
		)
			best = next;
	}
	return best?.value;
}

/**
 * Where a shape field's value came from: the row's preselect, the matcher, or the creator, whose
 * choice Siluet never overrides.
 */
export type RatioSource = "default" | "matched" | "chosen";

/**
 * What happened to a shape field: a known shape was matched, the creator picked a value or
 * pressed Match, the input became unknown in a way that returns the preselect, or the model or
 * operation changed.
 */
export type RatioEvent = "shape" | "pick" | "match" | "revert" | "reset";

/** The field's source after an event. */
export function nextSource(source: RatioSource, event: RatioEvent): RatioSource {
	switch (event) {
		case "pick":
			return "chosen";
		case "match":
			return "matched";
		case "reset":
			return "default";
		case "shape":
			return source === "chosen" ? source : "matched";
		case "revert":
			return source === "chosen" ? source : "default";
	}
}

/**
 * What reference 1 or the starting frame is now: nothing, a link, or a local file (by identity)
 * with its staged shape, if any, and whether its copy failed.
 */
export type RatioInput =
	| { readonly kind: "empty" }
	| { readonly kind: "link" }
	| {
			readonly kind: "file";
			readonly file: unknown;
			readonly shape: Shape | null;
			readonly failed: boolean;
	  };

/**
 * What a change of input does to a field that is not `chosen`: match a known shape, keep the value
 * while the same file is unavailable or a new one stages, or return to the preselect when the
 * input is removed, becomes a link, or a new file fails to stage. `last` is the file last matched.
 */
export function inputStep(input: RatioInput, last: unknown): "match" | "keep" | "revert" {
	if (input.kind !== "file") return "revert";
	if (input.shape && knownRatio(input.shape) !== null) return "match";
	return input.failed && input.file !== last ? "revert" : "keep";
}

/** Which input sets the shape, as the composer names it. */
export type RatioRole = "reference 1" | "the starting frame";

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
// As G8c's checked-frame statement writes a size: "3000 × 2000".
const size = ({ width, height }: Shape) => `${width} × ${height}`;
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** The shape in pixels, with its ratio in lowest terms where both terms stay small. */
export function shapeLabel(shape: Shape) {
	const divisor = gcd(shape.width, shape.height);
	const [w, h] = [shape.width / divisor, shape.height / divisor];
	return w <= 64 && h <= 64 ? `${size(shape)} (${w}:${h})` : size(shape);
}

/**
 * The status a match announces: "Aspect ratio 3:2, the closest this model offers to reference 1
 * (3000 × 2000).", or the follow value: "Size auto, which follows reference 1."
 */
export function matchAnnouncement(
	label: string,
	value: Json | undefined,
	role: RatioRole,
	shape: Shape,
	follows = false,
) {
	if (value === undefined) return `${sentence(label)} left out: the model default follows ${role}.`;
	return follows
		? `${sentence(label)} ${String(value)}, which follows ${role}.`
		: `${sentence(label)} ${String(value)}, the closest this model offers to ${role} (${size(shape)}).`;
}

/**
 * Why a chosen value stays: "You chose 16:9. Reference 1 is 3000 × 2000 (3:2)." A field left out
 * is the model default; Custom's empty size, still to be typed, is a custom size.
 */
export function chosenNotice(value: Json | undefined, role: RatioRole, shape: Shape) {
	const chosen =
		value === undefined ? "Model default" : value === "" ? "a custom size" : String(value);
	return `You chose ${chosen}. ${sentence(role)} is ${shapeLabel(shape)}.`;
}

/**
 * The Match button's name: the closest offered value, or a follow value with what it follows
 * ("Use auto, which follows reference 1"; "Use Model default, …" where the field is left out).
 */
export function matchButtonLabel(
	value: Json | undefined,
	follows: boolean,
	role: RatioRole,
	shape: Shape,
) {
	const named = value === undefined ? "Model default" : String(value);
	return follows
		? `Use ${named}, which follows ${role}`
		: `Use ${named}, closest to ${size(shape)}`;
}

/** The status line on a closest-ratio row whose input is a link, by role and the field's label. */
export function linkShapeLine(role: RatioRole, label: string) {
	return `Siluet does not open links, so it cannot match ${role === "reference 1" ? "reference 1's" : "the starting frame's"} shape. Choose the ${label} yourself.`;
}
