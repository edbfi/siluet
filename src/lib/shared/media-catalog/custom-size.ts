import { grouped } from "../text";
// Custom `WIDTHxHEIGHT` sizes on derived image rows: the documented range a reviewed size rule
// quotes, checked the same way by the rule (deriver and server) and the composer (browser), and
// the matcher a combination uses to name custom sizes. Siluet sends canonical `WxH` only: digits
// without a leading zero, a lowercase `x`, no spaces.

/** A documented custom-size range. Every bound is inclusive; an absent bound is not documented. */
export type CustomRange = {
	/** Both sides divisible by this. */
	readonly multipleOf?: number;
	readonly minSide?: number;
	readonly maxSide?: number;
	readonly minPixels?: number;
	readonly maxPixels?: number;
	/** The long edge over the short edge, at most this. */
	readonly maxAspect?: number;
};

/** A combination's custom-size matcher: any canonical `WxH`, optionally narrowed. */
export type CustomSizeMatch = {
	readonly custom: true;
	/** Only sizes with more than this many pixels. */
	readonly pixelsAbove?: number;
	/** Only sizes whose long edge is not this. */
	readonly longEdgeNot?: number;
	/** Only sizes whose long edge is above this. */
	readonly longEdgeAbove?: number;
	/** Only sizes whose long edge is at most this. */
	readonly longEdgeAtMost?: number;
};

/** The width and height of a canonical `WxH`, or null for anything else. */
export function canonicalSize(value: unknown) {
	if (typeof value !== "string") return null;
	const match = /^([1-9]\d{0,5})x([1-9]\d{0,5})$/.exec(value);
	return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/** Why a value is not a custom size within the range, or null when it is. */
export function customSizeError(range: CustomRange, value: unknown) {
	const size = canonicalSize(value);
	if (!size) return "is not a canonical WIDTHxHEIGHT";
	const { width, height } = size;
	const [long, short] = [Math.max(width, height), Math.min(width, height)];
	const pixels = width * height;
	if (range.multipleOf && (width % range.multipleOf || height % range.multipleOf))
		return `has a side not divisible by ${range.multipleOf}`;
	if (range.minSide !== undefined && short < range.minSide)
		return `has a side under ${range.minSide} pixels`;
	if (range.maxSide !== undefined && long > range.maxSide)
		return `has a side over ${range.maxSide} pixels`;
	if (range.maxAspect !== undefined && long > range.maxAspect * short)
		return `has an aspect ratio over ${range.maxAspect}:1`;
	if (range.minPixels !== undefined && pixels < range.minPixels)
		return `has fewer than ${grouped(range.minPixels)} pixels`;
	if (range.maxPixels !== undefined && pixels > range.maxPixels)
		return `has more than ${grouped(range.maxPixels)} pixels`;
	return null;
}

/** A typed `W:H` ratio's limits: whole components up to `maxComponent`, at most `maxAspect`:1. */
export type RatioRange = { readonly maxComponent: number; readonly maxAspect: number };

/** Why a value is not a typed ratio within the range, or null when it is one (ToAPIs H3). */
export function typedRatioError(range: RatioRange, value: unknown) {
	const match = typeof value === "string" ? /^([1-9]\d*):([1-9]\d*)$/.exec(value) : null;
	if (!match) return "is not a W:H ratio of whole numbers from 1";
	const [width, height] = [Number(match[1]), Number(match[2])];
	if (width > range.maxComponent || height > range.maxComponent)
		return `has a component over ${range.maxComponent}`;
	if (Math.max(width, height) > range.maxAspect * Math.min(width, height))
		return `is wider than ${range.maxAspect}:1`;
	return null;
}

/** The most pixels a range allows, or null when it documents no bound. */
export function rangePixels(range: CustomRange) {
	const sides = range.maxSide !== undefined ? range.maxSide * range.maxSide : Infinity;
	const most = Math.min(range.maxPixels ?? Infinity, sides);
	return Number.isFinite(most) ? most : null;
}

export const isCustomSizeMatch = (value: unknown): value is CustomSizeMatch =>
	!!value &&
	typeof value === "object" &&
	!Array.isArray(value) &&
	(value as { custom?: unknown }).custom === true;

/** Whether a value is a canonical `WxH` the matcher names. */
export function matchesCustomSize(match: CustomSizeMatch, value: unknown) {
	const size = canonicalSize(value);
	if (!size) return false;
	const long = Math.max(size.width, size.height);
	if (match.pixelsAbove !== undefined && size.width * size.height <= match.pixelsAbove)
		return false;
	if (match.longEdgeNot !== undefined && long === match.longEdgeNot) return false;
	if (match.longEdgeAbove !== undefined && long <= match.longEdgeAbove) return false;
	if (match.longEdgeAtMost !== undefined && long > match.longEdgeAtMost) return false;
	return true;
}
