import { isPublicReferenceUrl, slotPlaceholder } from "../image-studio/file-edit";
import type { PricedKey } from "../media-catalog/queue-row";
import { hasKeys } from "../pricing/feed";
import { isPoyoVideoModel } from "./poyo-video";

export const klingTurboStart = {
	provider: "poyo",
	route: "POST /api/generate/submit",
	model: "kling-3.0-turbo/standard",
	operation: "first-frame-to-video",
} as const;

// Standard fixes the tier. It is never a request field.
export const klingTurboStartTier = (key: PricedKey) =>
	isPoyoVideoModel(key, klingTurboStart.model) && key.operation === klingTurboStart.operation
		? "720p"
		: null;

// Review and pricing see a public URL or a staged image before upload.
export function validKlingTurboStart(input: Readonly<Record<string, unknown>>) {
	if (!hasKeys(input, ["prompt", "duration", "image_urls", "enable_safety_checker"])) return false;
	const { prompt, duration, image_urls: urls } = input;
	return (
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.length <= 5000 &&
		prompt.isWellFormed() &&
		prompt.trim() === prompt &&
		Array.from(prompt).length <= 2500 &&
		typeof duration === "number" &&
		Number.isInteger(duration) &&
		duration >= 3 &&
		duration <= 15 &&
		input.enable_safety_checker === false &&
		Array.isArray(urls) &&
		urls.length === 1 &&
		typeof urls[0] === "string" &&
		urls[0].isWellFormed() &&
		(urls[0] === slotPlaceholder(1) || isPublicReferenceUrl(urls[0]))
	);
}
