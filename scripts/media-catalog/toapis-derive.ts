// bun run catalog:derive, ToAPIs half: the browser's picker projection of ToAPIs' text-to-image
// IDs (G10a), from the ledger and each typed page's key verdicts, in the compact format of
// projection-tables.ts. ToAPIs publishes no schema, so its rows come from page descriptors, never
// from derive.ts.
import { writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { ReviewOnlyRow } from "../../src/lib/shared/media-catalog/picker";
import { tabulate } from "../../src/lib/shared/media-catalog/projection-tables";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import type { KeyVerdict } from "../../src/lib/shared/media-catalog/toapis/descriptor";
import { toapisPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";

// What the slice that holds ToAPIs text-to-image admits, from the spec's slice table.
const sliceReason = "ToAPIs text-to-image is not verified yet (G10a)";

/** One plain sentence for a text-to-image verdict that keeps a row Review-only. */
function verdictReason(model: string, verdict: KeyVerdict) {
	if (verdict.state === "unknown" && verdict.question === 2)
		return "ToAPIs does not say where to check this image's status";
	if (verdict.state === "pending" && verdict.reason.startsWith("one output not stated"))
		return "ToAPIs does not document that it returns one image";
	throw new Error(`No picker reason for ToAPIs ${model} (${verdict.state}).`);
}

/**
 * Every ToAPIs text-to-image ID the picker lists, Review-only, in ledger order. Released IDs keep
 * their own entry, and a key a page shows is provider-unsupported is not listed.
 */
export function toapisPickerRows(): ReviewOnlyRow[] {
	const released = new Set<string>(
		releasedOperations
			.filter(({ key }) => key.provider === "toapis")
			.map(({ key }) => `${key.model} ${key.operation}`),
	);
	const verdict = (model: string, operation: string) =>
		toapisPages.find((page) => page.models.includes(model))?.verdicts?.[operation];
	return ledger.providers.toapis.rows
		.filter(
			(row) =>
				row.contract === "documented" &&
				(row.operations as readonly string[]).includes("text-to-image"),
		)
		.flatMap((row) =>
			row.ids.flatMap((model): ReviewOnlyRow[] => {
				if (released.has(`${model} text-to-image`)) return [];
				const operations = row.operations.filter(
					(operation) => verdict(model, operation)?.state !== "unsupported",
				);
				if (!operations.includes("text-to-image")) return [];
				const held = verdict(model, "text-to-image");
				return [
					{
						provider: "toapis",
						model,
						media: "image",
						operations,
						reason: held ? verdictReason(model, held) : sliceReason,
					},
				];
			}),
		);
}

/** Canonical compact JSON with one final newline: media and provider shared, the rest tabled. */
export function renderToapisPicker() {
	return `${canonicalJson(
		tabulate(toapisPickerRows(), {
			shared: { media: "image", provider: "toapis" },
			tables: ["operations", "queue", "reason"],
		}),
	)}\n`;
}

export const toapisPickerPath = new URL(
	"../../src/lib/shared/media-catalog/toapis-picker.json",
	import.meta.url,
);

if (import.meta.main) writeFileSync(toapisPickerPath, renderToapisPicker());
