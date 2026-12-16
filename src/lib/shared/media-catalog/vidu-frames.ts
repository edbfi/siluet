import { isFrameOperation } from "./frame-roles";

export const viduModels = ["viduq3-pro", "viduq3-turbo"] as const;
export const isViduModel = (model: unknown): model is (typeof viduModels)[number] =>
	viduModels.some((id) => id === model);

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

export const viduMovement = ["auto", "small", "medium", "large"] as const;

export const viduAudioTypes = ["all", "speech_only", "sound-effect_only"] as const;

// Decode only the documented wire object. Empty metadata is never emitted.
export function viduMetadataOptions(metadata: unknown, audio: unknown) {
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
	const entries = Object.entries(metadata);
	if (!entries.length) return null;
	const options: Record<string, string> = {};
	for (const [key, value] of entries) {
		if (
			key === "movement_amplitude" &&
			typeof value === "string" &&
			viduMovement.some((choice) => choice === value)
		)
			options["metadata.movement_amplitude"] = value;
		else if (
			key === "audio_type" &&
			audio === true &&
			typeof value === "string" &&
			viduAudioTypes.some((choice) => choice === value)
		)
			options["metadata.audio_type"] = value;
		else return null;
	}
	return options;
}
