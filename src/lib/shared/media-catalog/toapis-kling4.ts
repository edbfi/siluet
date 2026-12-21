type Key =
	Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined;
export const kling4ReferenceLimit = 10;

export function isKling4Model(model: unknown): model is "kling-4.0" | "kling-4.0-flash" {
	return model === "kling-4.0" || model === "kling-4.0-flash";
}

function isGeneration(key: Key) {
	return key?.provider === "toapis" && key.route === "POST /v1/videos/generations";
}

export function isKlingFlashFrame(key: Key) {
	return (
		isGeneration(key) &&
		key?.model === "kling-4.0-flash" &&
		key.operation === "first-frame-to-video"
	);
}

export function isKling4Reference(key: Key) {
	return (
		isGeneration(key) && key?.operation === "image-reference-to-video" && isKling4Model(key.model)
	);
}

export function isKling4Media(key: Key) {
	return isKlingFlashFrame(key) || isKling4Reference(key);
}

// Both Kling 4.0 guides prohibit duplicate reference media. Keep the original links for Queue.
export function kling4LinkIdentity(url: URL) {
	url.hash = "";
	url.hostname = url.hostname.replace(/\.$/, "");
	if (url.protocol === "http:") url.protocol = "https:";
	return url.href;
}
