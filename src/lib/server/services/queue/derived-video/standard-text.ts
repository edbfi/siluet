import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import type { RowSchemas } from "../../../../shared/media-catalog/schema";
import { standardTextBounds } from "../../../providers/poyo/catalog/frames/seedance2-text";
import { textFrameEvidence } from "../../../providers/poyo/text-frame-evidence";
import {
	matchesTextFrameIssuer,
	seedance2TextSources,
	standardAutoDigest,
	standardAutoSchema,
	standardFixedDigest,
	type TextFrameIssuer,
	textFrameProfiles,
} from "../../../providers/poyo/text-frame-qualification";

const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

/** Auto has ordinary Save limits, but every choice on the expanded row needs its G14c issuance. */
export function standardTextQualified(
	row: VideoQueueRow,
	schemas: RowSchemas,
	issuers: readonly TextFrameIssuer[],
	ratio: unknown,
) {
	const { contract, ...descriptor } = row;
	if (contract !== standardAutoDigest && contract !== standardFixedDigest) {
		// Held rows and G14b can never offer Auto or 1080p 21:9.
		return (
			ratio !== "auto" &&
			!row.cells?.offered.some(
				(cell) =>
					cell.aspect_ratio === "auto" ||
					(cell.resolution === "1080p" && cell.aspect_ratio === "21:9"),
			)
		);
	}
	const model = "seedance-2";
	const issuer = issuers.find((entry) => entry.model === model && entry.digest === contract);
	if (!issuer || !matchesTextFrameIssuer(issuer, model, contract)) return false;
	for (const source of [schemas.catalog, schemas.rest])
		if (
			!source?.schema ||
			source.sha256 !== standardAutoSchema ||
			sha256(source.schema) !== standardAutoSchema
		)
			return false;

	// Recreate the measured contract from the shipped fields, restoring the two stripped pins.
	const base = sha256({
		...descriptor,
		schemas: { catalog: standardAutoSchema, rest: standardAutoSchema },
	});
	const qualified = sha256({
		contract: base,
		frames: textFrameProfiles[model].frames,
		evidence: textFrameEvidence[model],
	});
	if (contract === standardFixedDigest) return qualified === contract;
	return (
		sha256({
			contract: qualified,
			guides: seedance2TextSources.guides,
			bounds: standardTextBounds,
		}) === contract
	);
}
