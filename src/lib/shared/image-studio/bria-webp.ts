import type { QueueKey } from "../media-catalog/queue-row";

export const localWebpClass = "local WebP";

export const briaWebpKey = {
	provider: "poyo",
	model: "bria-rmbg-3.0",
	route: "POST /api/generate/submit",
	operation: "image-background-removal",
} as const satisfies QueueKey;

export const isBriaWebpKey = (key: Readonly<Record<keyof QueueKey, string>>) =>
	key.provider === briaWebpKey.provider &&
	key.model === briaWebpKey.model &&
	key.route === briaWebpKey.route &&
	key.operation === briaWebpKey.operation;
