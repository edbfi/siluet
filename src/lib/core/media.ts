import type { OutputKind } from "./model";

/** The only file types a page shows. Anything else is offered as a download. */
const shown: Record<string, OutputKind> = {
	"image/png": "image",
	"image/jpeg": "image",
	"image/webp": "image",
	"image/gif": "image",
	"video/mp4": "video",
	"video/webm": "video",
};
/** The types that have a picture to show. */
export const shownTypes = Object.keys(shown);
/** How a page shows a file of this type, or null when it can only be downloaded. */
export const shownAs = (type: string) => (Object.hasOwn(shown, type) ? shown[type] : null);

/** A saved file as pages know it. */
export type MediaItem = {
	id: string;
	name: string;
	type: string;
	/** Address under `/media/` of a small image that stands for the file, once there is one. */
	preview?: string;
};
/** The most files in one download. All are looked at before it starts. */
export const maxDownloadFiles = 200;
export const mediaUrl = (id: string) => `/media/${encodeURIComponent(id)}`;
