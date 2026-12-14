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

// Refreshing a watched page cannot qualify a new reading of these rules.
const qualifiedEvidence = {
	text: "3c28ef10a95bfb5056ec4ef44b9d02209559c59ebe3434f512164420a0422d5a",
	frames: "4084f77c5ed414e1472617d386b00612531b7e916a4eac91fd378b1a12572be6",
	references: "ae6b8f691931cad09f602a3c8e3847980bdf4b31a6e45b22e90a0c624554e4e9",
};
export function klingEvidenceFor(operation: string) {
	const { model, manual, api, status, guide, frames, references, prompt } = kling4Evidence;
	const common = { model, manual, api, status, catalog: record.catalog.upstreamSha256 };
	if (operation === "text-to-video") return { ...common, prompt };
	if (operation === "reference-to-video") return { ...common, references };
	return { ...common, guide, frames };
}
export function klingEvidenceProblem(url: string, text: string) {
	const page = Object.values(kling4Evidence).find((page) => page.url === url);
	return page?.quotes.some((quote) => !text.includes(quote));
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
		(refs?.wire !== "reference_image_urls" ||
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
