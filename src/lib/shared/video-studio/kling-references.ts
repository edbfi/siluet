import { parseReferenceUrl } from "../image-studio/references";
import { maxLinkLength, tooLongError } from "./poyo-references";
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

/** Why one link cannot be sent, or null. Length matters only once its form is right. */
export function klingLinkProblem(link: string, form: string) {
	if (!/^https?:\/\//.test(link.trim()) || !parseReferenceUrl(link)) return form;
	return link.length > maxLinkLength ? tooLongError : null;
}

export const klingLink = (value: unknown): value is string =>
	typeof value === "string" && klingLinkProblem(value, "form") === null;

export function klingCounts(references: number, start: number, views: readonly number[]) {
	const images = references + start;
	return { assets: images + views.length, links: images + views.reduce((a, b) => a + b, 0) };
}

/** Today's limits, for new claims. */
export const klingLimits = { images: 10, subjects: 7, views: 4, assets: 15, links: 10 };
export type KlingLimits = Readonly<typeof klingLimits>;

// Poyo counts each subject once. Siluet separately caps every linked image including its views.
export function providerCounts(
	references: number,
	start: number,
	views: readonly number[],
	limits: KlingLimits = klingLimits,
) {
	return (
		Number.isInteger(references) &&
		references >= 1 &&
		(start === 0 || start === 1) &&
		references + start <= limits.images &&
		views.length <= limits.subjects &&
		klingCounts(references, start, views).assets <= limits.assets &&
		views.every((n) => Number.isInteger(n) && n >= 2 && n <= limits.views)
	);
}

export function withinKlingLimits(
	references: number,
	start: number,
	views: readonly number[],
	limits: KlingLimits = klingLimits,
) {
	return (
		providerCounts(references, start, views, limits) &&
		klingCounts(references, start, views).links <= limits.links
	);
}

export function klingImages(
	draft: Record<string, unknown>,
	references: string[],
	limits: KlingLimits = klingLimits,
): KlingImages | null {
	const start = Object.hasOwn(draft, "startImage");
	const groups = Object.hasOwn(draft, "subjects");
	const { startImage, subjects } = draft;
	if (start && !klingLink(startImage)) return null;
	if (
		groups &&
		(!Array.isArray(subjects) ||
			!subjects.length ||
			subjects.length > limits.subjects ||
			!Array.from(subjects).every(
				(group) =>
					Array.isArray(group) &&
					group.length <= limits.views &&
					Array.from(group).every(klingLink),
			))
	)
		return null;
	const images: KlingImages = {};
	if (typeof startImage === "string" && start) images.startImage = startImage.trim();
	if (Array.isArray(subjects) && groups)
		images.subjects = subjects.map((group: string[]) => group.map((url) => url.trim()));
	const views = images.subjects?.map((group) => group.length) ?? [];
	return references.every(klingLink) &&
		withinKlingLimits(references.length, Number(start), views, limits)
		? images
		: null;
}

export const viewLabel = (subject: number, view: number) =>
	`@Element${subject + 1} · view ${view + 1}${view === 0 ? " (front)" : ""}`;
