import type { ReviewGuidance } from "../image-studio/derived-review";
import { expandRows, type Tabulated } from "./projection-tables";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import { type ImageQueueRow, type QueueKey, sameQueueKey, type ToapisImageRow } from "./queue-row";

/** Expand guidance alongside the operations it describes, without changing signed rows. */
export function expandImageComposer(catalog: {
	poyoImageComposer: TabulatedQueue;
	toapisImageComposer: TabulatedQueue;
	positionedLayer?: ImageQueueRow;
	guidance: Tabulated;
}) {
	const rows = [
		...expandQueueRows<ImageQueueRow>(catalog.poyoImageComposer),
		...expandQueueRows<ToapisImageRow>(catalog.toapisImageComposer),
		...(catalog.positionedLayer ? [catalog.positionedLayer] : []),
	];
	const guidance = expandRows<ReviewGuidance>(catalog.guidance);
	if (guidance.length !== rows.length) throw new Error("Incomplete Image Review guidance.");
	return {
		rows,
		guidanceFor: (key: QueueKey) => guidance[rows.findIndex((row) => sameQueueKey(row.key, key))],
	};
}

/** Resolve a composer row for an exact operation key. */
export function imageQueueRowFor(rows: readonly (ImageQueueRow | ToapisImageRow)[], key: QueueKey) {
	const row = rows.find((row) => sameQueueKey(row.key, key));
	if (!row || "basis" in row) return row;
	// ToAPIs prices the exact request by model and has no separate rate key or basis.
	return { ...row, rateKey: null, basis: "" };
}
