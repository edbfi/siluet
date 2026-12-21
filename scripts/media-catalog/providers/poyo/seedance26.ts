import { isDeepStrictEqual } from "node:util";
import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type { FrameRecords } from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { flashGrid } from "../../../../src/lib/server/providers/poyo/catalog/frames/flash-text";
import {
	standard26,
	standardAuto,
	standardFrames,
	standardManual,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/seedance26";
import { statedFrames } from "../../../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { isFrameOperation } from "../../../../src/lib/shared/media-catalog/frame-roles";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

// Both editions document one MP4. Only Standard text has a qualified delivery profile.
const editions = new Map([
	[standard26, 10],
	["seedance-2.6-flash", 5],
]);

export function seedance26(model: string) {
	const clips = editions.get(model);
	if (!clips) return;
	return {
		clips,
		frameHold(operation: string) {
			if (isFrameOperation(operation))
				return "the full range of starting frame shapes needs qualification";
			if (operation === "reference-to-video")
				return "reference framing with auto needs qualification";
		},
	};
}

// The two closed schemas agree on text mode but differ in their descriptions.
const rest = "e06c73195440f18531549abf85226ec44b897b5658656691d4b70f7586ec5f29";
const catalog = "22153b2be7371dda45b41262e422554d9c37698bd66122b6c40679713132e603";
const spec = "/api-manual/video-series/seedance-2-6.json";
const specDigest = "872a5351be727fff26e51782a0821d261e7b78d9c0e4471058b5dfb8e8b41e7a";
const guides = [standardManual, flashGrid];
export const standardTextEvidence = {
	guides,
	openapi: specDigest,
	frames: standardFrames,
	auto: standardAuto,
};

export function standardTextBound({ api, apiSchema, evidence, sources }: BoundSchemas) {
	return (
		api?.spec === spec &&
		api.input === rest &&
		apiSchema &&
		sha256(canonicalJson(apiSchema)) === rest &&
		evidence.catalog?.sha256 === catalog &&
		sources.manifest?.[spec] === specDigest &&
		guides.every((pin) => sources.pages?.[pin.url]?.sha256 === pin.sha256)
	);
}

// Do not fall back to label sizes if the reviewed table is lost.
export function standardTextReady(
	row: DerivedRow,
	pages: readonly GuidePage[],
	{ bounds = frameBounds, stated = statedFrames }: FrameRecords = {},
) {
	return (
		row.catalog === catalog &&
		row.rest === rest &&
		row.spec === spec &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		guides.every((pin) =>
			pages.some((page) => page.url === pin.url && page.sha256 === pin.sha256),
		) &&
		isDeepStrictEqual(
			bounds.filter((b) => b.model === standard26),
			[standardAuto],
		) &&
		isDeepStrictEqual(
			stated.filter((f) => f.models.includes(standard26)),
			standardFrames,
		)
	);
}
