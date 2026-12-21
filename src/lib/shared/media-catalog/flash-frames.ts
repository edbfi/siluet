import { isFrameOperation } from "./frame-roles";
import { isToapisVideoGeneration } from "./queue-row";

/** Only Flash generation uses these public frame rules. Edit and extension share its model ID. */
export function isFlashFrame(
	key: Partial<Record<"provider" | "model" | "route" | "operation", unknown>> | null | undefined,
) {
	return (
		isToapisVideoGeneration(key) &&
		key.model === "seedance-2-5-flash" &&
		typeof key.operation === "string" &&
		isFrameOperation(key.operation)
	);
}
