import type { ExtensionModel } from "../video-studio/seedance-extension";
import { maxMp4SentBytes, maxWavAttachedBytes } from "./limits";

/**
 * How a staged image relates to its source: cleaned (`none`), cleaned and re-encoded
 * to apply rotation, or the attached bytes sent unchanged because cleaning is off.
 */
export type ImageTransform = "none" | "reencoded-rotation" | "original";
export type ImageStageProfile =
	| { mime: "image/jpeg"; transform: ImageTransform }
	| { mime: "image/png" | "image/webp" | "image/gif"; transform: "none" | "original" };
export type WavStageProfile = { mime: "audio/wav"; transform: "none" | "original" };
export type Mp4StageProfile = { mime: "video/mp4"; transform: "none" | "original" };
export type StageProfile = ImageStageProfile | WavStageProfile | Mp4StageProfile;
export type MediaDescriptor<P extends StageProfile = ImageStageProfile> = P & {
	draft: string;
	/** Absent only on legacy stages, which cannot satisfy a pending slot. */
	generation?: number;
	handle: string;
	digest: string;
	size: number;
	deadline: number;
};
export const stageGenerationHeader = "x-siluet-stage-generation";
export const flashMp4ProfileHeader = "x-siluet-flash-mp4";
export const extensionMp4ProfileHeader = "x-siluet-extension-mp4";
export const miniMp4ProfileHeader = "x-siluet-mini-mp4";
export const isStageGeneration = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export type StagedMediaDescriptor = MediaDescriptor<StageProfile>;
export type WavStageDescriptor = MediaDescriptor<WavStageProfile>;
export type Mp4StageDescriptor = MediaDescriptor<Mp4StageProfile>;
// Rounding an extension source up to the selected total hides the added time.
export function clipSeconds({ duration, extension }: Mp4Facts) {
	const rounded = duration.toFixed(3);
	return extension && Number(rounded) >= Math.floor(duration) + 1 ? String(duration) : rounded;
}

export const extensionMp4Profile = "extension-mp4-avc1-optional-aac-lc-v1";
export type Mp4Facts = {
	/** Offline M8a. These facts come only from the prepared extension source. */
	extension?: {
		profile: typeof extensionMp4Profile;
		model: ExtensionModel;
		counted: { numerator: string; denominator: string; longer?: true };
		displayRatio: { numerator: string; denominator: string };
	};
	/** Flash edits verify the 4–15 s presentation even without an edit list. */
	flash?: true;
	/** Presented duration in seconds. */
	duration: number;
	/** Mini stages only. Exact seconds counted toward the reference group limit. */
	miniDuration?: { numerator: string; denominator: string; longer?: true };
	width: number;
	height: number;
	codec: "avc1";
	/** Present only when the staged source includes a verified AAC-LC track. */
	audio?: "aac-lc";
};
export type WavFacts = {
	duration: number;
	sampleRate: number;
	bitsPerSample: number;
	channels: number;
};

export type PreparedStageMedia<P extends StageProfile = ImageStageProfile> = P & {
	bytes: Uint8Array<ArrayBuffer>;
	digest: string;
	size: number;
	/** The cleaning setting's revision at admission. Never part of the descriptor. */
	revision: number;
	/** An original declares a rotation. Kept on the server only. */
	rotated: boolean;
	/** The staged bytes' pixel size with any declared orientation applied. Server only. */
	width: number;
	height: number;
	wav?: WavFacts;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const descriptorKeys = ["deadline", "digest", "draft", "handle", "mime", "size", "transform"];

/** Keep the legacy shape distinct from a descriptor with an explicit generation. */
function descriptor(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const numbered = Object.hasOwn(record, "generation");
	if (
		Object.keys(record).length !== descriptorKeys.length + Number(numbered) ||
		!descriptorKeys.every((key) => Object.hasOwn(record, key))
	)
		return null;
	const generation = record.generation;
	if (numbered && !isStageGeneration(generation)) return null;
	const { mime, transform, draft, handle, digest, size, deadline } = record;
	if (
		typeof draft !== "string" ||
		!uuid.test(draft) ||
		typeof handle !== "string" ||
		!uuid.test(handle) ||
		typeof digest !== "string" ||
		!/^[0-9a-f]{64}$/.test(digest) ||
		!Number.isSafeInteger(size) ||
		(size as number) < 1 ||
		!Number.isSafeInteger(deadline)
	)
		return null;
	return {
		mime,
		transform,
		draft,
		...(numbered && { generation: generation as number }),
		handle,
		digest,
		size: size as number,
		deadline: deadline as number,
	};
}

export function parseStageDescriptor(value: unknown): MediaDescriptor | null {
	const parsed = descriptor(value);
	if (!parsed) return null;
	const { mime, transform, ...stage } = parsed;
	if (transform === "none" || transform === "original") {
		if (
			mime === "image/jpeg" ||
			mime === "image/png" ||
			mime === "image/webp" ||
			mime === "image/gif"
		)
			return { mime, transform, ...stage };
	}
	return mime === "image/jpeg" && transform === "reencoded-rotation"
		? { mime, transform, ...stage }
		: null;
}

export function parseWavStageDescriptor(value: unknown): WavStageDescriptor | null {
	const parsed = descriptor(value);
	if (!parsed) return null;
	const { mime, transform, ...stage } = parsed;
	return mime === "audio/wav" &&
		(transform === "none" || transform === "original") &&
		stage.size <= maxWavAttachedBytes
		? { mime, transform, ...stage }
		: null;
}

export function parseMp4StageDescriptor(value: unknown): Mp4StageDescriptor | null {
	const parsed = descriptor(value);
	if (!parsed) return null;
	const { mime, transform, ...stage } = parsed;
	return mime === "video/mp4" &&
		(transform === "none" || transform === "original") &&
		stage.size <= maxMp4SentBytes
		? { mime, transform, ...stage }
		: null;
}

/** A staged copy's oriented pixel size, which the staging route returns beside its descriptor. */
export type StageShape = { width: number; height: number };

/** Accept exactly `{width, height}` as two positive whole pixel counts (G15). */
export function parseStageShape(value: unknown): StageShape | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const { width, height, ...rest } = value as Record<string, unknown>;
	const pixels = (side: unknown): side is number =>
		Number.isSafeInteger(side) && (side as number) > 0;
	return Object.keys(rest).length === 0 && pixels(width) && pixels(height)
		? { width, height }
		: null;
}

/** The formats allowed on generic local image slots, including video frames and references. */
export const isJpegOrPng = (mime: StageProfile["mime"]) =>
	mime === "image/jpeg" || mime === "image/png";
