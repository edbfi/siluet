import type { FrameBound } from "./evidence";

// Poyo.ai's manual (36–54) and model page (52–60) say Auto lets the model
// choose. Infer the available sizes from BytePlus (516–564), 2.5 series column.
// At 720p the widest frame and the largest area come from different ratios.
export const flashModel = "seedance-2.5-flash";
export const flashGrid = {
	url: "https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md",
	sha256: "ce326d09e8ea55343bd08bdca15bb1ec3f3fc2d66d749921de0cb9ea28df9281",
	accessedAt: "2026-12-22",
	quote:
		"Supports specifying an available aspect ratio or allowing the model to select one based on the prompt",
};
export const flashTextBounds: readonly FrameBound[] = [
	{ tier: "480p", edge: 992, area: 992 * 432 },
	{ tier: "720p", edge: 1470, area: 1112 * 834 },
].map((limits) => ({
	...limits,
	model: flashModel,
	operations: ["text-to-video"],
	ratios: ["auto"],
	sources: [flashGrid],
}));

// Same BytePlus column as Flash. Apply only to the independently measured C2 Auto row.
export const c2TextBounds = flashTextBounds.map((bound) => ({ ...bound, model: "seedance-2.5" }));
