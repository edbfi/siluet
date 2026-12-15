export const museCombinedMiB = 11;
export const operations = ["text-to-video", "image-reference-to-video"] as const;
export const route = "POST /v1/videos/generations";

export function isMuseKey(key: unknown) {
	return (
		!!key &&
		typeof key === "object" &&
		"provider" in key &&
		key.provider === "toapis" &&
		"model" in key &&
		key.model === "muse-video" &&
		"route" in key &&
		key.route === route &&
		"operation" in key &&
		operations.some((operation) => operation === key.operation)
	);
}
