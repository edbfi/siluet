import { isDeepStrictEqual } from "node:util";
import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type { FrameRecords } from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	followingRecord,
	inputFollowing,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/input-following";
import {
	seedance2FrameSources,
	seedance2PairBounds,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/seedance2-frames";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { isSeedance2FrameAuto } from "../../../../src/lib/shared/video-studio/seedance2-auto";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";
import { guidesMatch } from "./text-auto";

const manual = (slug: string, digest: string) => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	sha256: digest,
});
const makers = seedance2FrameSources.map(({ url, sha256 }) => ({ url, sha256 }));
const shared = {
	input: "ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
	guides: [
		manual("seedance-2", "05af18dcab3574a43e54e58e5bba434dd6d0578acf0a246f171b3139c233f465"),
		...makers,
	],
};

/** Each model's frame Auto: the input both its schemas share, and its guides. */
const autos = new Map([
	["seedance-2", shared],
	["seedance-2-fast", shared],
	[
		"seedance-2-mini",
		{
			input: "7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
			guides: [
				manual(
					"seedance-2-mini",
					"172872bf5e9f9e2e29cd15564f9dc206eddd30b13f39dd507156c110e440b800",
				),
				...makers,
			],
		},
	],
]);
const autoFor = (model: string, operation: string) =>
	isSeedance2FrameAuto({ provider: "poyo", model, operation }) ? autos.get(model) : undefined;

/** What a frame key's contract binds beside its cells. */
export function frameAutoEvidence(model: string, operation: string) {
	const auto = autoFor(model, operation);
	if (!auto) return;
	const following = followingRecord(model, operation);
	return { guides: auto.guides, ...(following ? { following } : { bounds: seedance2PairBounds }) };
}

export function frameAutoBound({ model, api, apiSchema, evidence, sources }: BoundSchemas) {
	const auto = autos.get(model);
	return (
		auto !== undefined &&
		api?.input === auto.input &&
		apiSchema &&
		sha256(canonicalJson(apiSchema)) === auto.input &&
		evidence.catalog?.sha256 === auto.input &&
		guidesMatch(
			auto.guides,
			auto.guides.map(({ url }) => ({ url, sha256: sources.pages?.[url]?.sha256 }) as GuidePage),
		)
	);
}

/** Without its evidence a frame key keeps its fixed ratios and loses Auto alone. */
export function withFrameAuto(
	row: DerivedRow,
	operation: string,
	records?: FrameRecords,
	pages?: readonly GuidePage[],
): FrameRecords | undefined {
	const auto = autoFor(row.model, operation);
	if (!auto) return records;
	const bound =
		row.frameAuto &&
		row.catalog === auto.input &&
		row.rest === auto.input &&
		(!pages || guidesMatch(auto.guides, pages));
	if (!followingRecord(row.model, operation)) {
		const bounds = records?.bounds ?? frameBounds;
		const own = bounds.filter(
			(item) => item.model === row.model && item.operations?.includes(operation),
		);
		return bound && isDeepStrictEqual(own, seedance2PairBounds)
			? records
			: { ...records, bounds: bounds.filter((item) => !own.includes(item)) };
	}
	if (bound) return records;
	return {
		...records,
		following: (records?.following ?? inputFollowing).map((record) => {
			if (record.model !== row.model) return record;
			const {
				auto: _auto,
				autoSources: _sources,
				autoValue: _value,
				autoTiers: _tiers,
				...rest
			} = record;
			return rest;
		}),
	};
}
