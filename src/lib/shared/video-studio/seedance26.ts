import type { PricedKey } from "../media-catalog/queue-row";
import { isPoyoVideoModel } from "./poyo-video";

export const seedance26Model = "seedance-2.6";

export function isSeedance26Text(key: PricedKey) {
	return key.operation === "text-to-video" && isPoyoVideoModel(key, seedance26Model);
}
