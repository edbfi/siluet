import type { Classification } from "../../db/gallery-original";
import type { UnsupportedVideoError } from "../video-media/errors";
export function videoRefusal(
	error: UnsupportedVideoError,
): Exclude<Classification, { classification: "verified" }> {
	const detail = error.detail;
	if (error.reason === "webm") return { classification: "unsupported", reason: "format" };
	if (detail === "presented duration") return { classification: "unsupported", reason: "duration" };
	if (detail === "video sample entry" || detail === "audio sample entry")
		return { classification: "unsupported", reason: "codec" };
	if (detail === "picture size" || detail === "HEVC picture size")
		return { classification: "unsupported", reason: "dimensions" };
	return { classification: "unsupported", reason: "profile" };
}
