import {
	seedanceAudioReferenceError,
	seedanceReferenceProblem,
} from "../video-studio/seedance-references";
import { isToapisVideoGeneration } from "./queue-row";

type WanKey =
	Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined;

export function isWan26Generation(key: WanKey) {
	return (
		isToapisVideoGeneration(key) &&
		key.model === "wan2.6" &&
		(key.operation === "first-frame-to-video" || key.operation === "text-to-video")
	);
}

export function isWan26Frame(key: WanKey) {
	return isWan26Generation(key) && key?.operation === "first-frame-to-video";
}

/** Compare the address a provider can fetch, preserving the original signed input. */
export function wanMediaAddress(url: URL): string {
	const address = new URL(url);
	address.hash = "";
	if (address.protocol === "http:") address.protocol = "https:";
	return address.href;
}

export function wanAudioProblem(audio: unknown, image?: string) {
	if (
		typeof audio !== "string" ||
		!audio.isWellFormed() ||
		audio.trim() !== audio ||
		seedanceReferenceProblem("image-audio", 2, audio)
	)
		return seedanceAudioReferenceError;
	const start = image && URL.parse(image);
	if (start && wanMediaAddress(start) === wanMediaAddress(new URL(audio)))
		return "Use a different link for audio and images.";
	return null;
}
