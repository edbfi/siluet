import { maxLocalGifBytes } from "../media-staging/limits";
import { isBriaWebpKey } from "./local-webp";

export const localGifClass = "local GIF";
export const singleFrameGifProfile = "single-frame-gif-v1";

// M6 qualifies GIF for the same exact background-removal key as Bria's still WebP.
export const offersBriaGif = isBriaWebpKey;

/** GIF qualification applies only to the single Bria input slot. */
export function allowsBriaGif(
	key: Parameters<typeof isBriaWebpKey>[0],
	bytes: number,
	slotCount: number,
) {
	return offersBriaGif(key) && slotCount === 1 && bytes <= maxLocalGifBytes;
}
