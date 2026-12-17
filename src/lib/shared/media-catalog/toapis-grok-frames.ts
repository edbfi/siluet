type Key =
	Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined;

function isGrokVideo(key: Key) {
	return (
		key?.provider === "toapis" &&
		key.model === "grok-video-1.5" &&
		key.route === "POST /v1/videos/generations"
	);
}

export function isGrokFrame(key: Key) {
	return (
		isGrokVideo(key) &&
		(key?.operation === "first-frame-to-video" ||
			key?.operation === "first-and-last-frame-to-video")
	);
}

export function isGrokReference(key: Key) {
	return isGrokVideo(key) && key?.operation === "image-reference-to-video";
}

export function isGrokMedia(key: Key) {
	return isGrokFrame(key) || isGrokReference(key);
}

export const grokReferenceLimit = 7;
