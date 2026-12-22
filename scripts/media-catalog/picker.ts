// The browser's picker projection of the derived Poyo.ai rows: each row's provider, exact ID,
// media, operations and the one plain reason it is Review-only. `bun run catalog:derive` writes it
// beside poyo-rows.json, in the compact format of projection-tables.ts, so the client never ships
// the whole rows file.
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import { qualifiedLayerMembers } from "../../src/lib/shared/gallery/positioned-layers";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { ReviewOnlyRow } from "../../src/lib/shared/media-catalog/picker-row";
import { poyoLayerRow } from "../../src/lib/shared/media-catalog/poyo-layer";
import { tabulate } from "../../src/lib/shared/media-catalog/projection-tables";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import { assignment } from "./assignment";
import { type DerivedRow, deriveRows } from "./derive";
import { firstHold, holds } from "./holds";
import { type PendingQueueRow, queueProjection } from "./queue";
import { imageReferencesClass } from "./queue-build";

// What each engine slice admits, from the spec's slice table.
const slices: Record<string, string> = {
	G4: "Poyo.ai text-to-image is",
	G5: "Poyo.ai image edits are",
	G6: "closed-schema Poyo.ai images are",
	G7: "Poyo.ai text-to-video is",
	G8: "Poyo.ai frames are",
	G8b: "Poyo.ai image references are",
};

// One plain sentence for each kind of pending reason the deriver or the Queue projection records.
// poyo-rows.json keeps the technical detail.
const pendingReasons: [kind: RegExp, reason: string][] = [
	[/^video guide needs review$/, "Siluet needs to review the updated video guide"],
	[/^video sizes need review$/, "Siluet needs to review the updated video sizes"],
	[/^reference guide needs review$/, "Siluet needs to review the updated reference guide"],
	[
		/^Kling image edit evidence changed$/,
		"Siluet needs to review the changed Kling Image 4.0 edit requirements",
	],
	[
		/^reviewed limits need a new schema review$/,
		"Siluet needs to review this model's limits against Poyo.ai's updated schema",
	],
	[/^not in the pinned catalog$/, "Siluet's copy of Poyo.ai's catalog does not list it"],
	[/^service /, "Poyo.ai runs it as a service Siluet does not call yet"],
	[/^schema uses /, "Poyo.ai's input schema uses forms Siluet does not read yet"],
	[/^required input uses /, "a required input takes a form Siluet does not read yet"],
	[/^D4 contradiction$/, "Poyo.ai's schemas disagree on the filtering field"],
	[/^D4 unknown$/, "the filtering field is not derived yet"],
	[/^D4 refused$/, "Poyo.ai refuses the filtering field"],
	[/^no valid minimal request\b/, "Siluet cannot build a valid request from Poyo.ai's schemas yet"],
	[
		/^output evidence awaits qualification$/,
		"Siluet has not verified how to save this model's result yet",
	],
	[/^no evidence of one output\b/, "Poyo.ai does not document that it returns one image"],
	[
		/^no documented limit: read the model page$/,
		"Siluet has not reviewed this model's prompt limit yet",
	],
	[
		/^Gallery saves none of its output formats$/,
		"Gallery cannot save the image types this model offers",
	],
	[
		/^output format is not a typed enum$/,
		"Siluet cannot read this model's output format option yet",
	],
	[/^no prompt field$/, "Poyo.ai's schema has no prompt field for it"],
	[/^role not quoted$/, "Poyo.ai does not say which frame each image sets"],
	[/^role not quoted: one image$/, "Poyo.ai names a starting frame only beside an ending frame"],
	[/^reference role not quoted$/, "Poyo.ai does not say which image each reference is"],
	[/^no offered cell$/, "Poyo.ai documents no frame size Gallery can save for it"],
	[
		/^it offers no \S+ value Siluet can send$/,
		"Siluet cannot send any value of one of its options yet",
	],
	[
		/^the preselected request does not validate\b/,
		"Siluet cannot build a valid request from Poyo.ai's schemas yet",
	],
];

/** IDs Poyo.ai retired, whose keys are provider unsupported. */
const retired = new Set(retiredPoyoVideoPages.flatMap(({ models }) => models));

/**
 * The first reason a derived row cannot queue yet, in plain words from its own data. A retired ID
 * says so before anything else. Otherwise it starts from the first operation outside the row's
 * queue, or the first operation when every one queues, and reads the row's own pending reason,
 * then that operation's own, then its frame or Save hold, then its output reason, then its Queue
 * refusal, then the slice that holds it.
 */
export function reviewOnlyReason(
	row: DerivedRow,
	pending: readonly PendingQueueRow[] = [],
	queued: readonly string[] = [],
) {
	if (retired.has(row.model)) return "Poyo.ai retired this model";
	const operation =
		row.operations.find((candidate) => !queued.includes(candidate)) ?? row.operations[0];
	if (operation === poyoLayerRow.key.operation && queued.includes(operation))
		return `Siluet supports caps up to ${qualifiedLayerMembers} images, including the base`;
	const queue = pending.find((entry) => entry.operation === operation);
	const hold = firstHold(holds(row, operation));
	const ahead = row.pending[0] ?? row.operationPending?.[operation]?.[0] ?? hold;
	const unqualified = ahead
		? undefined
		: queue?.reason.match(/^class not yet qualified: (.+)$/)?.[1];
	const video = row.media === "video";
	// The image references class is G8b's own input class: its row reads the slice's sentence.
	const sliceClass = unqualified === imageReferencesClass;
	if (unqualified && !sliceClass && !row.outputPending?.[operation])
		return `its ${unqualified} options are not qualified yet (${video ? "G7" : "G4"})`;
	const reason =
		ahead ?? row.outputPending?.[operation] ?? (sliceClass ? undefined : queue?.reason);
	if (reason) {
		// A frame, Save or output hold is already its plain sentence.
		if (reason === hold) return hold;
		const plain = pendingReasons.find(([kind]) => kind.test(reason));
		if (!plain) throw new Error(`No plain reason for ${row.model} (${reason}).`);
		// A video row's output reason names a video, never an image.
		return video ? plain[1].replace("returns one image", "returns one video") : plain[1];
	}
	const label = assignment(
		{ provider: "poyo", model: row.model, route: row.route, operation },
		row.d4.d4,
	);
	if (label.startsWith("P3 · ")) return `planned for Phase 3: ${label.slice(5)}`;
	if (label.startsWith("Q · ")) return `open question: ${label.slice(4)}`;
	const question = label.split(" · Q: ")[1];
	if (question) return `open question: ${question}`;
	if (!Object.hasOwn(slices, label))
		throw new Error(`No picker reason for ${row.model} (${label}).`);
	return `${slices[label]} not verified yet (${label})`;
}

/**
 * Every derived row the picker lists, with its Queue-eligible operations apart from the reason
 * the rest are Review-only. A model with a shipped Poyo.ai operation keeps its own entry.
 */
export function pickerRows(rows = deriveRows()): ReviewOnlyRow[] {
	// A shipped operation keeps its own entry; the model's other operations are listed here (G8:
	// H3 Max's frames).
	const shipped = new Set<string>(
		releasedOperations
			.filter(({ key }) => key.provider === "poyo")
			.map(({ key }) => `${key.model} ${key.operation}`),
	);
	const { rows: eligible, pending } = queueProjection(rows);
	return rows.flatMap((row) => {
		const operations = row.operations.filter(
			(operation) => !shipped.has(`${row.model} ${operation}`),
		);
		if (!operations.length) return [];
		const queue = eligible
			.filter(({ key }) => key.model === row.model)
			.map(({ key }) => key.operation);
		const layer = poyoLayerRow.key;
		if (
			row.model === layer.model &&
			row.route === layer.route &&
			operations.includes(layer.operation)
		)
			queue.push(layer.operation);
		return [
			{
				provider: "poyo" as const,
				model: row.model,
				media: row.media as ReviewOnlyRow["media"],
				operations,
				...(queue.length && { queue }),
				// The first operation outside the queue names the reason, in the row's own order.
				reason: reviewOnlyReason(
					{ ...row, operations },
					pending.filter((entry) => entry.model === row.model),
					queue,
				),
			},
		];
	});
}

/**
 * Canonical compact JSON, with the one final newline the repository's hooks expect, in the compact
 * format (projection-tables.ts): the one provider shared, each repeated reason and operation once
 * in its table.
 */
export function renderPicker(rows?: DerivedRow[]) {
	return `${canonicalJson(
		tabulate(pickerRows(rows), {
			shared: { provider: "poyo" },
			tables: ["media", "operations", "queue", "reason"],
			columns: true,
		}),
	)}\n`;
}

export const pickerPath = new URL(
	"../../src/lib/shared/media-catalog/poyo-picker.json",
	import.meta.url,
);
