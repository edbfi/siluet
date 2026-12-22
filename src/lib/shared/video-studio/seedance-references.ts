import { parseReferenceUrl } from "../image-studio/references";
import { isToapisVideoGeneration } from "../media-catalog/queue-row";
import { seedanceMediaWires } from "../media-catalog/toapis-mini";

/**
 * The reference operation of standard Mini: image-only, video-only, or ordered reference images beside
 * one to three audio references on the multimodal key (G11c).
 */
export type SeedanceReferenceKind = "image" | "video" | "image-audio";
/** The medium one reference slot holds. */
export type SeedanceSlotMedium = "image" | "video" | "audio";

/** Only standard Mini supports these reference-generation operations. */
export function seedanceReferenceKind(
	key: Readonly<Record<string, unknown>>,
): SeedanceReferenceKind | null {
	if (!isToapisVideoGeneration(key) || key.model !== "seedance-2-mini") return null;
	if (key.operation === "image-reference-to-video") return "image";
	if (key.operation === "video-reference-to-video") return "video";
	if (key.operation === "multimodal-reference-to-video") return "image-audio";
	return null;
}

/** The medium of one slot (one-based). */
export const seedanceSlotMedium = (
	kind: SeedanceReferenceKind,
	position: number,
	total = 2,
	audioCount = 1,
): SeedanceSlotMedium =>
	kind === "image-audio" ? (position > total - audioCount ? "audio" : "image") : kind;

export function seedanceReferenceLabel(
	kind: SeedanceReferenceKind,
	position: number,
	total = kind === "image-audio" ? 2 : 1,
	audioCount = 1,
) {
	if (kind === "image-audio") {
		const images = total - audioCount;
		if (position > images)
			return audioCount === 1 ? "Audio reference" : `Audio reference ${position - images}`;
		if (images === 1) return "Reference image";
	}
	if (kind !== "video") return `Reference image ${position}`;
	return total > 1 ? `Video reference ${position}` : "Video reference";
}

export const seedanceVideoReferencePromptHint = (total: number) =>
	total > 1
		? "The ToAPIs guide gives ‘video 1’ as a prompt example."
		: "Refer to the video as video 1 in your prompt.";

export const seedanceImageAudioPromptHint =
	"The ToAPIs guide suggests ‘image 1’ and ‘audio 1’ in prompts. Siluet adds nothing to your prompt.";

const videoHint = "Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes.";
const imageHint = "Public HTTPS image URL, up to 2,048 UTF-8 bytes. Siluet never opens it.";
export const seedanceVideoReferenceCountError = "Enter one to three public video URLs.";
export const seedanceVideoReferenceError =
	"Enter one public HTTP or HTTPS video URL without credentials, up to 2,048 UTF-8 bytes.";
export const seedanceImageAudioCountError =
	"Enter one to nine image URLs and one to three audio URLs.";
export const seedanceAudioReferenceError =
	"Enter one public HTTP or HTTPS audio URL without credentials, up to 2,048 UTF-8 bytes.";
export const seedanceCrossMediaRepeat =
	"Use a different link for the audio reference. ToAPIs does not accept one link across media types.";

/** The hint beside one slot. The image-and-audio slots also state ToAPIs' unchecked limits. */
export function seedanceReferenceHint(kind: SeedanceReferenceKind, position = 1) {
	if (kind === "video") return videoHint;
	if (kind === "image") return imageHint;
	return seedanceSlotMedium(kind, position) === "image"
		? "Public HTTPS image URL, up to 2,048 UTF-8 bytes. ToAPIs lists JPEG, PNG or WebP up to 30 MB, aspect ratio 2:5–5:2 and recommended dimensions of 300–6,000 px. Siluet never opens it."
		: "Public HTTP or HTTPS audio URL, up to 2,048 UTF-8 bytes. ToAPIs lists WAV or MP3, 2–15 seconds and up to 15 MB. Siluet never opens it.";
}

/** Validate a reference without resolving or fetching it. */
export function seedanceReferenceProblem(
	kind: SeedanceReferenceKind,
	position: number,
	value: string,
	total = 2,
	audioCount = 1,
): string | null {
	const medium = seedanceSlotMedium(kind, position, total, audioCount);
	const parsed = parseReferenceUrl(value);
	if (
		parsed &&
		(medium !== "image" || /^https:/i.test(parsed.url)) &&
		new TextEncoder().encode(parsed.url).length <= 2048
	)
		return null;
	if (medium === "video") return seedanceVideoReferenceError;
	if (medium === "audio") return seedanceAudioReferenceError;
	return `${seedanceReferenceLabel(kind, position, total, audioCount)} requires a public HTTPS URL without credentials, up to 2,048 UTF-8 bytes.`;
}

export const hiddenSeedanceReference = (
	kind: SeedanceReferenceKind,
	position: number,
	total = kind === "image-audio" ? 2 : 1,
	audioCount = 1,
) => `[${seedanceReferenceLabel(kind, position, total, audioCount)} URL hidden]`;

export const seedanceReferenceLabelsFor = (
	kind: SeedanceReferenceKind,
	values: readonly string[],
	audioCount = 1,
) =>
	values.map(
		(value, index) =>
			`${seedanceReferenceLabel(kind, index + 1, values.length, audioCount)} · ${parseReferenceUrl(value)?.hostname ?? "unknown host"}`,
	);

/** The per-medium counts the image-and-audio key stores in its video contract (G11c). */
export type SeedanceMediaCounts = { readonly image: number; readonly audio: number };
/** The total includes every image and audio slot, including a locally attached WAV. */
export const seedanceImageAudioCounts = (total: number, audioCount = 1): SeedanceMediaCounts => ({
	image: total - audioCount,
	audio: audioCount,
});

/** Whether a value is exactly the image-and-audio key's per-medium counts, within today's limits or the given ones. */
export function isSeedanceImageAudioCounts(
	value: unknown,
	max: SeedanceMediaCounts = {
		image: seedanceMediaWires.image.documentedMax,
		audio: seedanceMediaWires.audio.documentedMax,
	},
): value is SeedanceMediaCounts {
	if (!value || Object.keys(value).length !== 2) return false;
	const { image, audio } = value as SeedanceMediaCounts;
	const within = (count: number, most: number) =>
		Number.isInteger(count) && count >= 1 && count <= most;
	return within(image, max.image) && within(audio, max.audio);
}
