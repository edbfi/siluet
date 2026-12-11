import { type ImageQueueRow, type QueueKey, sameQueueKey, type ToapisImageRow } from "./queue-row";

/** Resolve a composer row for an exact operation key. */
export function imageQueueRowFor(rows: readonly (ImageQueueRow | ToapisImageRow)[], key: QueueKey) {
	const row = rows.find((row) => sameQueueKey(row.key, key));
	if (!row || "basis" in row) return row;
	// ToAPIs prices the exact request by model and has no separate rate key or basis.
	return { ...row, rateKey: null, basis: "" };
}
