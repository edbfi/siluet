import { isFrameOperation } from "../media-catalog/frame-roles";

/** These Wan guides do not specify a fallback route or an image_with_roles byte limit. */
export function toapisWanFrame(key: { provider: string; model: string; operation: string | null }) {
	return (
		key.provider === "toapis" &&
		["wan3.0-video", "wan3.0-video-prime", "happywan", "happywan-prime"].includes(key.model) &&
		key.operation !== null &&
		isFrameOperation(key.operation)
	);
}
