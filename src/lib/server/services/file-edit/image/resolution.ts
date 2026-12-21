import { allowsBriaGif } from "../../../../shared/image-studio/bria-gif";
import type { derivedWording } from "../../../../shared/image-studio/catalog-review";
import { isBriaWebpKey, isQwenWebpKey } from "../../../../shared/image-studio/local-webp";
import type { ReviewManualPins } from "../../../providers/poyo/review-manuals";
import { d4Blocked } from "../../queue/acknowledgement";
import { type DerivedRows, type ImageContracts, resolveDerived } from "../../queue/derived";
import type { DerivedFileRequest } from "../request";

/**
 * A derived file request's current row, schemas and template, or null when the row is gone or
 * no longer accepts the draft: the shared validation, then both pinned schemas, no defaults.
 */
export function resolveImage(
	live: DerivedFileRequest,
	rows: DerivedRows,
	contracts: ImageContracts,
	wording: typeof derivedWording,
	manualPins?: ReviewManualPins,
) {
	if (live.key.operation === "localized-mask-image-edit") return null;
	const webp = live.files.some(({ stage }) => stage.mime === "image/webp");
	if (webp && (live.slots.length !== 1 || !(isBriaWebpKey(live.key) || isQwenWebpKey(live.key))))
		return null;
	if (
		live.files.some(
			({ stage }) =>
				stage.mime === "image/gif" && !allowsBriaGif(live.key, stage.size, live.slots.length),
		)
	)
		return null;
	const resolved = resolveDerived(live, rows, contracts, manualPins);
	if (!resolved) return null;
	const { row, schemas, request: template, options } = resolved;

	// A blocked disclosure invalidates even a signed request. A missing row instead
	// makes an unused Review stale, so Queue distinguishes the two.
	const gif = live.files.some(({ stage }) => stage.mime === "image/gif");
	const bound = wording(
		row,
		live.draft.options,
		live.draft.references?.length ?? 0,
		gif,
		live.draft.elementViews,
	);
	if (d4Blocked(row.d4, bound.d4, row.key.provider)) return "blocked" as const;
	return {
		row,
		schemas,
		template,
		// Save the reviewed options, including any count supplied by validation.
		options,
		bound,
		qwenWebp: webp && isQwenWebpKey(live.key),
		// Second-role rows bind their counts even with zero guides.
		sources: row.guides
			? { references: live.draft.references?.length ?? 0, guides: live.draft.guides?.length ?? 0 }
			: resolved.sources,
	};
}

export type ResolvedImage = Exclude<ReturnType<typeof resolveImage>, "blocked" | null>;
