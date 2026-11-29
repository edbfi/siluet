// The browser's and the server's reader of the derived Poyo.ai text-to-video rows
// (poyo-video-queue.json). The deriver never imports it: it writes the projection this module
// reads. H3 Max keeps its registry descriptor; every other video row resolves only here.
import projection from "./poyo-video-queue.json";
import { type QueueKey, type QueueProjection, type QueueRow, sameQueueKey } from "./queue-row";

/** A derived text-to-video row, as the video composer and its server path read it. */
export type VideoQueueRow = QueueRow<"text-to-video">;

const queue = projection as unknown as QueueProjection<"text-to-video">;

/** The pinned catalog revision the video rows derive from. */
export const videoQueueRevision = queue.revision;
/** The date Poyo.ai published that revision. */
export const videoQueueRevisionDate = queue.publishedAt.slice(0, 10);
export const videoQueueRows: readonly VideoQueueRow[] = queue.rows;

/** The current video row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoQueueRows.find((row) => sameQueueKey(row.key, key));
}
