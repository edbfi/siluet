import { parseReferenceUrl } from "../image-studio/references";

export type SeedanceReferenceKind = "image" | "video";

/** Only standard Mini supports these two reference-generation operations. */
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
	return null;
}

export function seedanceReferenceLabel(kind: SeedanceReferenceKind, position: number, total = 1) {
	if (kind === "image") return `Reference image ${position}`;
	return total > 1 ? `Video reference ${position}` : "Video reference";
}

export const seedanceVideoReferencePromptHint = (total: number) =>
	total > 1
		? "The ToAPIs guide gives ‘video 1’ as a prompt example."
		: "Refer to the video as video 1 in your prompt.";

const videoHint = "Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes.";
export const seedanceVideoReferenceCountError = "Enter one to three public video URLs.";
export const seedanceVideoReferenceError =
	"Enter one public HTTP or HTTPS video URL without credentials, up to 2,048 UTF-8 bytes.";

export const seedanceReferenceHint = (kind: SeedanceReferenceKind) =>
	kind === "video"
		? videoHint
		: "Public HTTPS image URL, up to 2,048 UTF-8 bytes. Siluet never opens it.";

/** Validate a reference without resolving or fetching it. */
export function seedanceReferenceProblem(
	kind: SeedanceReferenceKind,
	position: number,
	value: string,
): string | null {
	const parsed = parseReferenceUrl(value);
	if (
		parsed &&
		(kind === "video" || /^https:/i.test(parsed.url)) &&
		new TextEncoder().encode(parsed.url).length <= 2048
	)
		return null;
	return kind === "video"
		? seedanceVideoReferenceError
		: `${seedanceReferenceLabel(kind, position)} requires a public HTTPS URL without credentials, up to 2,048 UTF-8 bytes.`;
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
