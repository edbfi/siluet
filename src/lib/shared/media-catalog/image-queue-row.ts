import type { ReviewGuidance } from "../image-studio/derived-review";
import { expandRows, type Tabulated } from "./projection-tables";
import { expandQueueRows, type TabulatedQueue } from "./queue-fields-projection";
import {
	type ImageQueueOperation,
	type ImageQueueRow,
	type QueueKey,
	sameQueueKey,
	type ToapisImageRow,
} from "./queue-row";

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

/** Try the preferred operations in order. A picker choice cannot disambiguate routes. */
export function imageChoiceRowFor(
	rows: readonly (ImageQueueRow | ToapisImageRow)[],
	provider: QueueKey["provider"],
	model: string,
	...operations: ImageQueueOperation[]
) {
	for (const operation of operations) {
		const matches = rows.filter(
			({ key }) => key.provider === provider && key.model === model && key.operation === operation,
		);
		if (matches.length > 1) return undefined;
		if (matches.length === 1) return withPricing(matches[0]);
	}
}

/** Resolve a composer row for an exact operation key. */
export function imageQueueRowFor(rows: readonly (ImageQueueRow | ToapisImageRow)[], key: QueueKey) {
	return withPricing(rows.find((row) => sameQueueKey(row.key, key)));
}

function withPricing(row: ImageQueueRow | ToapisImageRow | undefined) {
	if (!row || "basis" in row) return row;
	// ToAPIs prices the exact request by model and has no separate rate key or basis.
	return { ...row, rateKey: null, basis: "" };
}
