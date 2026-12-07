// The browser's reader of the derived Poyo.ai text-to-video rows (poyo-video-queue.json, in the
// compact format of projection-tables.ts): only what the composer reads. The server reads the
// whole rows from its own projection (`providers/poyo/video-queue.json`), whose contract digests
// the deriver took before this one was stripped. The deriver never imports it. H3 Max keeps its
// registry descriptor.
import projection from "./poyo-video-queue.json";
import type { Tabulated } from "./projection-tables";
import { type QueueKey, sameQueueKey, type VideoComposerRow } from "./queue-row";
import { toapisVideoRows } from "./toapis-video-rows";
import { expandVideoComposerRows } from "./video-cells-projection";

export type { ComposerCells, VideoComposerRow, VideoQueueRow } from "./queue-row";

/** A projection of video rows: the pinned revision, its publication time and the rows. */
export type VideoProjection<Row> = {
	readonly revision: string;
	readonly publishedAt: string;
	readonly rows: readonly Row[];
};

const queue = projection as unknown as Omit<VideoProjection<unknown>, "rows"> & Tabulated;

/** The pinned catalog revision the video rows derive from. */
export const videoQueueRevision = queue.revision;
/** The date Poyo.ai published that revision. */
export const videoQueueRevisionDate = queue.publishedAt.slice(0, 10);
/** The composer rows, expanded once from the compact projection. */
export const videoQueueRows: readonly VideoComposerRow[] = expandVideoComposerRows(queue);

export const videoComposerRows: readonly VideoComposerRow[] = [
	...videoQueueRows,
	...toapisVideoRows,
];

/** The composer's row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoComposerRows.find((row) => sameQueueKey(row.key, key));
}
