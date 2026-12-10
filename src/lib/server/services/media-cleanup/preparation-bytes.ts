import { localImageLimitRefusal, maxLocalImageBytes } from "../../../shared/media-staging/limits";

// Both qualified cleaners impose a lower encoded limit than the 32,000,000-byte transport.
export const maxPreparationBytes = maxLocalImageBytes;
export const maxRefusalBytes = 512;

export function mediaMime(bytes: Uint8Array) {
	if (bytes.length >= 12 && [82, 73, 70, 70].every((byte, i) => bytes[i] === byte)) {
		if ([87, 69, 66, 80].every((byte, i) => bytes[8 + i] === byte)) return "image/webp";
		if ([87, 65, 86, 69].every((byte, i) => bytes[8 + i] === byte)) return "audio/wav";
	}
	if (
		[71, 73, 70, 56].every((byte, i) => bytes[i] === byte) &&
		(bytes[4] === 55 || bytes[4] === 57) &&
		bytes[5] === 97
	)
		return "image/gif";
	if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
	if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return "image/png";
}

const failures = {
	format: ["Unsupported image format.", "Choose a single-frame SDR JPEG or PNG."],
	limit: localImageLimitRefusal,
	busy: ["Another file is being prepared.", "Retry after the current preparation finishes."],
	cancelled: ["Image preparation was cancelled.", "Select the file again to retry."],
	timeout: ["Image preparation timed out.", "Choose a smaller SDR JPEG or PNG and try again."],
	failed: ["The image could not be prepared.", "Export a fresh SDR JPEG or PNG and try again."],
} as const;

export const preparationRefusals = Object.values(failures);

export class PreparationError extends Error {
	readonly advice: string;
	constructor(
		readonly code: keyof typeof failures | "declined",
		[reason, advice]: readonly [string, string],
	) {
		super(reason);
		this.name = "PreparationError";
		this.advice = advice;
	}
}

export function failure(code: keyof typeof failures) {
	return new PreparationError(code, failures[code]);
}
