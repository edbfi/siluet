// The server reads these compact rows for Queue and sends them with authenticated Image data.
// The deriver writes these projections independently; released operations stay in the registry.
import { imageQueueRowFor } from "./image-queue-row";
import { poyoLayerRow } from "./poyo-layer";
import projection from "./poyo-queue.json";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import type {
	ImageQueueOperation,
	ImageQueueRow,
	QueueKey,
	QueueProjection,
	ToapisImageRow,
} from "./queue-row";
import toapisProjection from "./toapis-queue.json";

export const poyoImageComposer = projection as unknown as Omit<
	QueueProjection<ImageQueueOperation, ImageQueueRow>,
	"rows"
> &
	TabulatedQueue;

export const toapisImageComposer = toapisProjection as unknown as TabulatedQueue;

/** The pinned catalog revision the Queue rows derive from. */
export const queueRevision = poyoImageComposer.revision;
/** The date Poyo.ai published that revision. */
export const queueRevisionDate = poyoImageComposer.publishedAt.slice(0, 10);

/** The Queue rows, expanded once from the compact projection. */
export const poyoQueueRows: readonly ImageQueueRow[] =
	expandQueueRows<ImageQueueRow>(poyoImageComposer);

export const toapisQueueRows = expandQueueRows<ToapisImageRow>(toapisImageComposer);
export const queueRows: readonly (ImageQueueRow | ToapisImageRow)[] = [
	...poyoQueueRows,
	...toapisQueueRows,
	poyoLayerRow,
];

/** The current Queue row for an exact operation key, or undefined when none is eligible. */
export function queueRowFor(key: QueueKey) {
	return imageQueueRowFor(queueRows, key);
}
