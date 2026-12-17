export function isGrokFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.model === "grok-video-1.5" &&
		key.route === "POST /v1/videos/generations" &&
		(key.operation === "first-frame-to-video" || key.operation === "first-and-last-frame-to-video")
	);
}
