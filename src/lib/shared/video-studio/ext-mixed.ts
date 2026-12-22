import { extMixedLimits } from "../media-catalog/seedance-ext";
import { clipLabel } from "./omni-clips";
import { poyoReferenceLabel, referenceErrorKey } from "./poyo-references";
import {
	seedanceAudioReferenceError,
	seedanceReferenceProblem,
	seedanceVideoReferenceError,
} from "./seedance-references";

type Links = {
	references: readonly string[];
	referenceVideos?: readonly string[];
	referenceAudioUrls?: readonly string[];
};

/**
 * What stops a Seedance 2.5 Ext request that mixes images, clips and audio, by the position each
 * link is sent in: images, then clips, then sounds. The guide's lines 44, 64, 68, 75, 80 and 101.
 */
export function extMixedErrors(links: Links, seconds: unknown) {
	const {
		references: images,
		referenceVideos: clips = [],
		referenceAudioUrls: sounds = [],
	} = links;
	const errors: Partial<Record<string, string>> = {};
	const { image, video, audio } = extMixedLimits;
	if (images.length > image || clips.length > video || sounds.length > audio)
		errors.references = `Use up to ${image} images, ${video} videos and ${audio} audio files.`;
	else if (!clips.length && !sounds.length) errors.references = "Add a reference video or audio.";
	else if (!images.length && !clips.length)
		errors.references = "Add an image or a video beside the audio.";
	else if (seconds === 15)
		errors.seconds = "15 seconds is unavailable with videos or audio. Choose another duration.";
	const at = (index: number) => referenceErrorKey(index + 1);
	const repeated = "Use a different link for each kind of reference.";
	for (const [i, link] of images.entries()) {
		const problem = seedanceReferenceProblem("image", i + 1, link);
		if (problem) errors[at(i)] = problem;
	}
	for (const [i, link] of clips.entries()) {
		if (seedanceReferenceProblem("video", 1, link))
			errors[at(images.length + i)] = seedanceVideoReferenceError;
		else if (images.includes(link)) errors[at(images.length + i)] = repeated;
	}
	for (const [i, link] of sounds.entries()) {
		const position = at(images.length + clips.length + i);
		if (seedanceReferenceProblem("image-audio", 2, link))
			errors[position] = seedanceAudioReferenceError;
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
