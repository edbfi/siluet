import { isToapisVideoGeneration } from "./queue-row";

type Key = Partial<Record<"provider" | "model" | "route" | "operation", unknown>>;
export function isExtModel(model: unknown) {
	return model === "seedance-2-ext" || model === "seedance-2.5-ext";
}
export function isExtReference(key: Key | undefined | null) {
	return (
		isToapisVideoGeneration(key) &&
		key.operation === "image-reference-to-video" &&
		isExtModel(key.model)
	);
}
export function extReferenceLimit(model: unknown) {
	return model === "seedance-2-ext" ? 9 : 30;
}

export function issuedExtLimit(model: unknown, limit: unknown): limit is number {
	return model === "seedance-2-ext"
		? limit === 9
		: model === "seedance-2.5-ext" && (limit === 10 || limit === 30);
}

/** Seedance 2.5 Ext's images, clips and audio together. Every other mix keeps its own operation. */
export function isExtMixed(key: Key | undefined | null) {
	return (
		isToapisVideoGeneration(key) &&
		key.operation === "multimodal-reference-to-video" &&
		key.model === "seedance-2.5-ext"
	);
}
/** Either Ext operation that sends reference links. */
export const isExtMedia = (key: Key | undefined | null) => isExtReference(key) || isExtMixed(key);

const jobKey = (job: Pick<Key, "model" | "operation" | "provider">) => ({
	provider: job.provider,
	model: job.model,
	operation: job.operation,
	route: "POST /v1/videos/generations",
});
export const isExtReferenceJob = (job: Pick<Key, "model" | "operation" | "provider">) =>
	isExtReference(jobKey(job));
export const isExtMixedJob = (job: Pick<Key, "model" | "operation" | "provider">) =>
	isExtMixed(jobKey(job));
export const isExtMediaJob = (job: Pick<Key, "model" | "operation" | "provider">) =>
	isExtMedia(jobKey(job));

export type ExtMediaCounts = {
	readonly v: 1;
	readonly image: number;
	readonly video: number;
	readonly audio: number;
};
/** The guide's counts, lines 62-80. Audio needs an image or clip. Images alone use their own operation. */
export const extMixedLimits = { image: 30, video: 10, audio: 10 } as const;
export function isExtMediaCounts(
	value: unknown,
	max: Readonly<Record<"image" | "video" | "audio", number>> = extMixedLimits,
): value is ExtMediaCounts {
	if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false;
	const { v, image, video, audio } = value as Record<string, unknown>;
	const within = (count: unknown, most: number): count is number =>
		typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= most;
	return (
		v === 1 &&
		within(image, max.image) &&
		within(video, max.video) &&
		within(audio, max.audio) &&
		image + video > 0 &&
		video + audio > 0
	);
}
