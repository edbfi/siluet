import {
	saveAllowanceSeconds,
	saveSecondsProblem,
} from "../../../shared/video-studio/save-profile";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import {
	type TextFrameAllowance,
	textFrameForAllowance,
} from "../../providers/poyo/text-frame-qualification";
import type { C2Colour } from "./hevc-vui";

// Gallery's video acceptance limits (D6).
export { videoByteLimit } from "../../../shared/video-studio/frame-limits";
export const movieByteLimit = 4 * 1024 * 1024;
/** The largest C2PA manifest box kept, about 50 times the largest one observed. */
export const contentCredentialsByteLimit = 1024 * 1024;
export const edgeLimit = 1920;
export const areaLimit = 2_073_600;
export const h3MaxWidescreenAllowance = "h3-max-1080p-21x9-v1";
export type FrameAllowance = typeof h3MaxWidescreenAllowance | TextFrameAllowance;

export function pictureFits(width: number, height: number, allowance: FrameAllowance | undefined) {
	if (width <= 0 || height <= 0) return false;
	if (width * height <= areaLimit && width <= edgeLimit && height <= edgeLimit) return true;
	if (allowance === h3MaxWidescreenAllowance)
		return width * height <= areaLimit && width === 2200 && height === 942;
	const frame = textFrameForAllowance(allowance);
	return frame?.width === width && frame.height === height;
}
/** A video job queued before any Save limit existed keeps ≤ 12 s with no allowance. */
const legacySaveSeconds = 12;

const framesPerSecond = 60;
const audioRate = 48_000;
const primingFrames = 17;

// Whole access units of the declared frame length at 48 kHz, plus encoder priming.
function audioSampleLimit(seconds: number, frameLength: number) {
	return Math.ceil((seconds * audioRate) / frameLength) + primingFrames;
}

/**
 * The presented-duration and sample-table bounds for a job's Save limit, or for the legacy
 * rule when it has none (D6). Any other value is a programming error, thrown as a TypeError.
 */
export function saveBounds(seconds: number | null) {
	if (seconds !== null && saveSecondsProblem(seconds))
		throw new TypeError(`Invalid video Save limit: ${String(seconds)}.`);
	if (seconds === null)
		return { presented: legacySaveSeconds, video: 720, audio: (_frameLength: number) => 580 };
	const presented = seconds + saveAllowanceSeconds;
	return {
		presented,
		video: presented * framesPerSecond,
		audio: (frameLength: number) => audioSampleLimit(presented, frameLength),
	};
}
export type SaveBounds = ReturnType<typeof saveBounds>;

/** Uploads 2 uses the exact input limits, without Gallery's Save allowance. */
export {
	maxMp4AttachedBytes as mp4AttachedByteLimit,
	maxMp4SentBytes as mp4SentByteLimit,
} from "../../../shared/media-staging/limits";
export const mp4SampleByteLimit = 8 * 1024 * 1024;
export const mp4PreparationMilliseconds = 30_000;
export const mp4InputMinimumSeconds = 4;
export const mp4MiniMinimumSeconds = 2;
export const mp4InputMaximumSeconds = 15;
export const mp4InputSampleLimit = 900;
export const mp4InputSamples = {
	video: mp4InputSampleLimit,
	audio: (frameLength: number) => audioSampleLimit(mp4InputMaximumSeconds, frameLength),
};

/** Priming is measured in AAC samples, which need not be media ticks. */
export function inputAudioFits(
	duration: number,
	scale: number,
	audio: { sampleRate: number; frameLength: number },
) {
	const extra = BigInt(duration) - BigInt(mp4InputMaximumSeconds) * BigInt(scale);
	return (
		extra * BigInt(audio.sampleRate) <= BigInt(primingFrames * audio.frameLength) * BigInt(scale)
	);
}

export type Mp4InputProfile = {
	kind: "mp4-input";
	layout: "original" | "cleaned";
	/** M2 admits one optional AAC-LC track. M1 remains video-only. */
	audio?: true;
	/** Mini references use a shorter minimum and count the full uploaded timelines. */
	mini?: true;
	flash?: true;
	/** Offline M8a. Both editions allow optional AAC-LC on this path only. */
	extension?: ExtensionModel;
};

/** Keep the calibrated profile identity. Only signed HappyWan generation claims select it for Save. */
export const happyWanPreviewTrial = Object.freeze({
	kind: "wide-avc-trial",
	bounds: Object.freeze(saveBounds(45)),
	displayed: Object.freeze({ edge: 2206, area: 2_088_960 }),
	coded: Object.freeze({ edge: 2208, area: 2208 * 960 }),
});

/** Offline qualification only for Seedance 1.0 Pro text at 1080p. */
const seedanceProFrame = Object.freeze({ edge: 2176, area: 2_088_960 });
export const seedanceProPreviewTrial = Object.freeze({
	kind: "wide-avc-trial",
	bounds: Object.freeze(saveBounds(10)),
	displayed: seedanceProFrame,
	coded: seedanceProFrame,
});

export type VideoProfile =
	| typeof happyWanPreviewTrial
	| typeof seedanceProPreviewTrial
	| { kind: "save"; bounds: SaveBounds; frameAllowance?: FrameAllowance; c2Colour?: C2Colour }
	| Mp4InputProfile;

/** The optional C2 colour comes from a verified, server-side claim. */
export function saveProfile(
	seconds: number | null,
	frameAllowance?: FrameAllowance,
	c2Colour?: C2Colour,
): VideoProfile {
	const bounds = saveBounds(seconds);
	return (c2Colour === "bt709" || c2Colour === "hlg") && seconds === 30
		? { kind: "save", bounds, c2Colour }
		: { kind: "save", bounds, frameAllowance };
}

export function inputPictureFits(width: number, height: number) {
	const pixels = width * height;
	return (
		width >= 300 &&
		width <= 6000 &&
		height >= 300 &&
		height <= 6000 &&
		pixels >= 407_696 &&
		pixels <= 8_847_360 &&
		2 * height <= 5 * width &&
		2 * width <= 5 * height
	);
}
