export function isKlingFlashFrame(
	key: Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "kling-4.0-flash" &&
		key.operation === "first-frame-to-video"
	);
}
