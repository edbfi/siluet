import type { VideoComposerRow } from "../../src/lib/shared/media-catalog/queue-row";
import { offersCell } from "../../src/lib/shared/video-studio/cells";

export const seedanceQualificationKey = {
	provider: "poyo",
	model: "seedance-2",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;

export const seedanceQualificationRatios = ["4:3", "3:4"] as const;

export function offersSeedanceQualificationFrame(row: VideoComposerRow | undefined, ratio: string) {
	if (!row) return false;
	const offered = (wire: string, value: string) =>
		row.fields.some((field) => field.wire === wire && field.values?.includes(value));
	return (
		offered("resolution", "1080p") &&
		offered("aspect_ratio", ratio) &&
		offersCell(row.cells, { resolution: "1080p", aspect_ratio: ratio })
	);
}
