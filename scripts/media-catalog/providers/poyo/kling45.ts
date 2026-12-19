import { kling45Manual } from "../../../../src/lib/server/providers/poyo/catalog/video/kling45";
import { kling45Schemas } from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { isKling45, kling45Model } from "../../../../src/lib/shared/video-studio/kling45";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import { type GuidePage, guideBinds } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

const url = "https://poyo.ai/models/kling-4-5-preview";
const modelPage = {
	url: `${url}/llms.txt`,
	sha256: "ecbbf2f5589be8237b9d0b43fc307eab5d9032f47b3802f84e51eadc4e3bb5d6",
};
const kling45Pages = [kling45Manual, modelPage];

// The playground counter differs from the API limit. FAQ 03 covers output in all modes.
// FAQ 04 names the frame formats and order. FAQ 05 lists text ratios. Pricing binds separately.
const counter = {
	url,
	sha256: "23ab97d8ae22a59677cd077e56c70c023934a9440b4ad39cbadce9fc28362375",
};
const output = {
	url,
	sha256: "36be42596fdb5cd0cd6ecb36077b145f0c5e52d72b36eb8729567abc6f6f81e6",
};
const frames = {
	url,
	sha256: "e7df2985dac702ce91cec72c62e3aff15d8c7c1480b3eccf2a8ba9f44746be5b",
};
const text = {
	url,
	sha256: "50f07ec832edb0efbc98a1e1b57b292477d81a739347cbad5591b6fe39153b23",
};
function kling45Guide(operation: string) {
	return [counter, output, operation === "text-to-video" ? text : frames];
}

export function kling45Evidence(operation: string) {
	return [...kling45Pages, ...kling45Guide(operation)];
}

export function kling45RowProblem(row: DerivedRow, operation: string, pages: readonly GuidePage[]) {
	if (
		!isKling45({ provider: "poyo", model: row.model, route: row.route, operation }) ||
		row.catalog !== kling45Schemas.catalog ||
		row.rest !== kling45Schemas.rest ||
		row.d4.d4 !== "closed-absent" ||
		row.d4.closedBy !== "both" ||
		!kling45Pages.every((pin) =>
			pages.some((page) => page.url === pin.url && page.sha256 === pin.sha256),
		)
	)
		return "Kling 4.5 Preview generation evidence changed";
	if (!kling45Guide(operation).every((pin) => guideBinds(pages, pin)))
		return "video guide needs review";
	return null;
}

export function kling45SchemaProblem({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	if (model !== kling45Model) return false;
	return (
		api?.spec !== "/api-manual/video-series/kling-4-5-preview.json" ||
		!apiSchema ||
		api.input !== kling45Schemas.rest ||
		sha256(canonicalJson(apiSchema)) !== kling45Schemas.rest ||
		evidence.catalog?.sha256 !== kling45Schemas.catalog ||
		sources.manifest?.[api.spec] !==
			"37d41dc50bb509b823d3118a71f9d02009e380ccfae756bf62c4384ed2a06424" ||
		kling45Pages.some((page) => sources.pages?.[page.url]?.sha256 !== page.sha256)
	);
}
