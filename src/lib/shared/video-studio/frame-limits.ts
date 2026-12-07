// The frame a video row may be offered at until G14 raises Gallery's caps (D6): every label
// reading, nominal frame and bound must fit 1,920 px per edge and 2,073,600 px, inclusive. The
// server's `edgeLimit` and `areaLimit` (`services/video-media/limits.ts`) hold the same values,
// and a test ties them; G14 moves those constants here.

export const labelFrameLimits = { edge: 1920, area: 2_073_600 } as const;

/** Total MP4 bytes accepted by Gallery and stated in Review. */
export const videoByteLimit = 64 * 1024 * 1024;

export type Frame = { readonly width: number; readonly height: number };

/** Whether a frame fits `labelFrameLimits`, inclusive. */
export function fitsLabelFrame({ width, height }: Frame) {
	return (
		width > 0 &&
		height > 0 &&
		width <= labelFrameLimits.edge &&
		height <= labelFrameLimits.edge &&
		width * height <= labelFrameLimits.area
	);
}
