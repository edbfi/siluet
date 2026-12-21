import {
	klingTurboHost,
	klingTurboManual,
	klingTurboPage,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-turbo";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	klingTurboStart,
	klingTurboStartTier,
} from "../../../../src/lib/shared/video-studio/kling30-turbo";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

export const klingTurboInput = "c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979";
export const klingTurboEvidence = {
	spec: "/api-manual/video-series/kling-3-0-turbo.json",
	sha256: "537cc86663711c1007b1b1da39cff9398efb3924d07c8656604d5ce4e50106c2",
	tier: klingTurboStartTier(klingTurboStart),
	guides: [klingTurboPage, klingTurboManual, klingTurboHost],
};
export function klingTurboSchemaProblem({
	model,
	api,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	return (
		model === klingTurboStart.model &&
		(api?.spec !== klingTurboEvidence.spec ||
			!apiSchema ||
			api.input !== klingTurboInput ||
			sha256(canonicalJson(apiSchema)) !== klingTurboInput ||
			evidence.catalog?.sha256 !== klingTurboInput ||
			sources.manifest?.[api.spec] !== klingTurboEvidence.sha256 ||
			klingTurboEvidence.guides.some((pin) => sources.pages?.[pin.url]?.sha256 !== pin.sha256))
	);
}
export function klingTurboReady(row: DerivedRow, pages: readonly GuidePage[]) {
	const slots = row.frames?.[klingTurboStart.operation];
	return (
		row.route === klingTurboStart.route &&
		row.catalog === klingTurboInput &&
		row.rest === klingTurboInput &&
		row.spec === klingTurboEvidence.spec &&
		row.d4.d4 === "open-absent" &&
		klingTurboEvidence.guides.every((pin) =>
			pages.some(({ url, sha256 }) => url === pin.url && sha256 === pin.sha256),
		) &&
		slots?.length === 1 &&
		slots[0].wire === "image_urls" &&
		slots[0].index === 0 &&
		slots[0].role === "start" &&
		slots[0].quote === "Optional first-frame image URL array."
	);
}
