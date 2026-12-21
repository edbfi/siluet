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

export function isExtReferenceJob(job: Pick<Key, "model" | "operation" | "provider">) {
	return isExtReference({
		provider: job.provider,
		model: job.model,
		operation: job.operation,
		route: "POST /v1/videos/generations",
	});
}
export function issuedExtLimit(model: unknown, limit: unknown): limit is number {
	return model === "seedance-2-ext"
		? limit === 9
		: model === "seedance-2.5-ext" && (limit === 10 || limit === 30);
}
