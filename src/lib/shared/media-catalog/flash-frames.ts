import { isFrameOperation } from "./frame-roles";

/** Only Flash generation uses these public frame rules. Edit and extension share its model ID. */
export function isFlashFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.model === "seedance-2-5-flash" &&
		key.route === "POST /v1/videos/generations" &&
		typeof key.operation === "string" &&
		isFrameOperation(key.operation)
	);
}
