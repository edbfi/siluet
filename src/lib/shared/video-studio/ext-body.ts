import { extReferenceLimit, isExtModel } from "../media-catalog/seedance-ext";
import { hasKeys } from "../pricing/feed";
import { seedanceReferenceProblem } from "./seedance-references";

// Closed wire form, independent of the composer and of today's evidence cap.
export function validExtBody(body: unknown, model: unknown) {
	if (
		!isExtModel(model) ||
		!hasKeys(body, [
			"model",
			"prompt",
			"seconds",
			"size",
			"resolution",
			"disable_nsfw",
			"reference_images",
		])
	)
		return false;
	const { prompt, seconds, size, reference_images: links } = body;
	const small = model === "seedance-2-ext";
	return (
		body.model === model &&
		typeof prompt === "string" &&
		prompt.length > 0 &&
		prompt.trim() === prompt &&
		prompt.isWellFormed() &&
		new TextEncoder().encode(prompt).length <= 4000 &&
		body.resolution === "720p" &&
		body.disable_nsfw === false &&
		typeof seconds === "number" &&
		Number.isInteger(seconds) &&
		seconds >= 4 &&
		seconds <= (small ? 15 : 30) &&
		typeof size === "string" &&
		(["16:9", "9:16", "4:3", "3:4", "1:1"].includes(size) || (small && size === "21:9")) &&
		Array.isArray(links) &&
		links.length > 0 &&
		links.length <= extReferenceLimit(model) &&
		!(seconds === 15 && links.length > 10) &&
		Array.from(links).every(
			(link, i) =>
				typeof link === "string" &&
				link === link.trim() &&
				link.isWellFormed() &&
				!seedanceReferenceProblem("image", i + 1, link),
		)
	);
}
