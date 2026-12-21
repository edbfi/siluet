type Key =
	Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined;
export const flashReferenceLimit = 10;

function isFlash(key: Key) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "kling-4.0-flash"
	);
}

export function isKlingFlashFrame(key: Key) {
	return isFlash(key) && key?.operation === "first-frame-to-video";
}

export function isKlingFlashReference(key: Key) {
	return isFlash(key) && key?.operation === "image-reference-to-video";
}

export function isKlingFlashMedia(key: Key) {
	return isKlingFlashFrame(key) || isKlingFlashReference(key);
}

// Only Flash references prohibit duplicate media. Keep the original links for Queue.
export function flashLinkIdentity(url: URL) {
	url.hash = "";
	url.hostname = url.hostname.replace(/\.$/, "");
	if (url.protocol === "http:") url.protocol = "https:";
	return url.href;
}
