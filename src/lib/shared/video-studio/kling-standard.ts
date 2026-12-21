import type { PricedKey } from "../media-catalog/queue-row";
import { kling21StartTier } from "./kling21";
import { klingO3StartTier, klingStandardPairTier } from "./kling30-pair";
import { klingTurboStartTier } from "./kling30-turbo";

// These frame requests rely on a fixed tier, with no resolution field on the wire.
export const klingStandardFrameTier = (key: PricedKey) =>
	kling21StartTier(key) ??
	klingO3StartTier(key) ??
	klingStandardPairTier(key) ??
	klingTurboStartTier(key);
