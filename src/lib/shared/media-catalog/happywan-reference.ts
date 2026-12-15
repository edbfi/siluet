/** Only these exact ToAPIs keys offer ordered images with optional reference audio. */
export function isToapisHappyWanReference(key: {
	provider?: unknown;
	model?: unknown;
	route?: unknown;
	operation?: unknown;
}) {
	return (
		key.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		(key.model === "happywan" || key.model === "happywan-prime") &&
		key.operation === "multimodal-reference-to-video"
	);
}

export const happyWanReferenceLimit = 50;
