import {
	happyWanCatalogDigest,
	happyWanMaker,
	happyWanManual,
	happyWanReferencesMatch,
	happyWanStatus,
	happyWanStatusCurrent,
} from "../../../../src/lib/server/providers/poyo/catalog/video/happywan";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	happyWanInputs,
	isHappyWanReference,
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

// A catalog-only re-pin must reproduce the prior digest with the old catalog hash.
// Changes to the reviewed evidence require requalification.
const qualifiedEvidence = "0221e256978949349df79e5dc3cf72406091ad274229ff45f3eb2068f97162a8";

export function happyWanRowReady(row: DerivedRow, operation: string) {
	const standard = isHappyWanReference({
		provider: "poyo",
		model: row.model,
		route: row.route,
		operation,
	});
	if (
		operation === "reference-to-video" &&
		(!happyWanReferencesMatch(row.references, standard) ||
			!row.inputs.includes("reference_image_urls") ||
			(standard && !row.inputs.includes("reference_audio_urls")))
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
