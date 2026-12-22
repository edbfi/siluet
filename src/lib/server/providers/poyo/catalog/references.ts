import type { ReferenceHint } from "../../../../shared/video-studio/poyo-references";
import { ideogram } from "./image/ideogram";
import { wan27, wan27Pro } from "./image/wan";
import { nanoBanana2, nanoBanana2New, newFourteen, proFourteen } from "./overrides";
import { videoReferenceNotes } from "./video/references";

/**
 * A reviewed reading of one row's references: on an edit, its `image_urls` description's documented
 * maximum where no `maxItems` states it, or a promise that the references are used in order; on a
 * video reference mode (G8b), which wire sends ordered image references, with
 * the documented maximum, the order promise and the prompt's naming hint where its sources give
 * them. It binds its source, that source's schema digest, the model and the operation; the quote
 * must stand in that source's description of the wire, or of the field `quoteAt` names. A video
 * note may also bind a page's words at the page's reviewed SHA-256, as page-reviews.json records
 * them under `references`; where the schema describes the wire not at all, the page alone carries
 * the note. A promised order is the page's quote where the note binds a page, else its own, and a
 * hint's first token must stand in one of them. Any other note is stale and derivation fails.
 */
export type ReferenceNote = {
	readonly source: "catalog" | "rest";
	readonly schemaSha256: string;
	readonly model: string;
	readonly operation: string;
	/** The wire the note reads; an edit's `image_urls` when absent. */
	readonly wire?: "image_urls" | "reference_image_urls";
	/** The top-level field whose description holds the quote, where it is not the wire's own. */
	readonly quoteAt?: string;
	readonly quote: string;
	readonly documentedMax?: number;
	readonly order?: true;
	/** Only the first reference has a documented base role. */
	readonly base?: true;
	readonly hint?: ReferenceHint;
	readonly page?: { readonly url: string; readonly sha256: string; readonly quote: string };
};

const kleinOrder = "Reference images in prompt order";
const ordered = (
	model: string,
	quote: string,
	digests: Readonly<Record<"catalog" | "rest", string>>,
): ReferenceNote[] =>
	(["catalog", "rest"] as const).map((source) => ({
		source,
		schemaSha256: digests[source],
		model,
		operation: "reference-image-edit",
		quote,
		order: true,
	}));

export const reviewedReferenceNotes: readonly ReferenceNote[] = [
	...["flux-3.1-image", "flux-3.1-image-fast"].flatMap((model): ReferenceNote[] => [
		{
			model,
			operation: "reference-image-edit",
			source: "catalog",
			schemaSha256: "4f2c93518f8c1de4eb6190887c2cc5efcd3123ac422980ccc45a3f71da4c9492",
			quote: "The first image serves as the primary base image.",
			base: true,
		},
		{
			model,
			operation: "reference-image-edit",
			source: "rest",
			schemaSha256: "a133e166ca639ff5981aa22103995f14de60f4e898c217fb40a8dd6794ba02ca",
			quote: "`image_urls[0]` serves as the primary base image.",
			base: true,
		},
	]),
	...ordered("muse-image-2", "mapped sequentially to", {
		catalog: "1fee97ac26d57f43c85f13174eef5c57f16e1de5ecd6c992848035dd7c99b21f",
		rest: "06783b9470093a12151b7d049022c08bdfbbf11f4c1502600ceb9b4905000bc3",
	}),
	...ordered("flux-3-klein-edit", kleinOrder, {
		catalog: "d9cc07c5812aa2771d9804ef771e0608172db1a5acfcf77ca2883bfe5320ce57",
		rest: "100d9e6596b34decbca5f04ef3481b341841fef3ca946b2aabbcd3b5a3f9c2c4",
	}),
	// Each Wan 2.7 schema is the same in both sources.
	...ordered("wan-2.7-image", "Order matters", {
		catalog: wan27,
		rest: wan27,
	}),
	...ordered("wan-2.7-image-pro", "Order matters", {
		catalog: wan27Pro,
		rest: wan27Pro,
	}),
	// G6: each schema is the same in both sources.
	...ordered("kling-4.0-image", "Images are numbered by their order in the array", {
		catalog: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
		rest: "245cf06e3d0ac84782f58c351d3dbacdc23ea132d3c6944f9069df8b24d5d42c",
	}),
	...ordered("minimax-h3-image", "Images are numbered by their order in the array", {
		catalog: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
		rest: "4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
	}),
	{
		source: "catalog",
		schemaSha256: nanoBanana2,
		model: "nano-banana-pro-edit",
		operation: "reference-image-edit",
		quote: proFourteen,
		documentedMax: 14,
	},
	...["nano-banana-2-new-edit", "nano-banana-2-official-edit"].map(
		(model): ReferenceNote => ({
			source: "catalog",
			schemaSha256: nanoBanana2New,
			model,
			operation: "reference-image-edit",
			quote: newFourteen,
			documentedMax: 14,
		}),
	),
	...videoReferenceNotes,
];

/**
 * A reviewed reading of one edit row's second-role input as reference images that guide the edit
 * (G6b; spec, "Families and admission"): the engine reads no wire name as a role. It binds its
 * source, that source's schema digest, the model, the operation and the wire, and its quote must
 * stand in that source's description of the wire. A note may also bind a model page's role sentence
 * at the page's reviewed SHA-256, as page-reviews.json records it under `roles`. Derive emits the
 * input only when a note binds each pinned source; any other note is stale and derivation fails.
 */
export type RoleNote = {
	readonly source: "catalog" | "rest";
	readonly schemaSha256: string;
	readonly model: string;
	readonly operation: "reference-image-edit";
	readonly wire: "reference_image_urls";
	readonly quote: string;
	readonly page?: { readonly url: string; readonly sha256: string; readonly quote: string };
};

// ideogram-v4.6-edit's page, read anonymously on 2026-11-29 and re-read on 2026-12-11 at this digest.
const ideogram46EditPage = {
	url: "https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6-edit.md",
	sha256: "486e5ffadcdac0b4340ceb57df23499519a653d64fbd06da8a2ede72fddbcd55",
	quote: "Reference images guide the style or content",
} as const;

// Localized edits, checked against the mirrored manual on 2026-12-20 (lines 22, 32–61,
// 68, 74, 95–113 and 138–140). The large-mask threshold and grey/alpha handling are unspecified.
export const ideogramMaskEvidence = {
	model: "ideogram-v4.6-edit",
	operation: "localized-mask-image-edit",
	route: "POST /api/generate/submit",
	catalog: {
		revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
		sha256: "047873bdbf987b9389bf57bdc62b45b9c329c1d4c30fc60cbf10cf2daf545936",
	},
	inputs: ideogram["ideogram-v4.6-edit"],
	spec: "/api-manual/image-series/ideogram-v4-6-edit.json",
	specSha256: "9ecb897970042a5da6e55f0ec96267cec46796fa95d8144b264b7512a868fb39",
	manual: ideogram46EditPage,
	roles: {
		image_urls: "Exactly one source image.",
		mask_url:
			"Mask image with the same dimensions as the source. Black areas are edited and white areas are kept; the mask must contain both.",
		reference_image_urls: ideogram46EditPage.quote,
	},
	constraints: {
		reference_image_urls: "0 to 4 reference images, or at most 3 when `mask_url` is set.",
		edit_precision: "`auto` requires `edit_precision: high` and `mask_url`.",
		size: "For the Ideogram 4.6 Edit API, it is the only value allowed with `mask_url` or `edit_precision: high`.",
		context_window:
			"Only the region around the mask is edited. The original resolution and every pixel outside that region are kept. A mask that is too large falls back to whole-image editing.",
	},
} as const;

/**
 * Ideogram's `reference_image_urls` on its two edit IDs. v4.6-edit's page states the role; v4.5's
 * page says only "edit one primary image with references", so its note quotes the schema alone.
 * No source states an order, so Review states the caveat.
 */
export const reviewedRoleNotes: readonly RoleNote[] = (
	[
		["ideogram-v4.5-edit", "Up to four reference images", undefined],
		["ideogram-v4.6-edit", "Optional reference images", ideogram46EditPage],
	] as const
).flatMap(([model, quote, page]) =>
	(["catalog", "rest"] as const).map(
		(source): RoleNote => ({
			source,
			schemaSha256: ideogram[model][source],
			model,
			operation: "reference-image-edit",
			wire: "reference_image_urls",
			quote,
			...(page && { page }),
		}),
	),
);
