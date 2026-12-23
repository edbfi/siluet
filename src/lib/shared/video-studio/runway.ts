import { isPublicReferenceUrl } from "../image-studio/file-edit";
import { hasKeys } from "../pricing/feed";
import { documentedPrompt, promptProblem } from "./prompt-limit";

export const runwayReference = {
	provider: "poyo",
	route: "POST /api/generate/submit",
	model: "runway-gen-4.5",
	operation: "reference-to-video",
} as const;

export const runwayReferenceRate = `${runwayReference.model}:${runwayReference.operation}`;
export const runwayRatios = ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"] as const;

/** Poyo.ai's full request with one guiding image. Text uses a separate contract. */
export function validRunwayReference(input: Readonly<Record<string, unknown>>) {
	const fields = ["prompt", "duration", "aspect_ratio", "image_urls", "enable_safety_checker"];
	if (Object.hasOwn(input, "seed")) {
		if (!Number.isSafeInteger(input.seed)) return false;
		fields.push("seed");
	}
	const { prompt, image_urls } = input;
	return (
		hasKeys(input, fields) &&
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.length <= 3600 &&
		prompt.trim() === prompt &&
		prompt.isWellFormed() &&
		!promptProblem(documentedPrompt(1800), prompt) &&
		(input.duration === 5 || input.duration === 10) &&
		runwayRatios.some((ratio) => ratio === input.aspect_ratio) &&
		input.enable_safety_checker === false &&
		Array.isArray(image_urls) &&
		image_urls.length === 1 &&
		typeof image_urls[0] === "string" &&
		image_urls[0].isWellFormed() &&
		isPublicReferenceUrl(image_urls[0])
	);
}
