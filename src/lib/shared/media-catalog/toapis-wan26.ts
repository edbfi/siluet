export function isWan26Frame(
	key: Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "wan2.6" &&
		key.operation === "first-frame-to-video"
	);
}
