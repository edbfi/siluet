import { isDeepStrictEqual } from "node:util";
import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import {
	flashGrid,
	flashModel,
	flashTextBounds,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/flash-text";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

const input = "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86";
const guides = [
	{
		url: "https://docs.poyo.ai/api-manual/video-series/seedance-2-5-flash.md",
		sha256: "ab1294a7fba9877b01f3c3448595c92778abd820679c1e04fc8c3cf1ac469c3d",
	},
	{
		url: "https://poyo.ai/models/seedance-2-5-flash/llms.txt",
		sha256: "d59289478f96c84886f135dd27275ced5a80c3f81e1d51450fa220fbda62200f",
	},
	flashGrid,
];
export const flashTextEvidence = { guides, bounds: flashTextBounds };

export function flashAutoBound({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	return (
		model === flashModel &&
		api?.input === input &&
		apiSchema &&
		sha256(canonicalJson(apiSchema)) === input &&
		evidence.catalog?.sha256 === input &&
		guides.every((pin) => sources.pages?.[pin.url]?.sha256 === pin.sha256)
	);
}

// The same two schemas serve all four operations. Withdrawing these bounds
// must leave explicit text ratios and starting-frame Auto available.
export function flashAutoHeld(row: DerivedRow, operation: string, bounds = frameBounds) {
	if (row.model !== flashModel || operation !== "text-to-video") return false;
	const text = bounds.filter(
		(bound) => bound.model === flashModel && bound.operations?.includes(operation),
	);
	return (
		!row.flashTextAuto ||
		row.catalog !== input ||
		row.rest !== input ||
		!isDeepStrictEqual(text, flashTextBounds)
	);
}

export function flashGuidesMatch(pages: readonly GuidePage[]) {
	return guides.every((pin) =>
		pages.some((page) => page.url === pin.url && page.sha256 === pin.sha256),
	);
}
