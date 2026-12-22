// bun run catalog:derive: turns both Poyo.ai projections, the ledger and the reviewed rules
// into src/lib/shared/media-catalog/poyo-rows.json. Derived rows are data: nothing here makes a
// row Queue-eligible. Verified representatives keep their reviewed descriptors; the deriver
// only cross-checks them and fails on any disagreement.
import { writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { firstFrameEvidenceProblems } from "./first-frame-evidence";
import { sha256 } from "./project";
import { deriveRow } from "./providers/poyo/derive-row";
import { qualifierProblems } from "./providers/poyo/qualifiers";
import type { CatalogEntry } from "./providers/poyo/row-sources";
import { checkClipEvidence, crossCheck, staleBindings } from "./providers/poyo/verification";
import catalog from "./sources/poyo-51e1b35.json";
import record from "./sources/sources.json";
import { verifiedOptions } from "./verified";

export type { DerivedOption, DerivedRow, Domain } from "./derived-row";
export {
	excludedOn,
	narrowedDomain,
	offeredDomain,
	sizeScopedTiers,
	undocumentedTierValues,
} from "./domains";
export {
	type CatalogEntry,
	type LedgerRow,
	pinned,
	type RowSources,
} from "./providers/poyo/row-sources";
export { deriveRow, qualifierProblems, staleBindings };

/**
 * Refuses a pinned model ID holding `:`, which separates a model from its operation in a scoped
 * rate key (`<model>:<operation>`), so a scoped key can never equal a bare one.
 */
export function refuseScopedIds(ids: readonly string[]) {
	const scoped = ids.find((id) => id.includes(":"));
	if (scoped) throw new Error(`${scoped} holds ":", which scoped rate keys reserve.`);
}

/** Every documented Poyo.ai ledger ID, as one derived row per exact ID. */
export function deriveRows(
	ledgerRows: typeof ledger.providers.poyo.rows = ledger.providers.poyo.rows,
) {
	refuseScopedIds(catalog.entries.map((entry) => entry.model_id));
	const entries = new Map(
		catalog.entries.map((entry) => [entry.model_id, entry as unknown as CatalogEntry]),
	);
	const rows = ledgerRows
		.filter((row) => row.contract === "documented")
		.flatMap((row) => row.ids.map((model) => deriveRow(row, model, entries.get(model))));
	rows.sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
	const repeated = rows.find((row, index) => index > 0 && rows[index - 1].model === row.model);
	if (repeated) throw new Error(`${repeated.model} is documented in more than one ledger row.`);
	crossCheck(rows, verifiedOptions(rows));
	if (ledgerRows === ledger.providers.poyo.rows) {
		const stale = [...staleBindings(rows), ...firstFrameEvidenceProblems(rows)];
		if (stale.length)
			throw new Error(
				`Reviewed overrides, exclusions, notes, rules or dispositions bind to no row or page (re-review them): ${stale.join(", ")}`,
			);
	}
	const problems = qualifierProblems();
	if (problems.length)
		throw new Error(`Unreviewed qualifiers in shared schemas:\n${problems.join("\n")}`);
	return rows;
}

/** Canonical compact JSON, with the one final newline the repository's hooks expect. */
export function renderRows() {
	const rows = deriveRows();
	checkClipEvidence(rows);
	return `${canonicalJson({
		catalog: { revision: record.catalog.revision, sha256: record.catalog.projectionSha256 },
		openapi: { date: record.openapi.date, sha256: record.openapi.projectionSha256 },
		rows,
	})}\n`;
}

export const rowsPath = new URL(
	"../../src/lib/shared/media-catalog/poyo-rows.json",
	import.meta.url,
);

if (import.meta.main) {
	const rows = renderRows();
	writeFileSync(rowsPath, rows);
	console.log(`poyo-rows.json ${sha256(rows)} (${rows.length} bytes)`);
	// The picker projection reads the coverage assignments, which import this module.
	const { pickerPath, renderPicker } = await import("./picker");
	const picker = renderPicker();
	writeFileSync(pickerPath, picker);
	console.log(`poyo-picker.json ${sha256(picker)} (${picker.length} bytes)`);
	const { formatsPath, renderFormats } = await import("./formats");
	const formats = renderFormats();
	writeFileSync(formatsPath, formats);
	console.log(`poyo-formats.json ${sha256(formats)} (${formats.length} bytes)`);
	const {
		imageContractsPath,
		queuePath,
		queueSchemasPath,
		renderImageContracts,
		renderQueue,
		renderQueueSchemas,
		renderToapisVideoComposer,
		renderVideoComposer,
		renderVideoQueue,
		toapisVideoComposerPath,
		videoComposerPath,
		videoQueuePath,
	} = await import("./queue");
	const { renderReviewManuals, reviewManualsPath } = await import("./review-manuals");
	for (const [path, text, name] of [
		[queuePath, renderQueue(), "poyo-queue.json"],
		[imageContractsPath, renderImageContracts(), "image-contracts.json"],
		[videoQueuePath, renderVideoQueue(), "video-queue.json"],
		[reviewManualsPath, renderReviewManuals(), "review-manuals.json"],
		[videoComposerPath, renderVideoComposer(), "poyo-video-queue.json"],
		[toapisVideoComposerPath, renderToapisVideoComposer(), "toapis-video-queue.json"],
		[queueSchemasPath, renderQueueSchemas(), "queue-schemas.json"],
	] as const) {
		writeFileSync(path, text);
		console.log(`${name} ${sha256(text)} (${text.length} bytes)`);
	}
}
