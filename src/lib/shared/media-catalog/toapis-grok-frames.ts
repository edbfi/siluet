import { isFrameOperation } from "./frame-roles";
import { isToapisVideoGeneration } from "./queue-row";

type Key =
	Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined;

function isGrokVideo(key: Key) {
	return isToapisVideoGeneration(key) && key.model === "grok-video-1.5";
}

export function isGrokFrame(key: Key) {
	return isGrokVideo(key) && typeof key?.operation === "string" && isFrameOperation(key.operation);
}

export function isGrokReference(key: Key) {
	return isGrokVideo(key) && key?.operation === "image-reference-to-video";
}

export function isGrokMedia(key: Key) {
	return isGrokFrame(key) || isGrokReference(key);
}

export const grokReferenceLimit = 7;
