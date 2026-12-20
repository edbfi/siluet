import { hailuoSpec } from "../../../../src/lib/server/providers/poyo/catalog/video/hailuo";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { hailuo23Model } from "../../../../src/lib/shared/video-studio/poyo-hailuo";
import { sha256 } from "../../project";
import type { BoundSchemas } from "./row-schema";

export const hailuoPage = {
	url: "https://poyo.ai/models/hailuo-2-3/llms.txt",
	sha256: "e1dfee5500347c19308bde7e347e6beddfcff6d47a631c1b35c9527ec26a04d5",
};
export const hailuoInput = "b911ce491899639b69eefdca3f33656c57c941118d5500e28aed1052338f65c3";

export function hailuoSchemaProblem({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	if (model !== hailuo23Model) return false;
	return (
		api?.spec !== hailuoSpec.path ||
		!apiSchema ||
		api.input !== hailuoInput ||
		sha256(canonicalJson(apiSchema)) !== hailuoInput ||
		evidence.catalog?.sha256 !== hailuoInput ||
		sources.descriptions?.[api.spec] !== hailuoSpec.description ||
		sources.manifest?.[api.spec] !== hailuoSpec.sha256 ||
		sources.pages?.[hailuoPage.url]?.sha256 !== hailuoPage.sha256
	);
}
