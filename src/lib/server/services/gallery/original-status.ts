import type { originalSummaries } from "../../db/gallery-delivery";

export type Original = Awaited<ReturnType<typeof originalSummaries>>[number];

const previewReasons = new Map([
	["format", "Unsupported file format"],
	["codec", "Unsupported codec"],
	["duration", "Duration outside preview limits"],
	["dimensions", "Unsupported dimensions"],
	["size", "File too large for preview"],
]);
export function originalStatus({ available, classification, reason }: Original) {
	if (!available) return "File unavailable";
	switch (classification) {
		case "verified":
			return "Original saved · Verified";
		case "pending":
			return "Original saved · Verification pending";
		case "unsupported":
			return (
				"Original saved · Preview unavailable · " +
				(previewReasons.get(reason ?? "") ?? "Outside preview limits")
			);
		case "damaged":
			return (
				"Original saved · Damaged · " +
				(reason === "decode" ? "Decoding failed" : "Invalid media container")
			);
	}
}
