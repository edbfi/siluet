// The server's reader of the whole derived Poyo.ai text-to-video rows (video-queue.json, written by
// `bun run catalog:derive`): held cells, Save limits, D4 states and contract digests. Never shipped
// to the browser, which reads only the composer's projection.
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import type { VideoProjection, VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import projection from "./video-queue.json";

const queue = projection as unknown as VideoProjection<VideoQueueRow>;

export const videoQueueRows: readonly VideoQueueRow[] = queue.rows;

/** The current video row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoQueueRows.find((row) => sameQueueKey(row.key, key));
}
