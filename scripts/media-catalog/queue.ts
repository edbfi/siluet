// The Queue projections of the derived Poyo.ai rows. `bun run catalog:derive` writes
// src/lib/shared/media-catalog/poyo-queue.json, the image rows the browser's composer and Review
// read (without the fields only the deriver reads and the contract digests), in the compact
// format of projection-tables.ts;
// src/lib/server/providers/poyo/image-contracts.json, those digests, which the server binds;
// src/lib/server/providers/poyo/video-queue.json,
// the whole text-to-video rows the server reads, and
// src/lib/shared/media-catalog/poyo-video-queue.json, only what the video composer reads of them,
// in the compact format of projection-tables.ts;
// and src/lib/server/providers/poyo/queue-schemas.json, the schemas the server re-validates each
// request against. A row joins only when every static Queue condition holds; any other row is
// pending with the first condition it fails.

import { qualifiedExtReferences } from "../../src/lib/server/providers/toapis/video/seedance-ext";
import { qualifiedMiniReferences } from "../../src/lib/server/providers/toapis/video-rows";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { queueingD4 } from "../../src/lib/shared/media-catalog/eligibility";
import { tabulateQueue } from "../../src/lib/shared/media-catalog/queue-fields-projection";
import {
	type ComposerCells,
	type ImageQueueRow,
	isVideoQueueOperation,
	type QueueKey,
	type QueueProjection,
	type QueueRow,
	type VideoQueueOperation,
	videoQueueOperations,
} from "../../src/lib/shared/media-catalog/queue-row";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import type { Schema } from "../../src/lib/shared/media-catalog/schema";
import { toapisVideoRows } from "../../src/lib/shared/media-catalog/toapis-video-rows";
import { compactVideoCells } from "../../src/lib/shared/media-catalog/video-cells-projection";
import type { VideoComposerRow } from "../../src/lib/shared/media-catalog/video-queue";
import { offersCell } from "../../src/lib/shared/video-studio/cells";
import { type DerivedRow, deriveRows } from "./derive";
import { type BuiltQueueRow, queueRow, rowSchemas, shippedRow } from "./queue-build";
import record from "./sources/sources.json";

export { imagePromptEnvelope, queueRow } from "./queue-build";

/**
 * The operations the projection offers: text-to-image (G4), reference edits (G5), background
 * removal (G6), text-to-video (G7) and the frame operations (G8).
 */
const operations = [
	"text-to-image",
	"reference-image-edit",
	"image-background-removal",
	"image-translation",
	"sequential-image-set",
	...videoQueueOperations,
] as const;
const video = (row: { key: { operation: string } }) => isVideoQueueOperation(row.key.operation);
// Each released Poyo.ai operation keeps its reviewed descriptor and shipped Queue path; the
// model's other operations derive (G8: H3 Max's frames beside its shipped text).
const released = new Set<string>(
	releasedOperations
		.filter(({ key }) => key.provider === "poyo")
		.map(({ key }) => `${key.model} ${key.operation}`),
);
const queueing = new Set(queueingD4);

export type PendingQueueRow = { model: string; operation: string; reason: string };

/** Every derived row's provider and route, stated once in each browser projection's `shared`. */
const sharedKey: Pick<QueueKey, "provider" | "route"> = {
	provider: "poyo",
	route: "POST /api/generate/submit",
};

/**
 * Every Queue-eligible key, and why each other candidate is pending. Without `largest`, each row
 * keeps its pre-G16 start, which tests compare against.
 */
export function queueProjection(rows: DerivedRow[] = deriveRows(), largest = true) {
	const eligible: BuiltQueueRow[] = [];
	const pending: PendingQueueRow[] = [];
	for (const row of rows) {
		if ((row.media !== "image" && row.media !== "video") || !queueing.has(row.d4.d4)) continue;
		for (const operation of operations) {
			if (!row.operations.includes(operation) || released.has(`${row.model} ${operation}`))
				continue;
			const made = queueRow(row, operation, { largest });
			if (typeof made === "string") pending.push({ model: row.model, operation, reason: made });
			else eligible.push(made);
		}
	}
	return {
		revision: record.catalog.revision,
		publishedAt: record.catalog.publishedAt,
		rows: eligible,
		pending,
	};
}

/**
 * A queue projection's image rows as the browser reads them, whole: without their contract
 * digests, which only the server reads (`image-contracts.json`), and the output fields the
 * browser never reads (`formats`, `gallery`).
 */
export function shippedImageRowsOf({ rows }: { rows: readonly BuiltQueueRow[] }): ImageQueueRow[] {
	return rows
		.filter((row) => !video(row))
		.map((row) => {
			const {
				contract: _contract,
				formats: _formats,
				gallery: _gallery,
				...shipped
			} = shippedRow(row);
			return shipped as ImageQueueRow;
		});
}

/**
 * Canonical compact JSON of the browser's image queue rows, with one final newline, in the
 * compact format (projection-tables.ts): Poyo.ai's provider and route once in `shared`, each
 * repeated value once in its table, and each row as an array in `columns` order.
 */
export function renderQueue(rows?: DerivedRow[]) {
	const projection = queueProjection(rows);
	const { revision, publishedAt } = projection;
	const tabulated = tabulateQueue(shippedImageRowsOf(projection), {
		shared: { key: sharedKey },
		tables: [
			"basis",
			"combinations",
			"count",
			"d4",
			"key.operation",
			"price",
			"prompt",
			"references",
		],
	});
	return `${canonicalJson({ revision, publishedAt, ...tabulated })}\n`;
}

/**
 * Canonical compact JSON of each image row's contract digest by `<model> <operation>`, with one
 * final newline: the server binds it into Review and the claim; the browser never reads it.
 */
export function renderImageContracts(rows?: DerivedRow[]) {
	const { rows: eligible } = queueProjection(rows);
	return `${canonicalJson(
		Object.fromEntries(
			eligible
				.filter((row) => !video(row))
				.map((row) => [`${row.key.model} ${row.key.operation}`, row.contract]),
		),
	)}\n`;
}

function videoProjection(rows?: DerivedRow[]): QueueProjection<VideoQueueOperation> {
	const { revision, publishedAt, rows: eligible } = queueProjection(rows);
	return {
		revision,
		publishedAt,
		rows: eligible.filter(video).map(shippedRow) as QueueProjection<VideoQueueOperation>["rows"],
	};
}

/** Canonical compact JSON of the server's whole text-to-video queue rows, with one final newline. */
export function renderVideoQueue(rows?: DerivedRow[]) {
	return `${canonicalJson(videoProjection(rows))}\n`;
}

/**
 * A server row as the browser's composer reads it: its key, prompt, fields, combinations, offered
 * cells, a frame row's slot roles, and whether it follows its starting frame. The held cells,
 * Save limit, D4 state, fixed values, rate keys and contract digest
 * stay on the server; the digest was taken over the whole row.
 */
export function composerRow({
	key,
	prompt,
	fields,
	combinations,
	cells,
	frames,
	following,
	localFrames,
	references,
	fixed = {},
}: QueueRow<VideoQueueOperation>): VideoComposerRow {
	// A fixed frame field never reaches the browser's cells (G8, decision 8): the composer reads
	// only the fields it offers, and the server merges the fixed values back before it checks a cell.
	const kept = cells?.fields.filter((wire) => !Object.hasOwn(fixed, wire)) ?? [];
	const offered = [
		...new Map(
			(cells?.offered ?? []).map((cell) => {
				const picked = Object.fromEntries(kept.map((wire) => [wire, cell[wire]]));
				return [canonicalJson(picked), picked];
			}),
		).values(),
	];
	return {
		key,
		prompt,
		fields,
		combinations,
		...(cells && kept.length && { cells: { fields: kept, offered } }),
		// The composer names each frame field by its role; the wire, index and quote stay on the server.
		...(frames && { frames: frames.map(({ role }) => ({ role })) }),
		// Whether the clip follows its starting frame sets the composer's framing note.
		...(following && { following }),
		// The composer offers a local file beside each frame link (G8c).
		...(localFrames && { localFrames }),
		// A reference row's count, and its order and hint where it has a hint (G8b): the composer
		// reads the order only beside a hint. Its wire and documented maximum stay on the server, and
		// so does any unknown-price reason.
		...(references && {
			references: {
				min: references.min,
				max: references.max,
				...(references.hint && { order: references.order, hint: references.hint }),
			},
		}),
	};
}

/**
 * Canonical compact JSON of the browser's text-to-video composer rows, with one final newline, in
 * the compact format (projection-tables.ts): Poyo.ai's provider and route and the empty
 * combinations once, and each repeated value once in its table.
 */
export function renderVideoComposer(rows?: DerivedRow[]) {
	return renderVideoComposerProjection(videoProjection(rows));
}

export function renderVideoComposerProjection({
	revision,
	publishedAt,
	rows: queued,
}: QueueProjection<VideoQueueOperation>) {
	return `${canonicalJson({
		revision,
		publishedAt,
		...tabulateVideoComposer(queued.map(composerRow), { combinations: [], key: sharedKey }),
	})}\n`;
}

/** The ToAPIs composer keeps the same fields and choices, with only offered frame cells. */
export function renderToapisVideoComposer() {
	const rows: readonly VideoComposerRow[] = toapisVideoRows;
	const offeredRows = rows
		.map(qualifiedMiniReferences)
		.map(qualifiedExtReferences)
		.map(({ cells, ...row }) => ({
			...row,
			...(cells && {
				cells: {
					fields: cells.fields,
					offered: cells.offered.filter((cell) => offersCell(cells, cell)),
				},
			}),
		}));
	return `${canonicalJson(
		tabulateVideoComposer(
			offeredRows,
			{ key: { provider: "toapis", route: "POST /v1/videos/generations" } },
			["combinations"],
		),
	)}\n`;
}

function tabulateVideoComposer(
	rows: readonly VideoComposerRow[],
	shared: Readonly<Record<string, unknown>>,
	columns: readonly string[] = [],
) {
	const { tables, ...tabulated } = tabulateQueue(rows, {
		shared,
		tables: ["cells", ...columns, "frames", "key.model", "key.operation", "prompt", "references"],
	});
	const { cells, ...otherTables } = tables ?? {};
	return {
		...tabulated,
		tables: otherTables,
		...(cells && { cellTable: compactVideoCells(cells as readonly ComposerCells[]) }),
	};
}

/** Canonical compact JSON of the server's schemas for each queue row, with one final newline. */
export function renderQueueSchemas(rows?: DerivedRow[]) {
	const derived = rows ?? deriveRows();
	const { rows: eligible } = queueProjection(derived);
	const bound: Record<string, { catalog: string; rest: string | null }> = {};
	const schemas: Record<string, Schema> = {};
	for (const entry of eligible) {
		const row = derived.find((candidate) => candidate.model === entry.key.model) as DerivedRow;
		const pinned = rowSchemas(row);
		bound[`${entry.key.model} ${entry.key.operation}`] = {
			catalog: pinned.catalog.sha256,
			rest: pinned.rest?.sha256 ?? null,
		};
		schemas[pinned.catalog.sha256] = pinned.catalog.schema;
		if (pinned.rest) schemas[pinned.rest.sha256] = pinned.rest.schema;
	}
	return `${canonicalJson({ rows: bound, schemas })}\n`;
}

export const queuePath = new URL(
	"../../src/lib/shared/media-catalog/poyo-queue.json",
	import.meta.url,
);
export const videoQueuePath = new URL(
	"../../src/lib/server/providers/poyo/video-queue.json",
	import.meta.url,
);
export const videoComposerPath = new URL(
	"../../src/lib/shared/media-catalog/poyo-video-queue.json",
	import.meta.url,
);
export const toapisVideoComposerPath = new URL(
	"../../src/lib/shared/media-catalog/toapis-video-queue.json",
	import.meta.url,
);
export const imageContractsPath = new URL(
	"../../src/lib/server/providers/poyo/image-contracts.json",
	import.meta.url,
);
export const queueSchemasPath = new URL(
	"../../src/lib/server/providers/poyo/queue-schemas.json",
	import.meta.url,
);
