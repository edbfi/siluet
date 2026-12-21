import type { PricedKey } from "../media-catalog/queue-row";
import { kling21StartTier } from "./kling21";
import { klingStandardPairTier } from "./kling30-pair";
import { klingTurboStartTier } from "./kling30-turbo";

// These frame requests rely on a fixed tier, with no resolution field on the wire.
export const klingStandardFrameTier = (key: PricedKey) =>
	kling21StartTier(key) ?? klingStandardPairTier(key) ?? klingTurboStartTier(key);
