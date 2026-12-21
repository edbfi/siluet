import { sameQueueKey, type VideoComposerRow } from "../media-catalog/queue-row";

export const happyWanPairKey = {
	provider: "toapis",
	model: "happywan",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;

/** Only the guarded composer offers this field. The signed single-video row stays unchanged. */
export function offerLastFrame(row: VideoComposerRow): VideoComposerRow {
	return sameQueueKey(row.key, happyWanPairKey)
		? {
				...row,
				fields: [...row.fields, { wire: "return_last_frame", kind: "boolean", optional: true }],
			}
		: row;
}
