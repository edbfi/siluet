import { explicitRatios } from "../../../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { videoReferenceNotes } from "../../../../src/lib/server/providers/poyo/catalog/video/references";
import {
	flf,
	r2v,
	veoImageModels,
	veoOfficial,
	veoPairPage,
} from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import {
	exampleContainerReviews,
	vertexVeo31,
} from "../../../../src/lib/server/providers/poyo/example-containers";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import type { DerivedRow } from "../../derived-row";
import { sha256 } from "../../project";
import type { BoundSchemas } from "./row-schema";

const quality = "veo-3.1-generate-001";
const fast = "veo-3.1-fast-generate-001";
const api = {
	path: "/api-manual/video-series/veo-3-1-official.json",
	sha256: "dfdaf7944ca4500509c9ea706ab5fd7fd6fba5f0fdb4031c0583a98b66d76443",
};
export const veoParameters = {
	sections: [
		{
			from: "MODEL_ID : A string that represents the model ID to use. Use one of the following when specifying a first or last video frame:",
			to: "HTTP method and URL:",
			quotes: [
				quality,
				fast,
				"aspect ratio of the generated video",
				'"16:9"',
				'"9:16"',
				'"720p"',
				'"1080p"',
				"image/jpeg",
				"image/png",
			],
			sha256: "929d014d2bc98aed2f0fd643c51bab69bc6bfdaa2b9730b887ee50622cb3393a",
		},
	],
};
export const veoTechnical = [quality, fast].map((id) => ({
	within: { from: `Model ID ${id}`, to: "Model ID " },
	from: "Video lengths:",
	to: "Prompt languages",
	quotes: ["20 MB", "720p, 1080p", "video/mp4"],
	sha256:
		id === quality
			? "cb21d32086d88d61b11bbb2f79917600df9dc9edf42502c9140977a7d908b134"
			: "51e8d8193f4703f633606d5ee71b9f61c7bb79190900fe12970ee343dbfef024",
}));

// Bind only the Google model that matches this ID.
export function veoEvidence(model: string, operation: typeof flf | typeof r2v) {
	const source = exampleContainerReviews.find((e) => e.models.includes(model));
	const id = model === "veo3.1-fast-official" ? fast : quality;
	if (!source || !veoImageModels.includes(model)) throw new Error("Missing Veo model");
	return {
		manual: source.docs,
		modelPage: source.example,
		api,
		google: vertexVeo31.url,
		sections: [...vertexVeo31.sections, ...veoTechnical].filter(
			(s) => s.within?.from === `Model ID ${id}`,
		),
		ratio: explicitRatios.find(
			(record) => record.model === model && record.operations.includes(operation),
		),
		...(operation === flf
			? { page: veoPairPage, parameters: veoParameters }
			: { reference: videoReferenceNotes.find((note) => note.model === model) }),
	};
}

export function veoReferenceProblem({ model, sources }: BoundSchemas) {
	if (model !== "veo3.1-quality-official") return false;
	const { ratio } = veoEvidence(model, r2v);
	if (ratio?.source.kind !== "page" || ratio.rule !== "example") return true;
	const excerpt = sources.pages?.[ratio.source.url]?.ratios?.[model]?.[r2v];
	return !excerpt || sha256(excerpt) !== ratio.exampleSha256;
}

export function veoSchemaProblem({
	model,
	api: entry,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	if (!veoImageModels.includes(model)) return false;
	const { manual, modelPage } = veoEvidence(model, flf);
	return (
		evidence.catalog?.sha256 !== veoOfficial ||
		entry?.spec !== api.path ||
		entry.input !== veoOfficial ||
		!apiSchema ||
		sha256(canonicalJson(apiSchema)) !== veoOfficial ||
		sources.manifest?.[api.path] !== api.sha256 ||
		sources.pages?.[manual.url]?.sha256 !== manual.sha256 ||
		sources.pages?.[modelPage.url]?.sha256 !== modelPage.sha256
	);
}

// Re-pinning a page does not qualify a new reading of its image rules.
const qualified: Record<string, { basis: string; pair: string; reference: string }> = {
	"veo3.1-fast-official": {
		basis: "6c7172fb92be1bb9d51ac707b1e4f3a69ff3e6b049b24160f7a6f8cb8f92aee4",
		pair: "27fd2832aa5fbf945a99be7efd6b24e460d6a5dda3cf6f1e853acf368545f5f5",
		reference: "82b77804316bdcadfbaadff6a0d7638bb8b66ed86b9a6754c282785bf36fedad",
	},
	"veo3.1-quality-official": {
		basis: "341fc7b7da9d8304ca4f18cf912226b407f53146d642cb6dfc36f790b61c0f36",
		pair: "1a509defac136548953d562c8f0bfc540f3f3b5f68e79e5a7709d48ff3cd7861",
		reference: "194a3530db7a0c42bd794a3aa9c941a4cfa2271c36d26c44a2b179ca2795578a",
	},
};
export function veoImageReady(row: DerivedRow, evidence: ReturnType<typeof veoEvidence>) {
	const pin = qualified[row.model];
	if (
		"reference" in evidence &&
		(row.references?.wire !== "image_urls" || row.references.min !== 3 || row.references.max !== 3)
	)
		return false;
	return (
		row.route === "POST /api/generate/submit" &&
		row.catalog === veoOfficial &&
		row.rest === veoOfficial &&
		row.d4.d4 === "open-absent" &&
		row.basis === pin.basis &&
		sha256(canonicalJson(evidence)) === ("reference" in evidence ? pin.reference : pin.pair)
	);
}
