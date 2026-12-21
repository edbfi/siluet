import { isPublicReferenceUrl, slotPlaceholder } from "../image-studio/file-edit";
import type { PricedKey } from "../media-catalog/queue-row";
import { hasKeys } from "../pricing/feed";
import { isPoyoVideoModel } from "./poyo-video";
import { documentedPrompt, type PromptLimit, promptEnvelope, promptProblem } from "./prompt-limit";

const start = "first-frame-to-video";
const model = "kling-2.1/standard";
export const kling21Start = {
	provider: "poyo",
	route: "POST /api/generate/submit",
	model,
	operation: start,
} as const;

export const kling21StartTier = (key: PricedKey) =>
	isPoyoVideoModel(key, model) && key.operation === start ? "720p" : null;

function validText(value: unknown, limit: PromptLimit) {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= limit.maxBytes &&
		value.isWellFormed() &&
		value.trim() === value &&
		!promptProblem(limit, value)
	);
}

// The staged template and final request have the same scalar field.
export function validKling21Start(input: Readonly<Record<string, unknown>>) {
	const fields = ["prompt", "duration", "start_image_url", "enable_safety_checker"];
	if (Object.hasOwn(input, "negative_prompt")) {
		if (!validText(input.negative_prompt, promptEnvelope)) return false;
		fields.push("negative_prompt");
	}
	const start = input.start_image_url;
	return (
		hasKeys(input, fields) &&
		validText(input.prompt, documentedPrompt(5000)) &&
		(input.duration === 5 || input.duration === 10) &&
		input.enable_safety_checker === false &&
		typeof start === "string" &&
		start.isWellFormed() &&
		(start === slotPlaceholder(1) || isPublicReferenceUrl(start))
	);
}
