import { allowsBriaGif } from "../../../../shared/image-studio/bria-gif";
import type { derivedWording } from "../../../../shared/image-studio/catalog-review";
import { buildDerivedFor, validateDerivedDraft } from "../../../../shared/image-studio/derived";
import { isBriaWebpKey, isQwenWebpKey } from "../../../../shared/image-studio/local-webp";
import type { ContractedImageRow } from "../../../../shared/media-catalog/queue-row";
import { d4Blocked } from "../../queue/acknowledgement";
import { type DerivedRows, type ImageContracts, validDerivedBody } from "../../queue/derived";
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
) {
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
	const found = rows.row(live.key);
	const schemas = rows.schemas(live.key);
	const contract = contracts(live.key);
	if (!found || !schemas || !contract) return null;
	const row: ContractedImageRow = { ...found, contract };
	const validated = validateDerivedDraft(row, live.draft);
	if (!validated.ok) return null;
	const template = buildDerivedFor(row, validated.draft);
	if (!validDerivedBody(live.key, schemas, template)) return null;

	// A blocked disclosure invalidates even a signed request. A missing row instead
	// makes an unused Review stale, so Queue distinguishes the two.
	const gif = live.files.some(({ stage }) => stage.mime === "image/gif");
	const bound = wording(row, live.draft.options, undefined, gif);
	if (d4Blocked(row.d4, bound.d4, row.key.provider)) return "blocked" as const;
	return {
		row,
		schemas,
		template,
		// Save the reviewed options, including any count supplied by validation.
		options: validated.draft.options,
		bound,
		qwenWebp: webp && isQwenWebpKey(live.key),
		// Second-role rows bind their counts even with zero guides.
		sources: row.guides
			? { references: live.draft.references?.length ?? 0, guides: live.draft.guides?.length ?? 0 }
			: undefined,
	};
}

export type ResolvedImage = Exclude<ReturnType<typeof resolveImage>, "blocked" | null>;
