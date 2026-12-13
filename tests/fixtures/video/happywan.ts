import type { ClipShape } from "./text-frame-mp4";

/** Ordinary AVC only. Pass a shape to writeTextFrameClip for a 64 MiB Gallery fixture. */
export const happyWanClips = {
	"16:9": { width: 1920, height: 1080, seconds: 45, fps: 24 },
	"1:1": { width: 1440, height: 1440, seconds: 45, fps: 24 },
	"9:16": { width: 1080, height: 1920, seconds: 45, fps: 24 },
	control: { width: 1920, height: 1080, seconds: 46, fps: 60 },
} as const satisfies Record<string, ClipShape>;
