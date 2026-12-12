import { isFrameOperation } from "../media-catalog/frame-roles";

/** Wan's frame guide declares neither a fallback route nor a per-image byte limit. */
export function toapisWanFrame(key: { provider: string; model: string; operation: string | null }) {
	return (
		key.provider === "toapis" &&
		(key.model === "wan3.0-video" || key.model === "wan3.0-video-prime") &&
		key.operation !== null &&
		isFrameOperation(key.operation)
	);
}
