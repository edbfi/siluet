export const nanoThinkingWire = "metadata.thinkingConfig";
export const nanoThinkingLevels = ["min", "medium", "high", "auto"] as const;

export const nanoStandardModel = "gemini-nano-banana-3";

/** The two ordinary requests covered by the Standard guide's delivery warning. */
export function nanoStandardOperation(key: {
	provider: string;
	model: string;
	route?: string;
	operation?: string;
}) {
	return (
		key.provider === "toapis" &&
		key.model === nanoStandardModel &&
		key.route === "POST /v1/images/generations" &&
		(key.operation === "text-to-image" || key.operation === "reference-image-edit")
	);
}
