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
	text: "dae0136996e47a1486092d1d1ba363a3024678edb70986f85eaf971e617f0fd5",
	frames: "5ea8be6d91081f4570741a24a4db6a04b742e163c8a4927086eb8ee7591fb536",
	references: "e249cf7b8cb99e19a29cc1a9bd8857b6fed7f4ed47aa765954b5b6a86e65f684",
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
