import type { SetPosition } from "./image-set";

const imageExtension: Partial<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

const shortId = (jobId: string) => jobId.slice(0, 8).replace(/[^a-zA-Z0-9-]/g, "");

export function originalFileName(jobId: string, position: number) {
	return `siluet-original-${shortId(jobId)}-${position}.bin`;
}

/**
 * A saved file's download name: the job's short ID, never a provider or user-supplied name. A set
 * member adds its position; the Kling series keeps its shipped `-panel-N`.
 */
export function mediaFileName(jobId: string, mime: string, position?: SetPosition, series = false) {
	const name = shortId(jobId);
	if (mime === "video/mp4") return `siluet-video-${name}.mp4`;
	const member = position === undefined ? "" : series ? `-panel-${position}` : `-${position}`;
	return `siluet-image-${name}${member}.${imageExtension[mime] ?? "jpg"}`;
}

export function layerFileName(jobId: string, mime: string, position: number) {
	const name = shortId(jobId);
	const role = position === 1 ? "base" : `layer-${String(position - 1).padStart(2, "0")}`;
	return `siluet-${name}-${role}.${imageExtension[mime] ?? "jpg"}`;
}
