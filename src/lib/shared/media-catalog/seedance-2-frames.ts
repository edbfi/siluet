import { isFrameOperation } from "./frame-roles";

export const seedance2FrameModels = ["seedance-2", "seedance-2-fast"] as const;
export const isSeedance2FrameModel = (model: unknown) =>
	seedance2FrameModels.some((id) => id === model);

/** The separate count decision covers public frames only, even on the same route. */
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
