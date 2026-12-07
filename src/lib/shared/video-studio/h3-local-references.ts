import type { QueueKey } from "../media-catalog/queue-row";

export const h3LocalReferenceKey = {
	provider: "poyo",
	model: "h3-max",
	route: "POST /api/generate/submit",
	operation: "reference-to-video",
} as const satisfies QueueKey;

export const isH3LocalReference = (key: Partial<Record<keyof QueueKey, unknown>>) =>
	key.provider === h3LocalReferenceKey.provider &&
	key.model === h3LocalReferenceKey.model &&
	key.route === h3LocalReferenceKey.route &&
	key.operation === h3LocalReferenceKey.operation;
export const h3ReferenceLimit = 9;

export const h3ReferenceFileLimits =
	"Siluet prepares still SDR JPEG or PNG files up to 16 MiB. Each prepared file can be up to 10,000,000 bytes (10 MB).";

export const h3LocalReferenceRisk =
	"I accept that Poyo.ai may charge for this generation and Gallery may be unable to save the result if it exceeds its limits.";

export const h3CombinedMediaMessage =
	"Use only image references for this request. Remove any video, audio or keyframe inputs.";
