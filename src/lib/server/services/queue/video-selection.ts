import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import { explicitFrame } from "../../../shared/video-studio/frame-geometry";

/** Only validated output fields from the actual request. A tier never implies a pixel size. */
export function videoSelection(operation: string, input?: Readonly<Record<string, unknown>>) {
	if (!input || (operation !== "text-to-video" && !isFrameOperation(operation))) return;
	// Wan 2.5 sends pixels in aspect_ratio. On ToAPIs, size can be pixels or a ratio.
	const shape = input.aspect_ratio ?? input.ratio ?? input.size;
	const pixels = explicitFrame(shape);
	const settings = [
		typeof input.mode === "string" && `Mode ${input.mode}`,
		typeof input.resolution === "string" && input.resolution,
		pixels ? `${pixels.width} × ${pixels.height} px` : typeof shape === "string" && shape,
	].filter(Boolean);
	if (settings.length) return `Selected output · ${settings.join(" · ")}`;
}
