// The compact video composer projections served in Video page data. The server validates
// submissions against the full provider contracts. H3 Max keeps its registry descriptor.
import poyo from "./poyo-video-queue.json";
import { type QueueKey, sameQueueKey, type VideoComposerRow } from "./queue-row";
import toapis from "./toapis-video-queue.json";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
	type TabulatedVideoComposer,
} from "./video-cells-projection";

export type { ComposerCells, VideoComposerRow, VideoQueueRow } from "./queue-row";

/** A projection of video rows: the pinned revision, its publication time and the rows. */
export type VideoProjection<Row> = {
	readonly revision: string;
	readonly publishedAt: string;
	readonly rows: readonly Row[];
};

export const poyoVideoComposer = poyo as unknown as Omit<VideoProjection<unknown>, "rows"> &
	TabulatedVideoComposer;

/** The pinned catalog revision the video rows derive from. */
export const videoQueueRevision = poyoVideoComposer.revision;
/** The date Poyo.ai published that revision. */
export const videoQueueRevisionDate = poyoVideoComposer.publishedAt.slice(0, 10);
/** The composer rows, expanded once from the compact projection. */
export const videoQueueRows: readonly VideoComposerRow[] =
	expandVideoComposerRows(poyoVideoComposer);

export const toapisVideoComposer = toapis as unknown as TabulatedVideoComposer;

export const videoComposerRows: readonly VideoComposerRow[] = [
	...videoQueueRows,
	...expandToapisVideoComposerRows(toapisVideoComposer),
];

/** The composer's row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoComposerRows.find((row) => sameQueueKey(row.key, key));
}
