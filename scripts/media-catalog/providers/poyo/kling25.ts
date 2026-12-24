import { isDeepStrictEqual } from "node:util";
import {
	frameBounds,
	kling25Evidence,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type { FrameRecords } from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	kling25Description,
	kling25Input,
	kling25Text,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling25";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

const { spec, guides, bound } = kling25Evidence;

export function kling25SchemaProblem({
	model,
	api,
	apiSchema,
	evidence,
	sources,
	rules,
}: BoundSchemas) {
	if (model !== kling25Text.model) return false;
	return (
		api?.spec !== spec.path ||
		api.input !== kling25Input ||
		!apiSchema ||
		sha256(canonicalJson(apiSchema)) !== kling25Input ||
		evidence.catalog?.sha256 !== kling25Input ||
		sources.manifest?.[spec.path] !== spec.sha256 ||
		guides.some((pin) => sources.pages?.[pin.url]?.sha256 !== pin.sha256) ||
		!["catalog", "rest"].every((source) =>
			rules.some(
				(rule) =>
					rule.source === source &&
					rule.field === "aspect_ratio" &&
					rule.quote === kling25Description &&
					isDeepStrictEqual(rule.operations, bound.operations) &&
					isDeepStrictEqual(rule.values, bound.ratios) &&
					rule.preselect === bound.defaultRatio,
			),
		)
	);
}

export function kling25TextReady(
	row: DerivedRow,
	pages: readonly GuidePage[],
	{ bounds = frameBounds }: FrameRecords = {},
) {
	return (
		row.route === kling25Text.route &&
		row.catalog === kling25Input &&
		row.rest === kling25Input &&
		row.spec === spec.path &&
		row.d4.d4 === "open-absent" &&
		row.options.some((option) => option.field === "aspect_ratio" && option.gap?.question === 11) &&
		guides.every((pin) =>
			pages.some((page) => page.url === pin.url && page.sha256 === pin.sha256),
		) &&
		isDeepStrictEqual(
			bounds.filter((entry) => entry.model === row.model),
			[bound],
		)
	);
}
