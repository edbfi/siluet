import type { originalSummaries } from "../../db/gallery-delivery";

export type Original = Awaited<ReturnType<typeof originalSummaries>>[number];

export const verifiedOriginal = "Original saved · Verified";

const previewReasons = new Map([
	["format", "Unsupported file format"],
	["codec", "Unsupported codec"],
	["duration", "Duration outside preview limits"],
	["dimensions", "Unsupported dimensions"],
	["size", "File too large for preview"],
]);
export function originalStatus({
	available,
	classification,
	reason,
}: Pick<Original, "available" | "classification" | "reason">) {
	if (!available) return "File unavailable";
	switch (classification) {
		case "verified":
			return verifiedOriginal;
		case "unavailable":
			return "Original saved · Preview unavailable";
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

/** Labels for an ordinary set, keyed by delivery position. A missing position
 * still gets its own transfer outcome. Keep revision handles in Jobs detail only. */
export function capturedPositions(originals: readonly Original[]) {
	return originals.length
		? Object.fromEntries(originals.map((file) => [file.position, originalStatus(file)]))
		: undefined;
}
