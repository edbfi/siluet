import { isDeepStrictEqual } from "node:util";
import type { InputFollowing } from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	kling30Following,
	kling30Manual,
	kling30Page,
	klingO3Following,
	klingO3Manual,
	klingO3Page,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-pair";
import {
	flf,
	kling30,
	klingO3,
} from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	kling30Pair,
	kling30PairTier,
	klingO3Pair,
	klingO3PairTier,
} from "../../../../src/lib/shared/video-studio/kling30-pair";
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

export const klingO3PairEvidence = {
	manual: klingO3Manual,
	page: klingO3Page,
	following: klingO3Following,
	tier: klingO3PairTier(klingO3Pair),
	spec: "/api-manual/video-series/kling-o3.json",
	sha256: "8db569cfcbeb2a50f58211323153af0510703cfa6da668caaeeb119403e009ca",
};

function pairPins(model: string) {
	if (model === klingO3Pair.model)
		return {
			input: klingO3,
			following: klingO3Following,
			spec: klingO3PairEvidence.spec,
			sha256: klingO3PairEvidence.sha256,
			guides: [klingO3Page, klingO3Manual, klingO3Following.source],
			roles: [
				"In `image-to-video`, `image_urls[0]` is sent as `image_url`",
				"`image_urls[1]` is sent as `end_image_url`",
			],
		};
	if (model === kling30Pair.model)
		return {
			input: kling30,
			following: kling30Following,
			spec: "/api-manual/video-series/kling-3-0.json",
			sha256: "b1b8a4087dcd7107d90af6fc6ab21274b3e8e3045a11f7996c21fa3cd84be20a",
			guides: [kling30Page],
			roles: ["provide start and end frame URLs", "provide start and end frame URLs"],
		};
}
// Only O3 relies on a host page for its implicit tier and first-frame rule.
function guideMatches(
	pin: { url: string; sha256: string },
	page?: Pick<GuidePage, "sha256" | "following">,
) {
	return (
		page?.sha256 === pin.sha256 &&
		(pin.url !== klingO3Following.source.url ||
			page.following?.[klingO3Pair.model] === klingO3Following.source.quote)
	);
}
export function klingPairSchemaProblem({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	const pins = pairPins(model);
	return (
		pins &&
		(api?.spec !== pins.spec ||
			!apiSchema ||
			api.input !== pins.input ||
			sha256(canonicalJson(apiSchema)) !== pins.input ||
			evidence.catalog?.sha256 !== pins.input ||
			sources.manifest?.[pins.spec] !== pins.sha256 ||
			pins.guides.some((pin) => !guideMatches(pin, sources.pages?.[pin.url])))
	);
}
export function klingPairReady(
	row: DerivedRow,
	pages: readonly GuidePage[],
	following: InputFollowing | undefined,
) {
	const slots = row.frames?.[flf];
	const pins = pairPins(row.model);
	return (
		pins &&
		isDeepStrictEqual(following, pins.following) &&
		row.route === kling30Pair.route &&
		row.catalog === pins.input &&
		row.rest === pins.input &&
		row.spec === pins.spec &&
		row.d4.d4 === "open-absent" &&
		pins.guides.every((pin) =>
			guideMatches(
				pin,
				pages.find((page) => page.url === pin.url),
			),
		) &&
		slots?.length === 2 &&
		slots.every(
			(s, i) =>
				s.wire === "image_urls" &&
				s.index === i &&
				s.role === (i ? "end" : "start") &&
				s.quote === pins.roles[i],
		)
	);
}
