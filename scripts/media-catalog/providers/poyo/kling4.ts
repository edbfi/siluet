import { kling4BillingBasis } from "../../../../src/lib/server/providers/poyo/catalog/video/kling4";
import {
	kling4Schemas,
	klingGeneration,
} from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { poyoLayerEvidence } from "../../../../src/lib/server/providers/poyo/layer-evidence";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import pages from "../../sources/poyo-kling4.json";
import record from "../../sources/sources.json";
import type { BoundSchemas } from "./row-schema";

// Full stable pages for the four generation keys. The maker explicitly names both frame roles.
export const kling4Evidence = {
	model: pages.klingModel,
	manual: pages.klingManual,
	api: pages.klingAPI,
	guide: pages.klingGuide,
	frames: pages.klingFrames,
	prompt: pages.klingPrompt,
	references: pages.klingOmni,
	status: { ...poyoLayerEvidence.status, quotes: pages.klingStatusQuotes },
};

const referenceQuotes = {
	manual: ["Images inside a subject count as one subject."],
	api: [
		'"image-subject": {',
		'"@Element1 walks through the city square shown in @Image1."',
		'"https://example.com/square.png"',
		'"https://example.com/character-front.png"',
		'"https://example.com/character-side.png"',
	],
};
// A catalog-only re-pin must reproduce the prior digest with the old catalog hash.
// Changes to the reviewed evidence require requalification.
const qualifiedEvidence = {
	text: "0f67d7e86f2e4310c19f99109f579a8dc3f0d028d683a0a6c6f34f31159c5026",
	frames: "16b61aae4a4e7f488f7a6b302d9605242c5dea1edacbb69e2a7b0128382bd0b5",
	references: "193882acbfe92480091ccf0973268d66b07bb6a9aeed8b2e1610b62b768d85c4",
};
export function klingEvidenceFor(operation: string) {
	const { model, manual, api, status, guide, frames, references, prompt } = kling4Evidence;
	const common = { model, manual, api, status, catalog: record.catalog.upstreamSha256 };
	if (operation === "text-to-video") return { ...common, prompt };
	if (operation === "reference-to-video") return { ...common, references, referenceQuotes };
	return { ...common, guide, frames };
}
export function klingEvidenceProblem(url: string, text: string) {
	const page = Object.values(kling4Evidence).find((page) => page.url === url);
	const extra =
		page === kling4Evidence.manual
			? referenceQuotes.manual
			: page === kling4Evidence.api
				? referenceQuotes.api
				: [];
	return page?.quotes.concat(extra).some((quote) => !text.includes(quote));
}

export function kling4SchemaProblem({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	if (model !== "kling-4.0") return false;
	return (
		!api ||
		!apiSchema ||
		`https://docs.poyo.ai${api.spec}` !== kling4Evidence.api.url ||
		evidence.catalog?.sha256 !== kling4Schemas.catalog ||
		api.input !== kling4Schemas.rest ||
		sha256(canonicalJson(apiSchema)) !== kling4Schemas.rest ||
		sources.manifest?.[api.spec] !== kling4Evidence.api.sha256 ||
		[kling4Evidence.model, kling4Evidence.manual].some(
			(page) => sources.pages?.[page.url]?.sha256 !== page.sha256,
		)
	);
}

export function kling4RowReady(row: DerivedRow, operation: string) {
	const refs = row.references;
	const kind =
		operation === "reference-to-video"
			? "references"
			: operation === "text-to-video"
				? "text"
				: "frames";
	if (
		kind === "references" &&
		(!row.inputs.includes("kling_elements") ||
			!row.inputs.includes("image_urls") ||
			refs?.wire !== "reference_image_urls" ||
			refs.min !== 1 ||
			refs.max !== 10 ||
			refs.documentedMax !== 10 ||
			!("promised" in refs.order) ||
			refs.hint?.template !== "@Image{n}" ||
			refs.hint.first !== 1)
	)
		return false;
	return (
		row.route === "POST /api/generate/submit" &&
		klingGeneration.some((mode) => operation === mode) &&
		row.basis === kling4BillingBasis &&
		row.catalog === kling4Schemas.catalog &&
		row.rest === kling4Schemas.rest &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		row.options.some((option) => option.field === "duration" && option.preselect === 5) &&
		(kind !== "text" ||
			row.options.some(
				(option) => option.field === "aspect_ratio" && option.preselect === "16:9",
			)) &&
		sha256(canonicalJson(klingEvidenceFor(operation))) === qualifiedEvidence[kind]
	);
}
