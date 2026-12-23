import { extMixedLimits } from "../media-catalog/seedance-ext";
import { clipLabel, type MixedRules, type ReferenceLimits } from "./omni-clips";
import { poyoReferenceLabel, referenceErrorKey } from "./poyo-references";
import { seedanceReferenceProblem } from "./seedance-references";

const { image, video, audio } = extMixedLimits;
/** The guide's limits, which the page sends to the browser with their messages. */
export const extMixedRules = {
	images: image,
	max: video,
	mixed: {
		sounds: audio,
		count: `Add up to ${image} images, ${video} videos and ${audio} audio files as public links, each kind in the order to send it.`,
		many: `Use up to ${image} images, ${video} videos and ${audio} audio files.`,
		media: "Add a reference video or audio.",
		alone: "Add an image or a video beside the audio.",
		seconds: "15 seconds is unavailable with videos or audio. Choose another duration.",
		repeated: "Use a different link for each kind of reference.",
	},
} satisfies ReferenceLimits;

type Links = {
	references?: readonly string[];
	referenceVideos?: readonly string[];
	referenceAudioUrls?: readonly string[];
};

/**
 * What stops a Seedance 2.5 Ext request that mixes images, clips and audio, by the position each
 * link is sent in: images, then clips, then sounds. The guide's lines 44, 64, 68, 75, 80 and 101.
 */
export function extMixedErrors(
	links: Links,
	seconds: unknown,
	limits: ReferenceLimits,
	messages: MixedRules,
) {
	const [images, clips, sounds] = [
		links.references,
		links.referenceVideos,
		links.referenceAudioUrls,
	].map((list = []) => list.map((link) => link.trim()));
	const errors: Partial<Record<string, string>> = {};
	if (images.length > limits.images || clips.length > limits.max || sounds.length > messages.sounds)
		errors.references = messages.many;
	else if (!clips.length && !sounds.length) errors.references = messages.media;
	else if (!images.length && !clips.length) errors.references = messages.alone;
	// Every valid request has a video or audio, which the guide refuses at 15 seconds.
	if (seconds === 15) errors.seconds = messages.seconds;
	const at = (index: number) => referenceErrorKey(index + 1);
	const { repeated } = messages;
	const unicode = (link: string) => (link.isWellFormed() ? null : "Enter valid Unicode text.");
	for (const [i, link] of images.entries()) {
		const problem = seedanceReferenceProblem("image", i + 1, link) ?? unicode(link);
		if (problem) errors[at(i)] = problem;
	}
	for (const [i, link] of clips.entries()) {
		const problem = seedanceReferenceProblem("video", 1, link) ?? unicode(link);
		if (problem) errors[at(images.length + i)] = problem;
		else if (images.includes(link)) errors[at(images.length + i)] = repeated;
	}
	for (const [i, link] of sounds.entries()) {
		const position = at(images.length + clips.length + i);
		const problem = seedanceReferenceProblem("image-audio", 2, link) ?? unicode(link);
		if (problem) errors[position] = problem;
		else if (images.includes(link) || clips.includes(link)) errors[position] = repeated;
	}
	return errors;
}

export const soundLabel = (position: number) => `Reference audio ${position}`;

/** What Review and Jobs call each input, in the order sent. */
export const extMixedLabels = (counts: Readonly<Record<"image" | "video" | "audio", number>>) => [
	...Array.from({ length: counts.image }, (_, i) => poyoReferenceLabel(i + 1)),
	...Array.from({ length: counts.video }, (_, i) => clipLabel(i + 1)),
	...Array.from({ length: counts.audio }, (_, i) => soundLabel(i + 1)),
];
