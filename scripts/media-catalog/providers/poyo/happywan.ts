import {
	happyWanCatalogDigest,
	happyWanMaker,
	happyWanManual,
	happyWanStatus,
	happyWanStatusCurrent,
} from "../../../../src/lib/server/providers/poyo/catalog/video/happywan";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	happyWanInputs,
	poyoHappyWanModels,
} from "../../../../src/lib/shared/media-catalog/poyo-happywan";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import pins from "../../sources/poyo-happywan.json";
import record from "../../sources/sources.json";
import type { BoundSchemas } from "./row-schema";

export const happyWanEvidence = {
	...pins,
	status: happyWanStatus,
	catalog: happyWanCatalogDigest,
	manual: happyWanManual,
	maker: happyWanMaker,
};

// Bind the full schemas, including both branches of duration.anyOf and the default.
// The reviewed operation rule narrows only the generation requests.
export function happyWanSchemaProblem({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	if (!poyoHappyWanModels.some((id) => id === model)) return false;
	return (
		!api ||
		!apiSchema ||
		evidence.catalog?.sha256 !== happyWanInputs.catalog ||
		api.input !== happyWanInputs.rest ||
		sha256(canonicalJson(apiSchema)) !== happyWanInputs.rest ||
		sources.manifest?.[api.spec] !== pins.openapi.sha256 ||
		[pins.modelPage, happyWanManual].some((pin) => sources.pages?.[pin.url]?.sha256 !== pin.sha256)
	);
}

// A source refresh may update the watched sections. Only requalification moves this digest.
const qualifiedEvidence = "f089a9a861b52ba138ab568c6cf639c33603ebe3efa6237beeb4dfcd119af534";

export function happyWanRowReady(row: DerivedRow, operation: string) {
	const refs = row.references;
	if (
		operation === "reference-to-video" &&
		(refs?.wire !== "reference_image_urls" ||
			refs.min !== 1 ||
			refs.max !== 10 ||
			refs.documentedMax !== 50 ||
			!("promised" in refs.order) ||
			refs.hint?.template !== "Image{n}" ||
			refs.hint.first !== 1)
	)
		return false;
	return (
		happyWanStatusCurrent() &&
		sha256(canonicalJson(happyWanEvidence)) === qualifiedEvidence &&
		record.catalog.upstreamSha256 === happyWanCatalogDigest &&
		row.catalog === happyWanInputs.catalog &&
		row.rest === happyWanInputs.rest &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		row.options.some((o) => o.field === "duration" && o.kind === "rule")
	);
}
