// The browser's reader of the derived Poyo.ai text-to-video rows (poyo-video-queue.json, in the
// compact format of projection-tables.ts): only what the composer reads. The server reads the
// whole rows from its own projection (`providers/poyo/video-queue.json`), whose contract digests
// the deriver took before this one was stripped. The deriver never imports it. H3 Max keeps its
// registry descriptor.
import type { OfferedCells } from "../video-studio/cells";
import type { FrameSlot } from "./frame-roles";
import projection from "./poyo-video-queue.json";
import { expandRows, type Tabulated } from "./projection-tables";
import {
	type QueueKey,
	type QueueReferences,
	type QueueRow,
	sameQueueKey,
	type VideoQueueOperation,
} from "./queue-row";
import { toapisVideoRows } from "./toapis-video-rows";

/** A derived video row, text, frames or references, as the server's Queue path reads it. */
export type VideoQueueRow = QueueRow<VideoQueueOperation>;

/** A row's offered frame cells, as the composer reads them; held cells stay on the server. */
export type ComposerCells = Pick<OfferedCells, "fields" | "offered"> & {
	readonly held?: OfferedCells["held"];
};

/** A derived video row, as the video composer reads it: with its frame slots on a frame row. */
export type VideoComposerRow = Pick<
	VideoQueueRow,
	"key" | "prompt" | "fields" | "combinations" | "following" | "localFrames"
> & {
	readonly cells?: ComposerCells;
	/** A frame row's slot roles in order; the wires, indexes and quotes stay on the server. */
	readonly frames?: readonly Pick<FrameSlot, "role">[];
	/**
	 * A reference row's offered count, and its order and prompt hint where it has a hint (G8b); the
	 * wire and the documented maximum stay on the server.
	 */
	readonly references?: Pick<QueueReferences, "min" | "max" | "hint"> &
		Partial<Pick<QueueReferences, "order">>;
};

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
export const videoQueueRows: readonly VideoComposerRow[] = expandRows<VideoComposerRow>(queue);

export const videoComposerRows: readonly VideoComposerRow[] = [
	...videoQueueRows,
	...toapisVideoRows,
];

/** The composer's row for an exact operation key, or undefined when none is eligible. */
export function videoQueueRowFor(key: QueueKey) {
	return videoComposerRows.find((row) => sameQueueKey(row.key, key));
}
