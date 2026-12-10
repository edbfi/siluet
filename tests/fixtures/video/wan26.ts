import { readFileSync } from "node:fs";
import { join } from "node:path";

// Synthetic 1920 × 1080, 2 s, 24 fps H.264/AAC at D6's ordinary edge and area limits.
// Authored with FFmpeg using color (0x203040), a drawn square and a 48 kHz sine source.
// Baseline yuv420p, BT.709, limited range, AAC-LC and faststart. No provider clip is used.
export const wan26LimitClip = () => readFileSync(join(import.meta.dir, "wan26-1080.mp4"));
