import { maxLocalGifBytes } from "../media-staging/limits";
import { isBriaWebpKey } from "./local-webp";

// Issue the profile only after hosted resource measurements and both built-app journeys pass.
// The isolated browser fixture build can exercise the exact path before issuance.
export const briaGifQualified: boolean = false;
export const localGifClass = "local GIF";
export const singleFrameGifProfile = "single-frame-gif-v1";

export const offersBriaGif = (key: Parameters<typeof isBriaWebpKey>[0]) =>
	briaGifQualified && isBriaWebpKey(key);

/** GIF qualification applies only to the single Bria input slot. */
export function allowsBriaGif(
	key: Parameters<typeof isBriaWebpKey>[0],
	bytes: number,
	slotCount: number,
) {
	return offersBriaGif(key) && slotCount === 1 && bytes <= maxLocalGifBytes;
}
