import { isDeepStrictEqual } from "node:util";
import { c2Input } from "../../../../src/lib/server/providers/poyo/c2-qualification";
import { frameBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type {
	FrameBound,
	FrameRecords,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/evidence";
import {
	c2TextBounds,
	flashGrid,
	flashModel,
	flashTextBounds,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/flash-text";
import {
	flux31Grid,
	flux31Guides,
	flux31Input,
	flux31TextBounds,
	flux31TextModels,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/flux31-text";
import { seedance2TextBounds } from "../../../../src/lib/server/providers/poyo/catalog/frames/seedance2-text";
import { statedFrames } from "../../../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { seedance2TextSources } from "../../../../src/lib/server/providers/poyo/text-frame-qualification";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import { videoMarkdownPublications } from "../../video-markdown-publications";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";
import type { LedgerRow } from "./row-sources";

const manual = (slug: string, digest: string) => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	sha256: digest,
});
const modelPage = (slug: string, digest: string) => ({
	url: `https://poyo.ai/models/${slug}/llms.txt`,
	sha256: digest,
});

// Read 2026-12-23. The manual (36–40, 170–189) and model page (20–25, 59–65)
// list Auto. Infer prompt-based selection from BytePlus's 2.5 column (506–570).
export const c2AutoEvidence = {
	guides: [
		manual("seedance-2.5", "33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946"),
		modelPage("seedance-2-5", "de4e7d0415c404db21eb1753e1faee18a9aad8f4d22a9d886f363a3117f76a22"),
		flashGrid,
	],
	bounds: c2TextBounds,
};

/** Each text key's Auto: the input both its schemas share, its guides and its limits. */
type TextAuto = {
	input: string;
	guides: readonly { url: string; sha256: string }[];
	bounds: readonly FrameBound[];
};

const autos = new Map<string, TextAuto>([
	...flux31TextBounds.map((bound): [string, TextAuto] => [
		bound.model,
		{
			input: flux31Input,
			guides: flux31Guides,
			bounds: [bound],
		},
	]),
	[
		flashModel,
		{
			input: "d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
			guides: [
				manual(
					"seedance-2-5-flash",
					"ab1294a7fba9877b01f3c3448595c92778abd820679c1e04fc8c3cf1ac469c3d",
				),
				modelPage(
					"seedance-2-5-flash",
					"d59289478f96c84886f135dd27275ced5a80c3f81e1d51450fa220fbda62200f",
				),
				flashGrid,
			],
			bounds: flashTextBounds,
		},
	],
	[
		"seedance-2-fast",
		{
			...seedance2TextSources,
			bounds: seedance2TextBounds.filter(({ model }) => model === "seedance-2-fast"),
		},
	],
	[
		"seedance-2-mini",
		{
			input: "7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
			guides: [
				manual(
					"seedance-2-mini",
					"172872bf5e9f9e2e29cd15564f9dc206eddd30b13f39dd507156c110e440b800",
				),
				modelPage(
					"seedance-2-mini",
					"bdabe18e08bf9be126280d1314ac2f8300d1be98a5fc052aa3fdecddd2b4e7b7",
				),
				flashGrid,
			],
			bounds: seedance2TextBounds.filter(({ model }) => model === "seedance-2-mini"),
		},
	],
]);
const autoFor = (model: string, operation: string) =>
	operation === "text-to-video" ? autos.get(model) : undefined;

/** The digest a reviewed page has as published today. */
function published(url: string, digest: string | undefined) {
	const publication = videoMarkdownPublications[url];
	return publication && publication.pinned === digest ? publication.published : digest;
}

/** What a text key's contract binds beside its limits. */
export function textAutoEvidence(model: string, operation: string) {
	const auto = autoFor(model, operation);
	return auto && { guides: auto.guides, bounds: auto.bounds };
}

const flux31Source = (row: LedgerRow, spec: string | null | undefined) =>
	row.route === "POST /api/generate/submit" &&
	row.operations.includes("text-to-video") &&
	spec === "/api-manual/video-series/flux-3-1.json";

export function textAutoBound({ row, model, api, apiSchema, evidence, sources }: BoundSchemas) {
	if (flux31TextModels.includes(model) && !flux31Source(row, api?.spec)) return false;
	// C2 also checks these inputs at projection. Its fixed issuer never binds Auto.
	const auto = model === "seedance-2.5" ? { input: c2Input, ...c2AutoEvidence } : autos.get(model);
	return (
		auto !== undefined &&
		api?.input === auto.input &&
		apiSchema &&
		sha256(canonicalJson(apiSchema)) === auto.input &&
		evidence.catalog?.sha256 === auto.input &&
		auto.guides.every((pin) => published(pin.url, sources.pages?.[pin.url]?.sha256) === pin.sha256)
	);
}

// The same two schemas serve all of a model's operations. Withdrawing these bounds
// must leave the fixed text ratios and every other operation unchanged.
export function textAutoHeld(
	row: DerivedRow,
	operation: string,
	{ bounds = frameBounds, stated = statedFrames }: FrameRecords = {},
) {
	const auto = autoFor(row.model, operation);
	if (auto && flux31TextModels.includes(row.model)) {
		if (!flux31Source(row, row.spec)) return true;
		const hd = stated.filter(
			(frame) =>
				frame.tier === "720p" &&
				frame.models.includes(row.model) &&
				(!frame.operations || frame.operations.includes(operation)),
		);
		if (
			hd.length !== flux31Grid.length ||
			!flux31Grid.every(([ratio, w, h]) =>
				hd.some((frame) => frame.ratio === ratio && frame.width === w && frame.height === h),
			)
		)
			return true;
	}
	return (
		auto !== undefined &&
		(!row.textAuto ||
			row.catalog !== auto.input ||
			row.rest !== auto.input ||
			!isDeepStrictEqual(
				bounds.filter(
					(bound) => bound.model === row.model && bound.operations?.includes(operation),
				),
				auto.bounds,
			))
	);
}

export function guidesMatch(
	guides: readonly { url: string; sha256: string }[],
	pages: readonly GuidePage[],
) {
	return guides.every((pin) =>
		pages.some(
			(page) =>
				page.url === pin.url && published(page.url, page.sha256) === published(pin.url, pin.sha256),
		),
	);
}
