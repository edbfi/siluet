import { isToapisVideoGeneration } from "./queue-row";

/** Only these exact ToAPIs keys offer ordered images with optional reference audio. */
export function isToapisHappyWanReference(key: {
	provider?: unknown;
	model?: unknown;
	route?: unknown;
	operation?: unknown;
}) {
	return (
		isToapisVideoGeneration(key) &&
		(key.model === "happywan" || key.model === "happywan-prime") &&
		key.operation === "multimodal-reference-to-video"
	);
}

export const happyWanReferenceLimit = 50;
