// The browser's and the server's reader of the derived Queue rows (poyo-queue.json, in the compact
// format of projection-tables.ts). The deriver never imports it: it writes the projection this
// module reads. Released operations stay in the registry; a derived row resolves only here.
import projection from "./poyo-queue.json";
import toapisProjection from "./toapis-queue.json";

export { toapisProjection };

import { expandRows, type Tabulated } from "./projection-tables";
import {
	type ImageQueueOperation,
	type ImageQueueRow,
	type QueueKey,
	type QueueProjection,
	sameQueueKey,
	type ToapisImageRow,
} from "./queue-row";

const queue = projection as unknown as Omit<
	QueueProjection<ImageQueueOperation, ImageQueueRow>,
	"rows"
> &
	Tabulated;

/** The pinned catalog revision the Queue rows derive from. */
export const queueRevision = queue.revision;
/** The date Poyo.ai published that revision. */
export const queueRevisionDate = queue.publishedAt.slice(0, 10);
/** The Queue rows, expanded once from the compact projection. */
export const poyoQueueRows: readonly ImageQueueRow[] = expandRows<ImageQueueRow>(queue);

export const toapisQueueRows = expandRows<ToapisImageRow>(toapisProjection as unknown as Tabulated);
export const queueRows = [...poyoQueueRows, ...toapisQueueRows] as const;

/** The current Queue row for an exact operation key, or undefined when none is eligible. */
export function queueRowFor(key: QueueKey) {
	const row = queueRows.find((row) => sameQueueKey(row.key, key));
	if (!row || "basis" in row) return row;
	return { ...row, rateKey: null, basis: row.page.sha256 };
}
