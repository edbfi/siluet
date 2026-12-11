import { maxWavAttachedBytes } from "./limits";

/**
 * How a staged image relates to its source: cleaned (`none`), cleaned and re-encoded
 * to apply rotation, or the attached bytes sent unchanged because cleaning is off.
 */
export type ImageTransform = "none" | "reencoded-rotation" | "original";
export type ImageStageProfile =
	| { mime: "image/jpeg"; transform: ImageTransform }
	| { mime: "image/png" | "image/webp" | "image/gif"; transform: "none" | "original" };
export type WavStageProfile = { mime: "audio/wav"; transform: "none" | "original" };
export type StageProfile = ImageStageProfile | WavStageProfile;
export type MediaDescriptor<P extends StageProfile = ImageStageProfile> = P & {
	draft: string;
	handle: string;
	digest: string;
	size: number;
	deadline: number;
};
export type StagedMediaDescriptor = MediaDescriptor<StageProfile>;
export type WavStageDescriptor = MediaDescriptor<WavStageProfile>;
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

/** Accept exactly the seven descriptor keys the staging route returns. */
function descriptor(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).sort().join() !== descriptorKeys.join()) return null;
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
