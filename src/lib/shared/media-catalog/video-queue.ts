import { videoQueueRows } from "./poyo-video-composer";
import { type QueueKey, sameQueueKey, type VideoComposerRow } from "./queue-row";
import toapis from "./toapis-video-queue.json";
import {
	expandToapisVideoComposerRows,
	type TabulatedVideoComposer,
} from "./video-cells-projection";

export {
	poyoVideoComposer,
	type VideoProjection,
	videoQueueRevision,
	videoQueueRevisionDate,
	videoQueueRows,
} from "./poyo-video-composer";
export type { ComposerCells, VideoComposerRow, VideoQueueRow } from "./queue-row";

/** The compact ToAPIs projection sent with authenticated Video Studio page data. */
export const toapisVideoComposer = toapis as unknown as TabulatedVideoComposer;

export const videoComposerRows: readonly VideoComposerRow[] = [
	...videoQueueRows,
	...expandToapisVideoComposerRows(toapisVideoComposer),
];

/** The composer's row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoComposerRows.find((row) => sameQueueKey(row.key, key));
}
