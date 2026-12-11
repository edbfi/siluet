import projection from "./poyo-video-queue.json";
import type { VideoComposerRow } from "./queue-row";
import { expandVideoComposerRows, type TabulatedVideoComposer } from "./video-cells-projection";

/** A projection of video rows: the pinned revision, its publication time and the rows. */
export type VideoProjection<Row> = {
	readonly revision: string;
	readonly publishedAt: string;
	readonly rows: readonly Row[];
};

/** The compact Poyo.ai projection sent with authenticated Video Studio page data. */
export const poyoVideoComposer = projection as unknown as Omit<VideoProjection<unknown>, "rows"> &
	TabulatedVideoComposer;

/** The pinned catalog revision the video rows derive from. */
export const videoQueueRevision = poyoVideoComposer.revision;
/** The date Poyo.ai published that revision. */
export const videoQueueRevisionDate = poyoVideoComposer.publishedAt.slice(0, 10);
/** The composer rows, expanded once from the compact projection. */
export const videoQueueRows: readonly VideoComposerRow[] =
	expandVideoComposerRows(poyoVideoComposer);
