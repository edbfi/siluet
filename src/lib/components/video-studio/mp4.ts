import { clipSeconds, type Mp4Facts } from "#lib/shared/media-staging/descriptor.ts";
import { maxMp4AttachedBytes, overMiniLimit } from "#lib/shared/media-staging/limits.ts";
import { grouped } from "#lib/shared/text.ts";
import type { BatchReview } from "../studio/batch.ts";

export const mp4FileProblem = (file: File) =>
	file.size > maxMp4AttachedBytes ? "The attached MP4 exceeds 60 MB. Choose a smaller file." : "";

export function mp4Summary(facts: Mp4Facts, size: number) {
	const { width, height, audio, miniDuration, extension } = facts;
	const time = extension?.counted ?? miniDuration;
	const extra = time?.longer
		? ` · ${Number(time.numerator) / Number(time.denominator)} seconds counted`
		: "";
	return `${clipSeconds(facts)} seconds${extra} · ${width} × ${height} px · H.264 · ${audio ? "AAC-LC audio" : "Video only"} · ${grouped(size)} bytes`;
}

// Count slots, not distinct uploads. The signed Review repeats this check on the server.
export function overMiniDuration(
	files: readonly { copy: { mp4: Pick<Mp4Facts, "miniDuration"> | null } }[],
) {
	const durations = [];
	for (const { copy } of files) {
		if (!copy.mp4?.miniDuration) continue;
		durations.push(copy.mp4.miniDuration);
	}
	return overMiniLimit(durations);
}

// A measured clip always needs a final Review, even if the server omitted the reason.
export function measuredReview<T extends BatchReview>(result: T) {
	return result.provisional && !result.unresolved.length
		? { ...result, unresolved: ["video properties"] }
		: result;
}

// Provisional MP4s can only open a measured Review. A blocked final Review offers no consent.
export function flashEditBlocked(review: {
	provisional?: boolean;
	blockers: string[];
	terms?: string;
	acceptance?: string;
	evidence?: { url: string; date: string };
}) {
	return (
		!review.provisional &&
		(!!review.blockers.length ||
			!review.evidence?.url ||
			!review.evidence.date ||
			!review.terms?.trim() ||
			!review.acceptance?.trim())
	);
}
