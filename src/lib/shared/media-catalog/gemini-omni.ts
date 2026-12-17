export const isGeminiOmniModel = (model: unknown) =>
	model === "gemini-omni-flash-preview-official" ||
	model === "gemini-omni-1.1-flash-preview-official";

export function isGeminiOmniFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		isGeminiOmniModel(key.model) &&
		key.route === "POST /v1/videos/generations" &&
		key.operation === "first-frame-to-video"
	);
}
