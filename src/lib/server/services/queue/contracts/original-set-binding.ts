import type { ImageJob } from "../../../db/image-job-store";

// Match the delivery family independently of the stored contract. This
// marker selects the result window, but only a verified seal permits Save.
export const originalSetPrefix = "original-set-v1:";
export const hasSetBinding = (job: ImageJob & { binding?: string }) =>
	!!job.binding?.startsWith(originalSetPrefix);
