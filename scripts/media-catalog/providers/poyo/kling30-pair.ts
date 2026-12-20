import {
	kling30Following,
	kling30Manual,
	kling30Page,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-pair";
import { flf, kling30 } from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { kling30Pair, kling30PairTier } from "../../../../src/lib/shared/video-studio/kling30-pair";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

export const kling30PairEvidence = {
	manual: kling30Manual,
	page: kling30Page,
	following: kling30Following,
	tier: kling30PairTier(kling30Pair),
};
const spec = "/api-manual/video-series/kling-3-0.json";
export function kling30PairSchemaProblem({
	model,
	api,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	return (
		model === kling30Pair.model &&
		(api?.spec !== spec ||
			!apiSchema ||
			api.input !== kling30 ||
			sha256(canonicalJson(apiSchema)) !== kling30 ||
			evidence.catalog?.sha256 !== kling30 ||
			sources.manifest?.[spec] !==
				"b1b8a4087dcd7107d90af6fc6ab21274b3e8e3045a11f7996c21fa3cd84be20a" ||
			sources.pages?.[kling30Page.url]?.sha256 !== kling30Page.sha256)
	);
}
export function kling30PairReady(row: DerivedRow, pages: readonly GuidePage[]) {
	const slots = row.frames?.[flf];
	return (
		row.route === kling30Pair.route &&
		row.catalog === kling30 &&
		row.rest === kling30 &&
		row.spec === spec &&
		row.d4.d4 === "open-absent" &&
		pages.some(({ url, sha256 }) => url === kling30Page.url && sha256 === kling30Page.sha256) &&
		slots?.length === 2 &&
		slots.every(
			(s, i) =>
				s.wire === "image_urls" &&
				s.index === i &&
				s.role === (i ? "end" : "start") &&
				s.quote === "provide start and end frame URLs",
		)
	);
}
