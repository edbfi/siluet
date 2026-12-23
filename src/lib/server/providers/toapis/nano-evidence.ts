import ledger from "../../../../../docs/media-catalog.v1.json";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { geminiNanoBanana21OfficialPage } from "../../../shared/media-catalog/toapis/gemini-nano-banana-2.1-official";
import { nanoOfficial } from "./image";

export function isNanoContinuationKey(key: {
	provider: string;
	model: string;
	route: string;
	operation: string;
}) {
	return (
		key.provider === "toapis" &&
		key.model === nanoOfficial &&
		key.route === "POST /v1/images/generations" &&
		(key.operation === "text-to-image" || key.operation === "reference-image-edit")
	);
}

// Reviewed 2026-12-23. Generation 74–101 and 341–357, image status 317–385,
// 447–455 and 518–530, catalog 149. Earlier-turn pricing and lifetime are unknown.
// Keep these independent of ordinary contracts so withdrawing one pin only holds new follow-ups.
export const nanoEvidence = {
	generation: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
	imageStatus: "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f",
	catalog: "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111",
} as const;

export function currentNanoEvidence() {
	const reference = "https://docs.toapis.com/docs/en/api-reference";
	const page = geminiNanoBanana21OfficialPage;
	const provider = ledger.providers?.toapis;
	if (
		page?.url !== `${reference}/images/${nanoOfficial}/generation` ||
		provider?.sources?.imageStatus !== `${reference}/tasks/image-status` ||
		provider.sources.snapshot !== `${reference}/models`
	)
		return null;
	const pins = {
		generation: page.markdownSha256,
		imageStatus: provider.lifecycleMarkdownPins?.imageStatus,
		catalog: sources.pages?.catalog?.sha256,
	};
	return nanoEvidenceCurrent(pins) ? pins : null;
}

export type NanoPins = Record<keyof typeof nanoEvidence, string>;

export function nanoEvidenceCurrent(current: NanoPins | null) {
	return (
		current?.generation === nanoEvidence.generation &&
		current.catalog === nanoEvidence.catalog &&
		current.imageStatus === nanoEvidence.imageStatus
	);
}
