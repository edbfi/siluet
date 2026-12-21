import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../../shared/media-catalog/poyo-happywan";
import type { StatedType } from "../../../../shared/media-catalog/queue-row";
import { standard26, standardManual } from "./frames/seedance26";
import { translator } from "./image/translator";
import imageNotes from "./image-output-notes.json";
import { happyWanManual } from "./video/happywan";
import { museVideoManual } from "./video/muse";
import { pixverseManual } from "./video/pixverse";
import videoNotes from "./video-output-notes.json";

/** Where a one-output quote stands, bound to the digest of the source it was read from. */
type OutputSource =
	/** The model's OpenAPI spec's `info.description`, at the spec's manifest SHA-256. */
	| { readonly kind: "openapi-info"; readonly spec: string; readonly sha256: string }
	/** A model page recorded in page-reviews.json, at its Markdown SHA-256. */
	| { readonly kind: "page"; readonly url: string; readonly sha256: string }
	/** The input schema's own top-level description, at that source's schema digest. */
	| {
			readonly kind: "schema";
			readonly source: "catalog" | "rest";
			readonly sha256: string;
	  }
	/** The catalog entry's billing statement, at the row's price basis (`row.basis`). */
	| { readonly kind: "billing"; readonly sha256: string };

/**
 * Evidence that one mode of a row without a count field returns one output (spec, "One output
 * per request"). The quote must stand in its bound source; a changed digest makes the note stale.
 */
export type OutputNote = {
	readonly model: string;
	readonly operation: string;
	readonly quote: string;
	readonly source: OutputSource;
	/**
	 * The output type the quote, or the spec at the source's digest, states for a mode with no
	 * `output_format` option.
	 */
	readonly expected?: StatedType;
	/**
	 * The sentence that states the page's one response shape, from the same Output Schema section
	 * as `quote`. A note bound to a Poyo.ai model page (`poyo.ai/models/<slug>/llms.txt`) needs it.
	 */
	readonly shape?: string;
};

const openapiInfo = (path: string, sha256: string) =>
	({ kind: "openapi-info", spec: `/api-manual/image-series/${path}.json`, sha256 }) as const;

// The conditional rows' pages are pinned in page-reviews.json, per operation. Each is silent on
// the output count but gpt-image-2's: "Each request returns a single image", for both modes.
const gptImage2Page = {
	kind: "page",
	url: "https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md",
	sha256: "991a81b61c8f85cfd76ae64ec31d3110f0c879ca5c9e8dd3ed9c95f28ffa0c45",
} as const;
// Closed-absent image rows (G6). The gpt Flare and Sunburst specs each say "generates one image
// from a prompt"; their edits are question 9.
const flareSunburst = [
	[
		"gpt-image-2.5-flare",
		"The GPT Image 2.5 Flare API generates one image from a prompt",
		"gpt-image-2-5-flare",
		"eb55eb22e9175c7c83bb34a0aae4164e83c89d8e80a98b0c6661618a63666e33",
	],
	[
		"gpt-image-2.5-sunburst",
		"The GPT Image 2.5 Sunburst API generates one image from a prompt",
		"gpt-image-2-5-sunburst",
		"aee9105956050aa42167321fb9b2a2b933d73995bf4d004158d82f54c23619d6",
	],
	[
		"gpt-image-2.6-flare",
		"The GPT Image 2.6 Flare API generates one image from a prompt",
		"gpt-image-2-6-flare",
		"baf0974a796185a51a38f38092ac8f3808debd2a35e0ce6b1f41a3dab1ba06b1",
	],
	[
		"gpt-image-2.6-sunburst",
		"The GPT Image 2.6 Sunburst API generates one image from a prompt",
		"gpt-image-2-6-sunburst",
		"fd68e3a9d3dd942a3aa7ca786937c91c3bc0890d12312166f8ecbb376f4cba8d",
	],
] as const;
/** A top-level input description: "Generate one image" belongs to generation (spec, S:57). */
const inputSchema = (source: "catalog" | "rest", sha256: string) =>
	({ kind: "schema", source, sha256 }) as const;
const generateOne = "Generate one image";
// "Generate one [PNG] image. With image_urls, edit or combine the reference images." covers both
// modes, as the spec reads minimax-h3-image's. Each pair of IDs shares its REST schema.
const bothModes = [
	[
		"mai-image-2.6",
		"Generate one PNG image. With image_urls, edit or combine the reference images.",
		"b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b",
	],
	[
		"mai-image-2.6-flash",
		"Generate one PNG image. With image_urls, edit or combine the reference images.",
		"b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b",
	],
	[
		"mai-image-2.7",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf",
	],
	[
		"mai-image-2.7-flash",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf",
	],
	[
		"minimax-h3-image",
		"Generate one image. With image_urls, edit or combine the reference images.",
		"4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f",
	],
] as const;
// Recraft V4.1's spec states one raster image. At this digest its `model` description also says
// "recraft-v4.1-flash, recraft-v4.1, and recraft-v4.1-pro return a WebP raster image", so a
// changed spec drops both the count and the type.
const recraftOne = "generates one raster image";
const recraftSpec = openapiInfo(
	"recraft-v4-1",
	"3ded48d0820e5b0df4ef3bbd8b9bb9191de72fa30adcc548ca9e6168a3db5912",
);
const recraft = ["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"] as const;

/**
 * G7: each derived text-to-video row's own model page shows one `files` item and states the one
 * response shape (spec, "A model page's result example"). `bind-pages.ts` writes them.
 */
const videoOutputNotes = videoNotes as readonly OutputNote[];
/**
 * Image rows whose own model page shows one `files` image and states the one response shape, under
 * the image modes' prose. `bind-pages.ts` writes them too.
 */
const imageOutputNotes = imageNotes as readonly OutputNote[];

export const outputNotes: readonly OutputNote[] = [
	...poyoHappyWanModels.flatMap((model) =>
		happyWanOperations.map(
			(operation): OutputNote => ({
				model,
				operation,
				source: { kind: "page", ...happyWanManual },
				quote: "A finished task returns one 24 fps video file",
			}),
		),
	),

	{
		model: standard26,
		operation: "text-to-video",
		source: { kind: "page", ...standardManual },
		quote: "A completed task returns one 24 fps MP4 video file",
	},
	...["text-to-video", "first-frame-to-video", "reference-to-video"].map(
		(operation): OutputNote => ({
			model: "muse-video-2",
			operation,
			source: { kind: "page", ...museVideoManual },
			quote:
				'A finished task returns one `720p` 24 fps H.264 MP4 video file (`file_type: "video"`) with a synchronized native AAC audio track.',
		}),
	),
	...["text-to-video", "first-frame-to-video", "reference-to-video"].map(
		(operation): OutputNote => ({
			model: "pixverse-v7",
			operation,
			source: { kind: "page", ...pixverseManual },
			quote: "A completed task returns one MP4 video file",
		}),
	),
	...videoOutputNotes,
	...imageOutputNotes,
	{
		model: translator.model,
		operation: translator.operation,
		quote: "A finished task returns one translated image in `files` with `file_type: image`.",
		source: { kind: "page", ...translator.guide },
	},
	...flareSunburst.map(([model, quote, path, sha256]) => ({
		model,
		operation: "text-to-image",
		quote,
		source: openapiInfo(path, sha256),
	})),
	// The -fixed REST inputs carry no description; the catalog input's "one image" is generation's.
	...(
		[
			["gpt-image-2.5-fixed", "21e7b1d47bd9af442b1f24b651713bc9768578f81a6bb610d36c64da205e4e28"],
			["gpt-image-2.6-fixed", "a9e3e1e3ff46312f5d4e6e6e39ae730bc9bce9ac1c5d1824b96df8421e1c4d8b"],
		] as const
	).map(([model, sha256]) => ({
		model,
		operation: "text-to-image",
		quote: generateOne,
		source: inputSchema("catalog", sha256),
	})),
	...bothModes.flatMap(([model, quote, sha256]) =>
		(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
			model,
			operation,
			quote,
			source: inputSchema("rest", sha256),
			// "Generate one PNG image": MAI Image 2.6 has no output_format option.
			...(quote.includes("PNG") && { expected: "png" as const }),
		})),
	),
	...recraft.map((model) => ({
		model,
		operation: "text-to-image",
		quote: recraftOne,
		expected: "webp" as const,
		source: recraftSpec,
	})),
	...(
		[
			["gpt-image-2", "text-to-image"],
			["gpt-image-2-edit", "reference-image-edit"],
		] as const
	).map(([model, operation]) => ({
		model,
		operation,
		quote: "Each request returns a single image.",
		source: gptImage2Page,
	})),
	// FLUX 3.1 (both editions, line 78) and Muse Image 2 (line 144) state the count
	// independently of the model pages' example responses.
	...[
		{
			models: ["flux-3.1-image", "flux-3.1-image-fast"],
			url: "https://docs.poyo.ai/api-manual/image-series/flux-3-1-image.md",
			sha256: "0080c27e7b9edcae177ea339c9850982a11a4a560897db03eb2c1e768334ab39",
		},
		{
			models: ["muse-image-2"],
			url: "https://docs.poyo.ai/api-manual/image-series/muse-image-2.md",
			sha256: "ce3c8d90c1fbcc006870ad7dfa6ecc8b90c42ed66b186c60fecab93cd561d141",
		},
	].flatMap(({ models, url, sha256 }) =>
		models.flatMap((model) =>
			(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
				model,
				operation,
				quote: "Each request generates one image",
				source: { kind: "page", url, sha256 } as const,
			})),
		),
	),
	// Nano Banana 3, closed-absent and added at 31c3c39: its docs page's Output section (line 66)
	// states one image per request, and its Notes repeat it (line 163). MAGI-2's one MP4 binds
	// through its model page (G7), whose example also names the container.
	...(["text-to-image", "reference-image-edit"] as const).map((operation) => ({
		model: "nano-banana-3",
		operation,
		quote: "Each request returns one image",
		source: {
			kind: "page",
			url: "https://docs.poyo.ai/api-manual/image-series/nano-banana-3.md",
			sha256: "5488b2e7d3e51e8cd84575be8205ae20e6c39fa1dcc6febad3b153c6689ef16c",
		} as const,
	})),
	{
		model: "qwen-image-2.1",
		operation: "text-to-image",
		quote: "The Qwen Image 2.1 API generates one image from text",
		source: openapiInfo(
			"qwen-image-2-1",
			"93a072aed810078eac0fc927c7a81298bacfdeaaeaba51e512dff6380d6919aa",
		),
	},
	{
		model: "seedream-5.0-flash",
		operation: "text-to-image",
		quote: "The Seedream 5.0 Flash API generates one image from text",
		source: openapiInfo(
			"seedream-5-0-flash",
			"767b459336c42f30a351e70ec65fbb3a0e0536f4bc147e953416b48dabab2e1b",
		),
	},
	// The transparent PNG is its one output, at the input's size (G5 places the row; G6 queues it).
	{
		model: "bria-rmbg-3.0",
		operation: "image-background-removal",
		quote: "removes the background from one image and returns a transparent PNG at the input size",
		expected: "png",
		source: openapiInfo(
			"bria-rmbg-3-0",
			"06544075ddab1b371327bd46b42d7c7ed1024779853a9cafd62bb90a7835436e",
		),
	},
];

/**
 * Operations whose sources state no output count for that mode, held by an open question, by
 * `model operation`. Question 6: no qwen-image-3 source states a count. Question 9: "generates one
 * image from text, combines up to 10 reference images" (`qwen-image-2.1`) and "generates one
 * image from text or edits 1 to 10 reference images" (`seedream-5.0-flash`) put one image with
 * generation only.
 */
export const outputQuestions: Readonly<Record<string, number>> = {
	"qwen-image-3 text-to-image": 6,
	"qwen-image-3 reference-image-edit": 6,
	"qwen-image-3-pro text-to-image": 6,
	"qwen-image-3-pro reference-image-edit": 6,
	"qwen-image-2.1 reference-image-edit": 9,
	"seedream-5.0-flash-edit reference-image-edit": 9,
	// "Generate one image, or edit reference images when image_urls is non-empty" (2.5-fixed: "or
	// use reference images"): the one image belongs to generation (spec, S:57).
	...Object.fromEntries(
		["2.5-fixed", "2.5-flare", "2.5-sunburst", "2.6-fixed", "2.6-flare", "2.6-sunburst"].map(
			(version) => [`gpt-image-${version} reference-image-edit`, 9],
		),
	),
};
