import { isFrameOperation } from "./frame-roles";

export const viduModels = ["viduq3-pro", "viduq3-turbo"] as const;
export const isViduModel = (model: unknown) => viduModels.some((id) => id === model);

// Job history lacks a route. Keep delivery rules independent of current admission.
export function isViduFrameJob(job: Partial<Record<"provider" | "model" | "operation", unknown>>) {
	return (
		job.provider === "toapis" &&
		isViduModel(job.model) &&
		typeof job.operation === "string" &&
		isFrameOperation(job.operation)
	);
}

export function isViduFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return key?.route === "POST /v1/videos/generations" && isViduFrameJob(key);
}
