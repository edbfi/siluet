// The server's reader of ToAPIs' composer rows (toapis-queue.json, written by
// `bun run catalog:derive`), until the browser reads them beside Poyo.ai's (G10a T8). No browser
// module imports the projection before then.
import { expandRows, type Tabulated } from "../../../shared/media-catalog/projection-tables";
import {
	type QueueKey,
	sameQueueKey,
	type ToapisImageRow,
} from "../../../shared/media-catalog/queue-row";
import projection from "../../../shared/media-catalog/toapis-queue.json";

/** ToAPIs' composer rows, expanded once from the compact projection. */
const toapisQueueRows = expandRows<ToapisImageRow>(projection as unknown as Tabulated);

/** The ToAPIs composer row for an exact operation key, or undefined when none is typed. */
export function toapisQueueRowFor(key: QueueKey) {
	return toapisQueueRows.find((row) => sameQueueKey(row.key, key));
}
