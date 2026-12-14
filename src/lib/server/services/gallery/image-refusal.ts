import type { Classification } from "../../db/gallery-original";
import {
	ImageVerificationLimit,
	UnsupportedGalleryDimensions,
	UnsupportedGalleryFormat,
	UnsupportedGalleryImage,
} from "./verify-image";

export function imageRefusal(
	error: unknown,
	bytes: Buffer,
): Exclude<Classification, { classification: "verified" }> {
	if (error instanceof ImageVerificationLimit)
		return { classification: "unsupported", reason: error.limit };
	if (error instanceof UnsupportedGalleryDimensions)
		return { classification: "unsupported", reason: "dimensions" };
	if (error instanceof UnsupportedGalleryFormat)
		return { classification: "unsupported", reason: "format" };
	if (error instanceof UnsupportedGalleryImage)
		return { classification: "unsupported", reason: "profile" };
	if (error instanceof Error && error.message === "Input image exceeds pixel limit")
		return { classification: "unsupported", reason: "dimensions" };
	// D5 checks the whole container. Distinguish an unfamiliar format from
	// recognizable image bytes that ended early or could not be decoded.
	const prefix = bytes.toString("latin1", 0, 12);
	if (!/^(?:\x89PNG|\xff\xd8|GIF8|RIFF....WEBP|....ftyp|II\*|MM\0\*)/s.test(prefix))
		return { classification: "unsupported", reason: "format" };
	return { classification: "damaged", reason: "decode" };
}
