import { extReferenceLimit, isExtMediaCounts, isExtModel } from "../media-catalog/seedance-ext";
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
	const links = body.reference_images;
	return (
		validScalars(body, model) &&
		Array.isArray(links) &&
		links.length > 0 &&
		links.length <= extReferenceLimit(model) &&
		!(body.seconds === 15 && links.length > 10) &&
		validLinks(links, "image")
	);
}

function validScalars(body: Readonly<Record<string, unknown>>, model: unknown) {
	const { prompt, seconds, size } = body;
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
		(["16:9", "9:16", "4:3", "3:4", "1:1"].includes(size) || (small && size === "21:9"))
	);
}

const validLinks = (links: readonly unknown[], medium: "image" | "video" | "audio") =>
	Array.from(links).every(
		(link, i) =>
			typeof link === "string" &&
			link === link.trim() &&
			link.isWellFormed() &&
			!(medium === "audio"
				? seedanceReferenceProblem("image-audio", 2, link)
				: seedanceReferenceProblem(medium, i + 1, link)),
	);

const mixedWires = { video: "video_with_roles", audio: "audio_with_roles" } as const;

/** Whether an Ext body carries clips or sounds, so it belongs to the mixed operation. */
export const hasExtFiles = (body: object) =>
	Object.values(mixedWires).some((wire) => Object.hasOwn(body, wire));

/** The links of one role array, or null when an entry has another shape. An absent array is empty. */
function roleLinks(value: unknown, role: string) {
	if (value === undefined) return [];
	if (!Array.isArray(value) || !value.length) return null;
	const entries: unknown[] = Array.from(value);
	return entries.every((entry) => hasKeys(entry, ["url", "role"]) && entry.role === role)
		? entries.map((entry) => (entry as { url: unknown }).url)
		: null;
}

/** Seedance 2.5 Ext's closed body for images, clips and audio together. Empty arrays are left out. */
export function validExtMixedBody(body: unknown) {
	const model = "seedance-2.5-ext";
	if (!body || typeof body !== "object") return false;
	const wires = ["reference_images", mixedWires.video, mixedWires.audio];
	const keys = ["model", "prompt", "seconds", "size", "resolution", "disable_nsfw"];
	if (!hasKeys(body, [...keys, ...wires.filter((wire) => Object.hasOwn(body, wire))])) return false;
	const images = Object.hasOwn(body, "reference_images") ? body.reference_images : [];
	const clips = roleLinks(body.video_with_roles, "reference_video");
	const sounds = roleLinks(body.audio_with_roles, "reference_audio");
	return (
		validScalars(body, model) &&
		body.seconds !== 15 &&
		Array.isArray(images) &&
		(images.length > 0 || !Object.hasOwn(body, "reference_images")) &&
		!!clips &&
		!!sounds &&
		isExtMediaCounts({ v: 1, image: images.length, video: clips.length, audio: sounds.length }) &&
		validLinks(images, "image") &&
		validLinks(clips, "video") &&
		validLinks(sounds, "audio") &&
		!clips.some((link) => images.includes(link)) &&
		!sounds.some((link) => images.includes(link) || clips.includes(link))
	);
}
