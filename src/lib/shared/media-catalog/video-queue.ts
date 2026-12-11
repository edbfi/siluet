// The browser reads the compact Poyo.ai and ToAPIs composer projections. Their full rows
// and held-cell evidence stay with the providers and the catalog deriver. H3 Max keeps its
// registry descriptor.
import projection from "./poyo-video-queue.json";
import { type QueueKey, sameQueueKey, type VideoComposerRow } from "./queue-row";
import toapis from "./toapis-video-queue.json";
import { expandVideoComposerRows, type TabulatedVideoComposer } from "./video-cells-projection";

export type { ComposerCells, VideoComposerRow, VideoQueueRow } from "./queue-row";

/** A projection of video rows: the pinned revision, its publication time and the rows. */
export type VideoProjection<Row> = {
	readonly revision: string;
	readonly publishedAt: string;
	readonly rows: readonly Row[];
};

const queue = projection as unknown as Omit<VideoProjection<unknown>, "rows"> &
	TabulatedVideoComposer;

/** The pinned catalog revision the video rows derive from. */
export const videoQueueRevision = queue.revision;
/** The date Poyo.ai published that revision. */
export const videoQueueRevisionDate = queue.publishedAt.slice(0, 10);
/** The composer rows, expanded once from the compact projection. */
export const videoQueueRows: readonly VideoComposerRow[] = expandVideoComposerRows(queue);

export const videoComposerRows: readonly VideoComposerRow[] = [
	...videoQueueRows,
	...expandVideoComposerRows(toapis as unknown as TabulatedVideoComposer).map(
		({ key, ...row }) => ({
			...row,
			// Existing Review signatures bind the serialized ToAPIs key in this order.
			key: {
				provider: key.provider,
				model: key.model,
				route: key.route,
				operation: key.operation,
			} as typeof key,
		}),
	),
];

/** The composer's row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoComposerRows.find((row) => sameQueueKey(row.key, key));
}
