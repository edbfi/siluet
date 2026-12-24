import type { FrameBound } from "./evidence";
import { flashGrid } from "./flash-text";

// Poyo.ai lists Auto beside six ratios and does not explain it. Siluet infers the
// maker's adaptive mode. BytePlus (516–564, 2.0 series column) gives one size per
// ratio at each tier. At 720p the widest frame and the largest area come from
// different ratios.
export const seedance2AutoModels = ["seedance-2-fast", "seedance-2-mini"];
const textBounds = (model: string): FrameBound[] =>
	[
		{ tier: "480p", edge: 992, area: 992 * 432 },
		{ tier: "720p", edge: 1470, area: 1112 * 834 },
	].map((limits) => ({
		...limits,
		model,
		operations: ["text-to-video"],
		ratios: ["auto"],
		sources: [flashGrid],
	}));

export const seedance2TextBounds: readonly FrameBound[] = seedance2AutoModels.flatMap(textBounds);
// Standard has a separately calibrated fixed fallback when Auto evidence is unavailable.
export const standardTextBounds: readonly FrameBound[] = textBounds("seedance-2");
