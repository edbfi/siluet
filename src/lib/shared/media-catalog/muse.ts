// Preserve the two original keys for reading and replaying existing claims.
const operations = ["text-to-video", "image-reference-to-video"] as const;
const route = "POST /v1/videos/generations";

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

export function isToapisMuseImage(model: unknown): model is "muse-image" | "muse-image-2" {
	return model === "muse-image" || model === "muse-image-2";
}
