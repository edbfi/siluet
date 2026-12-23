import { isDeepStrictEqual } from "node:util";
import type { FrameBound } from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { standardTextBounds } from "../../src/lib/server/providers/poyo/catalog/frames/seedance2-text";
import { textFrameRoute } from "../../src/lib/server/providers/poyo/text-frame-qualification";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "./derived-row";
import { sha256 } from "./project";
import type { GuidePage } from "./providers/poyo/image-guides";
import { guidePages } from "./providers/poyo/row-sources";
import { guidesMatch, seedance2TextSources } from "./providers/poyo/text-auto";
import { rowSchemas, textFrameCandidate } from "./queue-build";

/** Offline G14c candidate. Bind the lower-tier evidence alongside all three 1080p allowances. */
export function standardAutoCandidate(
	row: DerivedRow,
	pages: readonly GuidePage[] = guidePages,
	bounds: readonly FrameBound[] = standardTextBounds,
) {
	const { input, guides } = seedance2TextSources;
	if (
		row.model !== "seedance-2" ||
		row.route !== textFrameRoute ||
		row.catalog !== input ||
		row.rest !== input ||
		!guidesMatch(guides, pages) ||
		!isDeepStrictEqual(bounds, standardTextBounds)
	)
		return;
	const { catalog, rest } = rowSchemas(row);
	if (
		!rest?.schema ||
		[catalog, rest].some(({ schema }) => sha256(canonicalJson(schema)) !== input)
	)
		return;
	const candidate = textFrameCandidate(row, { bounds });
	if (!candidate) return;
	return {
		...candidate,
		contract: sha256(canonicalJson({ contract: candidate.contract, guides, bounds })),
	};
}
