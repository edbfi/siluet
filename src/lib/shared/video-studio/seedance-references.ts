import { parseReferenceUrl } from "../image-studio/references";

/**
 * The reference operation of standard Mini: image-only, video-only, or one reference image beside
 * one audio reference on the multimodal key (G11c).
 */
export type SeedanceReferenceKind = "image" | "video" | "image-audio";
/** The medium one reference slot holds. */
export type SeedanceSlotMedium = "image" | "video" | "audio";

/** Only standard Mini supports these reference-generation operations. */
export function seedanceReferenceKind(
	key: Readonly<Record<string, unknown>>,
): SeedanceReferenceKind | null {
	if (
		key.provider !== "toapis" ||
		key.model !== "seedance-2-mini" ||
		key.route !== "POST /v1/videos/generations"
	)
		return null;
	if (key.operation === "image-reference-to-video") return "image";
	if (key.operation === "video-reference-to-video") return "video";
	if (key.operation === "multimodal-reference-to-video") return "image-audio";
	return null;
}

/** The image-and-audio key's fixed slots, in the order the draft holds them. */
export const seedanceImageAudioSlots = ["image", "audio"] as const;

/** Each medium's role array and role on the ToAPIs wire, with its documented maximum. */
export const seedanceMediaWires = {
	image: { wire: "image_with_roles", role: "reference_image", documentedMax: 9 },
	video: { wire: "video_with_roles", role: "reference_video", documentedMax: 3 },
	audio: { wire: "audio_with_roles", role: "reference_audio", documentedMax: 3 },
} as const;

/** The medium of one slot (one-based). */
export const seedanceSlotMedium = (
	kind: SeedanceReferenceKind,
	position: number,
): SeedanceSlotMedium =>
	kind === "image-audio" ? (seedanceImageAudioSlots[position - 1] ?? "audio") : kind;

export function seedanceReferenceLabel(kind: SeedanceReferenceKind, position: number, total = 1) {
	if (kind === "image-audio")
		return seedanceSlotMedium(kind, position) === "image" ? "Reference image" : "Audio reference";
	if (kind === "image") return `Reference image ${position}`;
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
export const seedanceImageAudioCountError = "Enter one image URL and one audio URL.";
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
): string | null {
	const medium = seedanceSlotMedium(kind, position);
	const parsed = parseReferenceUrl(value);
	if (
		parsed &&
		(medium !== "image" || /^https:/i.test(parsed.url)) &&
		new TextEncoder().encode(parsed.url).length <= 2048
	)
		return null;
	if (medium === "video") return seedanceVideoReferenceError;
	if (medium === "audio") return seedanceAudioReferenceError;
	return `${seedanceReferenceLabel(kind, position)} requires a public HTTPS URL without credentials, up to 2,048 UTF-8 bytes.`;
}

export const hiddenSeedanceReference = (kind: SeedanceReferenceKind, position: number, total = 1) =>
	`[${seedanceReferenceLabel(kind, position, total)} URL hidden]`;

export const seedanceReferenceLabelsFor = (
	kind: SeedanceReferenceKind,
	values: readonly string[],
) =>
	values.map(
		(value, index) =>
			`${seedanceReferenceLabel(kind, index + 1, values.length)} · ${parseReferenceUrl(value)?.hostname ?? "unknown host"}`,
	);

/** The per-medium counts the image-and-audio key stores in its video contract (G11c). */
export type SeedanceMediaCounts = { readonly image: 1; readonly audio: 1 };
export const seedanceImageAudioCounts: SeedanceMediaCounts = { image: 1, audio: 1 };

/** Whether a stored value is exactly the image-and-audio key's per-medium counts. */
export function isSeedanceImageAudioCounts(value: unknown): value is SeedanceMediaCounts {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).length === 2 &&
		(value as Record<string, unknown>).image === 1 &&
		(value as Record<string, unknown>).audio === 1
	);
}
