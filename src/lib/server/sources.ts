import type { Driver } from "../core/driver";
import type { MediaSource } from "./media/media";

/** The providers this studio can use. */
export const drivers: readonly Driver[] = [];

/** The files this studio has saved. */
export const media: MediaSource = { list: async () => [], open: async () => null };
