// Every queued Poyo.ai derived operation has exactly one price disposition: a collected rate (a
// shipped-kind rule, or a table form its row binds, the binding agreeing with the rate's kind) or a
// named entry in unpriced.ts. A queued operation with neither fails here. ToAPIs rows belong to
// G10 and G11.
import { expect, test } from "bun:test";
import { videoQueueRows } from "../../../../src/lib/server/providers/poyo/video-queue.ts";
import { poyoQueueRows as queueRows } from "../../../../src/lib/shared/media-catalog/image-queue.ts";
import { poyoLayerRow } from "../../../../src/lib/shared/media-catalog/poyo-layer.ts";
import type { ReadQueueRow } from "../../../../src/lib/shared/media-catalog/queue-row.ts";
import pinned from "../../../media-catalog/sources/poyo-ecfa180.json";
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

/** A binding of the count alone, which only the shipped per-image tier carries (Flux 3 Klein, Kling 4.0 text). */
const countOnly = (price: ReadQueueRow["price"]) =>
	price !== undefined &&
	price.count !== undefined &&
	price.dims.length === 0 &&
	Object.keys(price).length === 2;

/**
 * Whether the collector prices this row: its rate, with a binding exactly when it is a table (or a
 * count-only one on the per-image tier), a reserve exactly on a maximum table and counted
 * references exactly on a reference table.
 */
function collected(row: Omit<ReadQueueRow, "contract">) {
	const rate = row.rateKey === null ? undefined : rates[row.rateKey];
	if (!rate || rate.kind === "unavailable") return false;
	// The per-image tier takes no other binding.
	if (countOnly(row.price)) return rate.kind === "per-image-by-resolution";
	const { price } = row;
	return (
		tables.includes(rate.kind) === (price !== undefined) &&
		(rate.kind === "per-request-maximum-table") === (price?.maximum === "reserve") &&
		(rate.kind === "per-request-reference-table") === (price?.references !== undefined)
	);
}

/** The queued operations with no disposition, or with both a rate and a named one. */
function undisposed(rows: readonly Omit<ReadQueueRow, "contract">[]) {
	return rows.flatMap((row) => {
		const named = unpricedFor(row.key.model, row.key.operation) !== undefined;
		return collected(row) === named ? [`${row.key.model} ${row.key.operation}`] : [];
	});
}

const queued: readonly Omit<ReadQueueRow, "contract">[] = [
	...queueRows,
	...videoQueueRows,
	poyoLayerRow,
];

test("every queued Poyo.ai operation has exactly one price disposition", () => {
	// G8 T4 queues H3 Max's two frame operations, T5 six more, T6 21 and T7 seven, each priced by
	// its own form.
	// G8b T5 queues H3 Max's references, whose price is unknown until Poyo.ai publishes it.
	// T6 queues five more: four priced by forms and Grok, whose formula is unstated.
	// T7 queues four more, each priced by its form.
	// The Kling ordered pair adds one operation with its own per-image rate.
	// Vendor frame bounds queue three text keys, each priced by its form: Runway Gen-4.5, Seedance
	// 1.0 Pro and Wan 2.6. Model-page one-output notes then queue Kling 2.5 Turbo Pro and 2.6,
	// and Seedream 5.0 Pro's text and edit, each at its fixed charge per request. Wan 3.0's two
	// reference keys then queue on Alibaba Cloud's ratio, priced by their text siblings' forms.
	// Seedance 1.5 Pro's three priced operations left at its retirement (31c3c39). One-output notes
	// then queue seven (2026-12-10): Kling 3.0 Standard's and Pro's text, each priced by its form;
	// MAGI-2's and both Kling 3.0 Turbo tiers' text, whose flat per-second rate no shipped kind
	// quotes; and Nano Banana 3's text and edit, whose catalog and model page disagree on its rates.
	// Veo 3.1 Fast's and Quality's four priced operations left at their retirement (2026-12-10).
	// Lifting the WebM example holds (2026-12-10) queues four text keys, each priced by its form:
	// Veo 3.1 Fast, Quality and Lite Official and Omni Flash. Host documentation's frame sizes
	// (2026-12-10) queue six, each priced by its form: Kling O3 Standard's and Pro's and Hailuo 02's
	// text, and Seedance 2.0's, 2.0 Mini's and 2.5's reference modes.
	// Wan 2.2 Fast and both Flux 3.1 text keys, both Seedance 2.5 frame keys and the
	// Flux 3.1 starting frame and reference mode each have an operation-specific rate.
	// MAGI-2 adds its unpriced reference operation.
	// Layerize adds one operation with its own maximum price.
	// Image Translator adds one fixed price per request.
	// HappyWan Standard and Prime add eight output rates.
	// Kling 4.0 adds four generation rates.
	expect(queued.length).toBe(178);
	expect(derivedOperations).toHaveLength(queued.length);
	expect(collected(poyoLayerRow)).toBe(true);
	expect(undisposed(queued)).toEqual([]);
	// Every row carries its rate key: the bare model for text, `<model>:<operation>` otherwise.
	expect(queued.filter(({ rateKey }) => rateKey === null)).toEqual([]);
	expect(queued.filter(collected)).toHaveLength(157);
	expect(queued.filter((row) => !collected(row))).toHaveLength(21);
});

test("the maximum rows are exactly Flare and Sunburst's reserves and ideogram-v4.6-edit at auto", () => {
	const maximum = queued.flatMap((row) =>
		row.price?.maximum === "reserve" ||
		row.fields.some(({ billedTier }) => typeof billedTier?.auto === "object")
			? [`${row.key.model} ${row.key.operation}`]
			: [],
	);
	expect(maximum.sort()).toEqual([
		"gpt-image-2.5-flare text-to-image",
		"gpt-image-2.5-sunburst text-to-image",
		"gpt-image-2.6-flare text-to-image",
		"gpt-image-2.6-sunburst text-to-image",
		"ideogram-v4.6-edit reference-image-edit",
	]);
});

test("a new queued operation without a rate or a named disposition fails the guard", () => {
	const text = queueRows.find(({ key }) => key.operation === "text-to-image") as ReadQueueRow;
	const added = { ...text, key: { ...text.key, model: "new-model" }, rateKey: "new-model" };
	expect(undisposed([added])).toEqual(["new-model text-to-image"]);
	const edit = {
		...text,
		key: { ...text.key, model: "new-model", operation: "reference-image-edit" as const },
		rateKey: "new-model:reference-image-edit",
	};
	expect(undisposed([edit])).toEqual(["new-model reference-image-edit"]);
	// A rate whose binding disagrees with its kind is no disposition either.
	const flare = queueRows.find(({ key }) => key.model === "gpt-image-2.5-flare") as ReadQueueRow;
	const { maximum: _, ...exact } = flare.price ?? { dims: [] };
	expect(undisposed([{ ...flare, price: exact }])).toEqual(["gpt-image-2.5-flare text-to-image"]);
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

test("H3 Max's reference mode is unknown until Poyo.ai publishes a usable token formula (G8b)", () => {
	expect(unpricedFor("h3-max", "reference-to-video")).toMatchObject({
		slice: "until published",
		reason:
			"H3 Max bills reference tokens that Poyo.ai computes on its server and never takes from the request, so its price is unknown until Poyo.ai publishes a usable token formula or rate.",
	});
});

test("MAGI-2 and Kling 3.0 Turbo stay unpriced because the catalog gives no resolution table to read", () => {
	// MAGI-2: "duration * credits_per_second"; Turbo: `dynamic`, "duration * 17" and "* 22".
	for (const model of ["magi-2", "kling-3.0-turbo/standard", "kling-3.0-turbo/pro"])
		expect([model, unpricedFor(model, "text-to-video")]).toMatchObject([
			model,
			{
				slice: "until its kind ships",
				reason:
					"Poyo.ai's catalog bills it at one rate per second of video, with no resolution table for Siluet to read, so its price is unknown.",
			},
		]);
});
