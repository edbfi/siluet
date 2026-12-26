import type { JsonSchema } from "#lib/core/schema.ts";
import { wordsOf } from "./names.ts";

export const mediaKinds = ["image", "video", "audio"] as const;
export type MediaKind = (typeof mediaKinds)[number];

const kindWords: Record<MediaKind, string[]> = {
	image: ["image", "img", "photo", "picture", "frame", "keyframe", "mask"],
	video: ["video", "clip", "movie"],
	audio: ["audio", "voice", "music", "song", "sound", "speech"],
};
const kindOfWord = new Map(
	mediaKinds.flatMap((kind) =>
		kindWords[kind].flatMap((word) => [[word, kind] as const, [`${word}s`, kind] as const]),
	),
);

/** The last matching word names the thing itself: `video_cover_image` is an image. */
export const kindFromName = (name: string) =>
	wordsOf(name)
		.map((word) => kindOfWord.get(word))
		.findLast((kind) => kind !== undefined);

const firstSentence = (text = "") => text.split(/\.\s|\n/)[0] ?? "";
const addressWord = /\b(?:urls?|links?)\b/i;
const mediaAddress = /\b(?:image|video|audio)(?: \w+)? urls?\b/i;
const otherAddress = /\b(?:documents?|pdfs?|web ?pages?|websites?)\b/i;

/**
 * The kinds of file that a text field takes as an address, or nothing when it is not a media field.
 * `names` holds the field's own name, then the names of the lists and groups around it.
 */
export function mediaField(names: string[], schema: JsonSchema, description?: string) {
	// A field that offers values is a choice, such as a mode, whatever its text mentions.
	if (schema["x-suggestions"]) return;
	const [name = "", ...around] = names;
	const words = wordsOf(name);
	const about = firstSentence(description);
	const own = kindFromName(name);
	const address =
		words.some((word) => /^ur[li]s?$/.test(word)) ||
		schema.format === "uri" ||
		(own ? addressWord.test(description ?? "") : mediaAddress.test(about));
	if (!address || words.includes("prompt") || words.includes("text")) return;
	if (!own && (otherAddress.test(about) || words.some((word) => /^links?$/.test(word)))) return;

	const kind = own ?? around.map(kindFromName).find((found) => found !== undefined);
	if (kind) return [kind];
	const mentioned = new Set(wordsOf(about).flatMap((word) => kindOfWord.get(word) ?? []));
	return mentioned.size === 1 ? [...mentioned] : [...mediaKinds];
}

/** Whether a text field takes the ID of an earlier task. */
export function isTaskField(name: string, description?: string) {
	const words = wordsOf(name);
	if (!/^ids?$/.test(words.at(-1) ?? "")) return false;
	return words.at(-2) === "task" || /\btask ids?\b/i.test(firstSentence(description));
}

const extensions: Record<MediaKind, RegExp> = {
	image: /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i,
	video: /\.(?:avi|m4v|mkv|mov|mp4|webm)$/i,
	audio: /\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav)$/i,
};

/** What a local file is. Browsers leave the type empty for formats they do not know. */
export function kindOfFile(file: { name: string; type: string }) {
	return mediaKinds.find(
		(kind) => file.type.startsWith(`${kind}/`) || (!file.type && extensions[kind].test(file.name)),
	);
}

/** Words for the kinds a slot takes, such as `image or video`. */
export const kindList = (kinds: readonly MediaKind[]) =>
	kinds.length === mediaKinds.length ? "file" : kinds.join(" or ");
