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
	ff,
	kling30,
	klingO3,
} from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { FrameOperation } from "../../../../src/lib/shared/media-catalog/frame-roles";
import type { QueueKey } from "../../../../src/lib/shared/media-catalog/queue-row";
import {
	kling30Pair,
	kling30PairTier,
	klingO3Pair,
	klingO3PairTier,
	klingO3Start,
	klingO3StartTier,
} from "../../../../src/lib/shared/video-studio/kling30-pair";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import { klingO3Guide } from "../../sources/first-frame-pages.json";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";

const kling30PairEvidence = {
	manual: kling30Manual,
	page: kling30Page,
	following: kling30Following,
	tier: kling30PairTier(kling30Pair),
};

const klingO3PairEvidence = {
	manual: klingO3Manual,
	page: klingO3Page,
	following: klingO3Following,
	tier: klingO3PairTier(klingO3Pair),
	spec: "/api-manual/video-series/kling-o3.json",
	sha256: "8db569cfcbeb2a50f58211323153af0510703cfa6da668caaeeb119403e009ca",
};

const klingO3StartEvidence = {
	...klingO3PairEvidence,
	tier: klingO3StartTier(klingO3Start),
	guide: klingO3Guide,
};

export function klingShotEvidence(key: QueueKey) {
	if (klingO3StartTier(key)) return klingO3StartEvidence;
	if (klingO3PairTier(key)) return klingO3PairEvidence;
	if (kling30PairTier(key)) return kling30PairEvidence;
}

function framePins(model: string) {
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
export function klingFrameSchemaProblem({
	model,
	api,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	const pins = framePins(model);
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
export function klingFrameReady(
	row: DerivedRow,
	operation: FrameOperation,
	pages: readonly GuidePage[],
	following: InputFollowing | undefined,
) {
	const slots = row.frames?.[operation];
	const pins = framePins(row.model);
	if (!pins || (operation === ff && row.model !== klingO3Start.model)) return true;
	if (operation === ff) {
		// Pin the entire reviewed guide record including section boundaries, hashes and quotes.
		const guide = pages.find(({ url }) => url === klingO3Guide.url);
		if (
			!guide ||
			sha256(canonicalJson(guide)) !==
				"6e618455d74df5bb241b80bfc7bfe57d4c232306c1101e7351e939f6cf3bb320"
		)
			return false;
	} else if (!isDeepStrictEqual(following, pins.following)) return false;
	return (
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
		slots?.length === (operation === ff ? 1 : 2) &&
		slots.every(
			(s, i) =>
				s.wire === "image_urls" &&
				s.index === i &&
				s.role === (i ? "end" : "start") &&
				s.quote === pins.roles[i],
		)
	);
}
