import { isRecord } from "../connection-check";
import { putResultFile, type ResultFile, validResultCount } from "../result-links";
import type { ToapisSetResult } from "./image";

// A single output can contradict the task even if its role or format prevents
// us from using the file. Sets handle identity per position to protect siblings.
export function linkEnvelopes(task: Record<string, unknown>, result: unknown, single: boolean) {
	const fields = [task];
	if (isRecord(result)) {
		fields.push(result);
		if (
			single &&
			Array.isArray(result.data) &&
			result.data.length === 1 &&
			isRecord(result.data[0])
		)
			fields.push(result.data[0]);
	}
	return fields;
}

export function toapisOutput(entry: unknown, media: "image" | "video"): ResultFile {
	if (
		!isRecord(entry) ||
		("type" in entry && entry.type !== media) ||
		("file_type" in entry && entry.file_type !== media) ||
		("role" in entry && entry.role !== media && entry.role !== "output")
	)
		return { state: "invalid" };
	return { entry, url: entry.url, alternate: media === "video" ? entry.fallback_url : undefined };
}

// H3 identifies a request position even when a sibling is missing or malformed.
// Other image models identify outputs by delivery order.
export function toapisImageFiles(
	result: Record<string, unknown>,
	set?: ToapisSetResult,
): (ResultFile | undefined)[] {
	const { data } = result;
	if (!Array.isArray(data) || (result.type !== undefined && result.type !== "image")) return [];
	if (!set) {
		const [entry] = data;
		if (
			data.length !== 1 ||
			(isRecord(entry) && "image_index" in entry && entry.image_index !== 0) ||
			(Array.isArray(result.failed_images) && result.failed_images.length)
		)
			return [];
		return [toapisOutput(entry, "image")];
	}
	const { count, indexed } = set;
	const failed = indexed ? (result.failed_images ?? []) : [];
	if (!validResultCount(count) || !Array.isArray(failed) || data.length + failed.length > count)
		return [];
	const files: (ResultFile | undefined)[] = new Array(count);
	for (const [index, entry] of data.entries()) {
		const image = toapisOutput(entry, "image");
		if (!indexed) files[index] = image;
		else if (isRecord(entry)) putResultFile(files, entry.image_index, count, image);
	}
	for (const entry of failed) {
		if (isRecord(entry)) putResultFile(files, entry.image_index, count, { state: "failed" });
	}
	return files;
}
