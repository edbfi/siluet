import { parseReferenceUrl } from "../image-studio/references";
import { maxLinkLength } from "./poyo-references";
import { isPoyoVideoModel } from "./poyo-video";

const model = "kling-4.0";
export const klingReferenceKey = {
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "reference-to-video",
} as const;

export const klingReferences = (key: {
	provider?: unknown;
	model?: unknown;
	route?: unknown;
	operation?: unknown;
}) => isPoyoVideoModel(key, model) && key.operation === "reference-to-video";

export type KlingImages = { startImage?: string; subjects?: string[][] };

export function klingDraftKeys(keys: string[], draft: Record<string, unknown>) {
	return keys.concat(["startImage", "subjects"].filter((name) => Object.hasOwn(draft, name)));
}

export const klingLink = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length <= maxLinkLength &&
	/^https?:\/\//.test(value.trim()) &&
	!!parseReferenceUrl(value);

export function klingCounts(references: number, start: number, views: readonly number[]) {
	const images = references + start;
	return { assets: images + views.length, links: images + views.reduce((a, b) => a + b, 0) };
}

// Poyo counts each subject once. Siluet separately caps every linked image including its views.
export function providerCounts(references: number, start: number, views: readonly number[]) {
	return (
		Number.isInteger(references) &&
		references >= 1 &&
		(start === 0 || start === 1) &&
		references + start <= 10 &&
		views.length <= 7 &&
		klingCounts(references, start, views).assets <= 15 &&
		views.every((n) => Number.isInteger(n) && n >= 2 && n <= 4)
	);
}

export function withinKlingLimits(references: number, start: number, views: readonly number[]) {
	return (
		providerCounts(references, start, views) && klingCounts(references, start, views).links <= 10
	);
}

export function klingImages(
	draft: Record<string, unknown>,
	references: string[],
): KlingImages | null {
	const start = Object.hasOwn(draft, "startImage");
	const groups = Object.hasOwn(draft, "subjects");
	const { startImage, subjects } = draft;
	if (start && !klingLink(startImage)) return null;
	if (
		groups &&
		(!Array.isArray(subjects) ||
			!subjects.length ||
			subjects.length > 7 ||
			!Array.from(subjects).every(
				(group) => Array.isArray(group) && group.length <= 4 && Array.from(group).every(klingLink),
			))
	)
		return null;
	const images: KlingImages = {};
	if (typeof startImage === "string" && start) images.startImage = startImage.trim();
	if (Array.isArray(subjects) && groups)
		images.subjects = subjects.map((group: string[]) => group.map((url) => url.trim()));
	const views = images.subjects?.map((group) => group.length) ?? [];
	return references.every(klingLink) && withinKlingLimits(references.length, Number(start), views)
		? images
		: null;
}

export const viewLabel = (subject: number, view: number) =>
	`@Element${subject + 1} · view ${view + 1}${view === 0 ? " (front)" : ""}`;
