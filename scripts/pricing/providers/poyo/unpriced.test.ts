// Every queued Poyo.ai derived operation has exactly one price disposition: a collected rate (a
// shipped-kind rule, or a table form its row binds) or a named entry in unpriced.ts. A queued
// operation with neither fails here. ToAPIs rows belong to G10 and G11.
import { expect, test } from "bun:test";
import { videoQueueRows } from "../../../../src/lib/server/providers/poyo/video-queue.ts";
import { queueRows } from "../../../../src/lib/shared/media-catalog/image-queue.ts";
import type { QueueRow } from "../../../../src/lib/shared/media-catalog/queue-row.ts";
import pinned from "../../../media-catalog/sources/poyo-ec73207.json";
import { derivedOperations, normalizeRates } from "./catalog.ts";
import { unpriced, unpricedFor } from "./unpriced.ts";

/** The pinned catalog as the collector reads it, padded to its 200-row floor. */
const catalog = JSON.stringify({
	schema_version: "v1-ec7320720913",
	has_more: false,
	next_cursor: null,
	items: [
		// Every catalog row has an output schema; the pinned file keeps only what the deriver reads.
		...pinned.entries.map((entry) => ({ output_schema: { type: "object" }, ...entry })),
		...Array.from({ length: 200 }, (_, index) => ({
			model_id: `padding-${index}`,
			input_schema: { type: "object" },
			output_schema: { type: "object" },
			billing: { type: "unsupported" },
		})),
	],
});
const { rates } = normalizeRates(catalog, () => {}, derivedOperations);
const tables = [
	"per-request-table",
	"per-second-table",
	"per-request-maximum-table",
	"per-request-reference-table",
];

/** Whether the collector prices this row: its rate, with a binding exactly when it is a table. */
function collected(row: QueueRow) {
	const rate = row.rateKey === null ? undefined : rates[row.rateKey];
	if (!rate || rate.kind === "unavailable") return false;
	return tables.includes(rate.kind) === (row.price !== undefined);
}

/** The queued operations with no disposition, or with both a rate and a named one. */
function undisposed(rows: readonly QueueRow[]) {
	return rows.flatMap((row) => {
		const named = unpricedFor(row.key.model, row.key.operation) !== undefined;
		return collected(row) === named ? [`${row.key.model} ${row.key.operation}`] : [];
	});
}

const queued: readonly QueueRow[] = [...queueRows, ...videoQueueRows];

test("every queued Poyo.ai operation has exactly one price disposition", () => {
	expect(queued.length).toBeGreaterThan(0);
	expect(undisposed(queued)).toEqual([]);
	// Edits carry no rate key: each is named.
	for (const row of queued.filter(({ rateKey }) => rateKey === null))
		expect([row.key.model, unpricedFor(row.key.model, row.key.operation)?.slice]).not.toEqual([
			row.key.model,
			undefined,
		]);
});

test("a new queued operation without a rate or a named disposition fails the guard", () => {
	const text = queueRows.find(({ key }) => key.operation === "text-to-image") as QueueRow;
	const added = { ...text, key: { ...text.key, model: "new-model" }, rateKey: "new-model" };
	expect(undisposed([added])).toEqual(["new-model text-to-image"]);
	const edit = {
		...text,
		key: { ...text.key, operation: "reference-image-edit" as const },
		rateKey: null,
	};
	expect(undisposed([edit])).toEqual([`${text.key.model} reference-image-edit`]);
});

test("no named disposition names an operation that is not queued", () => {
	const keys = new Set(queued.map(({ key }) => `${key.model} ${key.operation}`));
	for (const entry of unpriced)
		for (const model of entry.models)
			for (const operation of entry.operations)
				expect([model, operation, keys.has(`${model} ${operation}`)]).toEqual([
					model,
					operation,
					true,
				]);
});
