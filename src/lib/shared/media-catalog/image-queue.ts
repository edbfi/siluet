// The browser's and the server's reader of the derived Queue rows (poyo-queue.json, in the compact
// format of projection-tables.ts). The deriver never imports it: it writes the projection this
// module reads. Released operations stay in the registry; a derived row resolves only here.
import projection from "./poyo-queue.json";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import {
	type ImageQueueOperation,
	type ImageQueueRow,
	type QueueKey,
	type QueueProjection,
	sameQueueKey,
	type ToapisImageRow,
} from "./queue-row";
import toapisProjection from "./toapis-queue.json";

const queue = projection as unknown as Omit<
	QueueProjection<ImageQueueOperation, ImageQueueRow>,
	"rows"
> &
	TabulatedQueue;

/** The pinned catalog revision the Queue rows derive from. */
export const queueRevision = queue.revision;
/** The date Poyo.ai published that revision. */
export const queueRevisionDate = queue.publishedAt.slice(0, 10);
/** The Queue rows, expanded once from the compact projection. */
export const poyoQueueRows: readonly ImageQueueRow[] = expandQueueRows<ImageQueueRow>(queue);

export const toapisQueueRows = expandQueueRows<ToapisImageRow>(
	toapisProjection as unknown as TabulatedQueue,
);
export const queueRows = [...poyoQueueRows, ...toapisQueueRows] as const;

/** The current Queue row for an exact operation key, or undefined when none is eligible. */
export function queueRowFor(key: QueueKey) {
	const row = queueRows.find((row) => sameQueueKey(row.key, key));
	if (!row || "basis" in row) return row;
	// These are Poyo.ai pricing fields. ToAPIs prices the exact request by model.
	return { ...row, rateKey: null, basis: "" };
}
