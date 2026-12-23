import { setWords } from "./image-set";

/** What Gallery calls one saved item: a decomposition, a set by its words, a video or an image. */
export function savedTitle(item: {
	layerCount?: number;
	members?: unknown;
	series?: Parameters<typeof setWords>[0];
	mime: string;
}) {
	if (item.layerCount !== undefined) return "Image decomposition";
	if (item.members) return setWords(item.series).title;
	return item.mime === "video/mp4" ? "Video" : "Image";
}
