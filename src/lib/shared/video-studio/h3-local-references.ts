import type { QueueKey } from "../media-catalog/queue-row";
import { isPoyoVideoModel } from "./poyo-video";

const model = "h3-max";
export const h3LocalReferenceKey = {
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "reference-to-video",
} as const satisfies QueueKey;

export const isH3LocalReference = (key: Partial<Record<keyof QueueKey, unknown>>) =>
	isPoyoVideoModel(key, model) && key.operation === "reference-to-video";
/** The most references ever issued with a local file. The row holds today's limit, so never lower this. */
export const h3ReferenceLimit = 9;

export const h3ReferenceFileLimits =
	"Siluet prepares still SDR JPEG or PNG files up to 16 MiB. Each prepared file can be up to 10,000,000 bytes (10 MB).";

export const h3LocalReferenceRisk =
	"I accept that Poyo.ai may charge for this generation and Gallery may be unable to save the result if it exceeds its limits.";

export const h3CombinedMediaMessage =
	"Use only image references for this request. Remove any video, audio or keyframe inputs.";
