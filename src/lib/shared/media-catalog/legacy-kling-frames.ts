import { isToapisVideoGeneration } from "./queue-row";

// ToAPIs G11b. v2.6 generates a 1080p clip for a pair or audio (14, 57, 116, 152).
// v3 permits both roles in ordinary generation (82–107, 204). Turbo accepts only start (50–54).
const start = "first-frame-to-video";
export const klingFrameKeys = [
	["kling-v2-6", start],
	["kling-v3", start],
	["kling-v3", "first-and-last-frame-to-video"],
	["kling-3.0-turbo", start],
] as const;
export const klingFrameRoute = "POST /v1/videos/generations";

// Job rows omit the route.
export function isLegacyKlingFrameJob(
	job: Partial<Record<"provider" | "model" | "operation", unknown>>,
) {
	return (
		job.provider === "toapis" &&
		klingFrameKeys.some(([model, operation]) => job.model === model && job.operation === operation)
	);
}

// Stored jobs keep their result rules even if a re-pin withdraws a frame operation.
export function isLegacyKlingFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return key?.route === klingFrameRoute && isLegacyKlingFrameJob(key);
}

// Omni frames use a separate marker contract. Only its text row shares this amendment.
export function isKlingNegativePrompt(key: {
	provider: string;
	model: string;
	route?: string;
	operation?: string;
}) {
	if (!isToapisVideoGeneration(key)) return false;
	if (key.operation === "text-to-video")
		return key.model === "kling-v2-6" || key.model === "kling-v3" || key.model === "kling-v3-omni";
	return key.model !== "kling-3.0-turbo" && isLegacyKlingFrameJob(key);
}
