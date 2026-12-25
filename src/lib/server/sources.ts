import type { MediaSource } from "./media/media";

/** The providers this studio can use. */
export { drivers } from "../providers";

/** The files this studio has saved. */
export const media: MediaSource = { list: async () => [], open: async () => null };
