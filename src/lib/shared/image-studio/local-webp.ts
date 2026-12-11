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

export const qwenWebpKey = {
	provider: "toapis",
	model: "qwen-image-3.0",
	route: "POST /v1/images/generations",
	operation: "reference-image-edit",
} as const satisfies QueueKey;

export const isQwenWebpKey = (key: Readonly<Record<keyof QueueKey, string>>) =>
	key.provider === qwenWebpKey.provider &&
	key.model === qwenWebpKey.model &&
	key.route === qwenWebpKey.route &&
	key.operation === qwenWebpKey.operation;

// Enable after the M6 spec (#203) lands and this implementation passes hosted preparation and
// Gallery contention in both modes on Linux x64, Linux arm64 and macOS arm64, plus the built-app
// Chromium and Firefox journeys.
export const qwenWebpQualified: boolean = false;

export const qwenWebpProfile = "qwen-webp-v1";
export const qwenWebpProfileHeader = "x-siluet-image-profile";
export const qwenWebpMinSide = 384;
export const qwenWebpMaxSide = 3072;
export const withinQwenWebpDimensions = ({ width, height }: { width: number; height: number }) =>
	Number.isInteger(width) &&
	Number.isInteger(height) &&
	width >= qwenWebpMinSide &&
	width <= qwenWebpMaxSide &&
	height >= qwenWebpMinSide &&
	height <= qwenWebpMaxSide;
