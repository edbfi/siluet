import { isDeepStrictEqual } from "node:util";
import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type { FrameRecords } from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { explicitRatios } from "../../../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import {
	runwayImageBound,
	runwayInput,
	runwayManual,
	runwayRatio,
} from "../../../../src/lib/server/providers/poyo/catalog/video/runway";
import { runwayReference } from "../../../../src/lib/shared/video-studio/runway";
import type { DerivedRow } from "../../derived-row";
import type { GuidePage } from "./image-guides";

export const runwayEvidence = [runwayManual, runwayRatio, runwayImageBound];

// A different example or bound must never issue a claim with the reviewed evidence.
export function runwayReferenceReady(
	row: DerivedRow,
	pages: readonly GuidePage[],
	{ bounds = frameBounds, explicit = explicitRatios }: FrameRecords = {},
) {
	const { model, operation, route } = runwayReference;
	return (
		row.route === route &&
		row.spec === "/api-manual/video-series/runway-gen-4-5.json" &&
		row.catalog === runwayInput &&
		row.rest === runwayInput &&
		row.d4.d4 === "open-absent" &&
		row.references?.wire === "image_urls" &&
		row.references.min === 1 &&
		row.references.max === 1 &&
		row.references.documentedMax === 1 &&
		[runwayManual, runwayRatio.source].every((pin) =>
			pages.some((page) => page.url === pin.url && page.sha256 === pin.sha256),
		) &&
		isDeepStrictEqual(
			explicit.filter((entry) => entry.model === model && entry.operations.includes(operation)),
			[runwayRatio],
		) &&
		isDeepStrictEqual(
			bounds.filter(
				(entry) =>
					entry.model === model && (!entry.operations || entry.operations.includes(operation)),
			),
			[runwayImageBound],
		)
	);
}
