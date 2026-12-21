import { seedance26Model as standard26 } from "../../../../../shared/video-studio/seedance26";
import type { FrameBound, StatedFrame } from "./evidence";
import { flashGrid } from "./flash-text";

export { standard26 };
export const standardManual = {
	url: "https://docs.poyo.ai/api-manual/video-series/seedance-2-6.md",
	sha256: "13bca728aa44f1c5dfb2ccc7e72d4aaad631d0efe2ef13d928fcee6aa4242c7b",
};

// BytePlus groups 2.6 and 2.5 in the first column (543–556). Only
// the 720p rows apply here. 1080p and 4K use 10-bit HEVC (504).
export const standardFrames: readonly StatedFrame[] = (
	[
		["16:9", 1280, 720],
		["4:3", 1112, 834],
		["1:1", 960, 960],
		["3:4", 834, 1112],
		["9:16", 720, 1280],
		["21:9", 1470, 630],
	] as const
).map(([ratio, width, height]) => ({
	models: [standard26],
	operations: ["text-to-video"],
	tier: "720p",
	ratio,
	width,
	height,
	sources: [{ ...flashGrid, quote: `${width}×${height}` }],
}));

// The longest edge and largest area come from different frames.
export const standardAuto: FrameBound = {
	model: standard26,
	operations: ["text-to-video"],
	tier: "720p",
	ratios: ["auto"],
	edge: 1470,
	area: 1112 * 834,
	sources: [flashGrid],
};
