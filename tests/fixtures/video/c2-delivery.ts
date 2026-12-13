import { createHash } from "node:crypto";
import { videoQueueRowFor } from "../../../src/lib/server/providers/poyo/video-queue";
import type { VideoQueueRow } from "../../../src/lib/shared/media-catalog/queue-row";
import { offersCell } from "../../../src/lib/shared/video-studio/cells";

export const c2Task = "poyo_c2_delivery_fixture";
export const c2Key = {
	provider: "poyo",
	model: "seedance-2.5",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;
export const c2Options = {
	aspect_ratio: "16:9",
	duration: 4,
	generate_audio: false,
	resolution: "1080p",
} as const;

/** A single synthetic setting for delivery tests only. No issuance or historical evidence. */
export function c2DeliveryRow(): VideoQueueRow {
	const row = videoQueueRowFor(c2Key);
	if (!row || offersCell(row.cells, c2Options)) throw new Error("Expected held C2 row.");
	return {
		...row,
		contract: createHash("sha256").update("C2 delivery fixture").digest("hex"),
		cells: { fields: Object.keys(c2Options), offered: [c2Options], held: [] },
		fields: row.fields.map((field) => ({
			...field,
			preselect: c2Options[field.wire as keyof typeof c2Options],
		})),
	};
}
