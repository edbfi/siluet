import type { ClipShape } from "./text-frame-mp4";

/** Synthetic extremes combine the independent edge and area limits. The control fits ordinary Save. */
export const seedanceProClips = {
	landscape: { width: 2176, height: 960, seconds: 11, fps: 60 },
	portrait: { width: 960, height: 2176, seconds: 11, fps: 60 },
	control: { width: 1440, height: 1440, seconds: 11, fps: 60 },
} as const satisfies Record<string, ClipShape>;
