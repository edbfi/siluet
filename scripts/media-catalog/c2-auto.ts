import { isDeepStrictEqual } from "node:util";
import { c2Key } from "../../src/lib/server/providers/poyo/c2-qualification";
import type { FrameBound } from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	c2TextBounds,
	flashGrid,
} from "../../src/lib/server/providers/poyo/catalog/frames/flash-text";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../src/lib/shared/media-catalog/queue-row";
import { deriveRows } from "./derive";
import type { DerivedRow } from "./derived-row";
import { sha256 } from "./project";
import type { GuidePage } from "./providers/poyo/image-guides";
import { guidePages } from "./providers/poyo/row-sources";
import { guidesMatch } from "./providers/poyo/text-auto";
import { queueRow, rowSchemas, shippedRow } from "./queue-build";

// Read 2026-12-23. The manual (36–40, 170–189) and model page (20–25, 59–65)
// list Auto. Infer prompt-based selection from BytePlus's 2.5 column (506–570).
const input = "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921";
export const c2AutoEvidence = {
	guides: [
		{
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md",
			sha256: "33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946",
		},
		{
			url: "https://poyo.ai/models/seedance-2-5/llms.txt",
			sha256: "de4e7d0415c404db21eb1753e1faee18a9aad8f4d22a9d886f363a3117f76a22",
		},
		flashGrid,
	],
	bounds: c2TextBounds,
};

/** Offline only. Derive both rows before the C2 projection. Keep the 720p control
 * even though Auto comes first in the provider's ratio list. */
export function c2AutoRow({
	row = deriveRows().find((row) => row.model === c2Key.model),
	pages = guidePages,
	bounds = c2TextBounds,
}: {
	row?: DerivedRow;
	pages?: readonly GuidePage[];
	bounds?: readonly FrameBound[];
} = {}) {
	if (
		!row ||
		row.model !== c2Key.model ||
		row.route !== c2Key.route ||
		row.catalog !== input ||
		row.rest !== input ||
		!guidesMatch(c2AutoEvidence.guides, pages) ||
		!isDeepStrictEqual(bounds, c2TextBounds)
	)
		return;
	const { catalog, rest } = rowSchemas(row);
	if (
		!rest?.schema ||
		[catalog, rest].some(({ schema }) => sha256(canonicalJson(schema)) !== input)
	)
		return;
	const fixed = queueRow(row, c2Key.operation, { qualification: null, pages });
	const expanded = queueRow(row, c2Key.operation, {
		qualification: null,
		pages,
		records: { bounds },
	});
	if (typeof fixed === "string" || typeof expanded === "string") return;
	const { contract: _, ...descriptor } = expanded;
	const contract = { ...descriptor, fields: fixed.fields };
	return shippedRow({
		...contract,
		contract: sha256(canonicalJson({ contract, evidence: c2AutoEvidence })),
	}) as VideoQueueRow;
}
