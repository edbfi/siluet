import { isFrameOperation } from "./frame-roles";

export const seedance2FrameModels = ["seedance-2", "seedance-2-fast"] as const;
export const isSeedance2FrameModel = (model: unknown) =>
	seedance2FrameModels.some((id) => id === model);

/** Keep the two text count decisions separate from the four public frame decisions. */
export function isSeedance2Frame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		isSeedance2FrameModel(key.model) &&
		key.route === "POST /v1/videos/generations" &&
		typeof key.operation === "string" &&
		isFrameOperation(key.operation)
	);
}

export function isSeedance2Text(key: Parameters<typeof isSeedance2Frame>[0]) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.operation === "text-to-video" &&
		isSeedance2FrameModel(key.model)
	);
}

export const standardHdRatios = ["16:9", "1:1", "9:16"] as const;
export const seedance2Ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export function seedance2TextSize(model: string, resolution: unknown, ratio: unknown) {
	return (
		isSeedance2FrameModel(model) &&
		(seedance2Ratios.some((r) => r === ratio) ||
			(model === "seedance-2-fast" && ratio === "adaptive")) &&
		(resolution === "720p" ||
			resolution === "480p" ||
			(resolution === "1080p" &&
				model === "seedance-2" &&
				standardHdRatios.some((r) => r === ratio)))
	);
}
