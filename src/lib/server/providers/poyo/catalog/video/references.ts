import {
	happyWanInputs,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import { runwayReference } from "../../../../../shared/video-studio/runway";
import type { ReferenceNote } from "../references";
import { happyWanManual } from "./happywan";
import { kling4Manual } from "./kling4";
import { museVideoManual } from "./muse";
import { pixverseManual } from "./pixverse";
import { runwayInput, runwayManual } from "./runway";
import {
	kling4Schemas,
	klingO3,
	magi2,
	museVideo2,
	pixverseV7,
	seedance2,
	veoImageModels,
	veoOfficial,
} from "./schemas";

// Reviewed reference notes for the Poyo.ai video reference modes (G8b; catalog engine spec,
// "References"). The engine reads no wire name as a role: each row's reference input is
// typed as ordered image references only through a note bound to its row's schema digest, whose
// quote stands in that schema's description, and where the provider gives them, its documented
// maximum, its order promise and the prompt's naming hint. A row without a note stays pending
// ("reference role not quoted"), including Omni Flash.

const docsPage = (slug: string, sha256: string, quote: string) => ({
	url: `https://docs.poyo.ai/api-manual/video-series/${slug}.md`,
	sha256,
	quote,
});

const note = (
	model: string,
	schemaSha256: string,
	quote: string,
	extra: Partial<ReferenceNote> = {},
): ReferenceNote => ({
	source: "catalog",
	schemaSha256,
	model,
	operation: "reference-to-video",
	wire: "reference_image_urls",
	quote,
	...extra,
});

const atImage = { template: "@Image{n}", first: 1 } as const;
const imageN = { template: "Image {n}", first: 1 } as const;
const seedance2Order =
	"You can reference images in the prompt by order, such as @Image1 or @Image2.";
const klingOrder = "Reference images, referenced as @Image1, @Image2, and so on, in array order.";
const klingO3Four = "Reference image URLs for `reference-to-video`, up to 4 items.";
const wan30 = "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b";

export const veoReferenceQuote = "`reference`: requires exactly 3 `image_urls`";

/** One note per reviewed reference mode. */
export const videoReferenceNotes: readonly ReferenceNote[] = [
	note(
		"muse-video-2",
		museVideo2,
		"reference image URLs referenced in order as @Image1, @Image2, and so on.",
		{
			order: true,
			hint: atImage,
			page: {
				...museVideoManual,
				quote: "mapped sequentially to `@Image1`, `@Image2`, and so on.",
			},
		},
	),
	note(
		"pixverse-v7",
		pixverseV7,
		"Reference-to-video mode. From 1 to 30 publicly accessible HTTP or HTTPS image URLs (JPEG, PNG, or WebP, up to 20 MiB, up to 10,000 px per side), referenced in order as @image1, @image2, and so on in prompt.",
		{
			order: true,
			hint: { template: "@image{n}", first: 1 },
			page: { ...pixverseManual, quote: "mapped sequentially to `@image1`, `@image2`, and so on." },
		},
	),
	// Manual 44 permits images alone. Both pinned schemas cap this array at 50.
	...poyoHappyWanModels.map((model) =>
		note(model, happyWanInputs.catalog, "Up to 50 reference images.", {
			order: true,
			hint: { template: "Image{n}", first: 1 },
			page: {
				...happyWanManual,
				quote:
					"Reference labels count independently per media type (`Image1`, `Video1`, `Audio1`) in array order.",
			},
		}),
	),
	...veoImageModels.map((model) =>
		note(model, veoOfficial, veoReferenceQuote, {
			wire: "image_urls",
			quoteAt: "generation_type",
			documentedMax: 3,
		}),
	),
	note(
		"magi-2",
		magi2,
		"Reference mode. Up to 10 images for characters, objects, scenes or style.",
		{
			page: docsPage(
				"magi-2",
				"fe807ae794df5ca7bc64787e775bdd8119819e358e3ae8a552aa4d99b5747b3c",
				"send any combination of `reference_image_urls`, `reference_video_urls` and `reference_audio_urls`",
			),
		},
	),
	note(
		runwayReference.model,
		runwayInput,
		"Optional reference image list. Supports at most one image URL",
		{ wire: "image_urls", page: runwayManual },
	),
	// The example includes audio. The combined count allows images alone, without a naming promise.
	note(
		"flux-3.1/reference-to-video",
		"f37ad4815b4f770c1540fc5263afc51d0919573f485077328f58fe22987d786a",
		"Up to 8 reference image URLs (PNG, JPEG, or WebP, up to 20 MB each).",
		{
			wire: "image_urls",
			page: docsPage(
				"flux-3-1",
				"6883359812f9bceb4b1783087e448fea14eaa119046121b87c25de5961c2c866",
				"In `flux-3.1/reference-to-video`, supply 1 to 8 reference assets in total across `image_urls`, `reference_video_urls`, and `reference_audio_urls` combined.",
			),
		},
	),
	note(
		"gemini-omni-1.1-flash",
		"d6766e29ca57916585da8b7cb453339087258d31287b16718d04bfb2be9c017e",
		"Reference images. At most 5 are allowed with a reference video.",
	),
	note(
		"gemini-omni-1.2-flash",
		"ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
		"Up to 10 reference images.",
	),
	// Grok's prompt names the references from <IMAGE_0>; no source says which item is which.
	note(
		"grok-imagine-video-1.5",
		"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
		"Reference images for reference-to-video.",
		{
			hint: { template: "<IMAGE_{n}>", first: 0 },
			page: {
				url: "https://poyo.ai/models/grok-imagine-video-1-5/llms.txt",
				sha256: "7d9b678354956b8b9532ef47894894ffa3852c441404ea1e54ced36442c6d9f7",
				quote: "In reference mode, use <IMAGE_0>, <IMAGE_1>, etc.",
			},
		},
	),
	note(
		"h3-max",
		"a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
		"Subject or style images",
		{
			order: true,
			hint: imageN,
			page: docsPage(
				"h3-max",
				"eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
				"Mention references in the prompt as `Image 1`, `Video 1`, and `Audio 1`, following the order in each list.",
			),
		},
	),
	note(
		"hailuo-03",
		"3c1c62df8728e05689c50c207c8109bbd8584b13c36478bd3197d512294a66a9",
		"Reference assets by modality and order, for example Image 1, Video 1, or Audio 1.",
		{ quoteAt: "prompt", order: true, hint: imageN },
	),
	note(
		"happy-horse",
		"b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
		"For reference-to-video, provide 1-9 images and refer to them as character1, character2, and so on in the prompt.",
		{
			documentedMax: 9,
			order: true,
			hint: { template: "character{n}", first: 1 },
			page: docsPage(
				"happy-horse",
				"fe5d8d3e92e1cc5035fbf632f16627b54ae81a63e61965640006427a9e775a20",
				"Reference the images in prompt text as `character1`, `character2`, and so on, matching the order of `reference_image_urls`.",
			),
		},
	),
	note(
		"happy-horse-1.1",
		"997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
		"Reference images for reference-to-video.",
	),
	note("kling-4.0", kling4Schemas.catalog, klingOrder, {
		page: {
			...kling4Manual,
			quote: "Reference indexes start at 1 and follow the order of the corresponding input array.",
		},
		order: true,
		hint: atImage,
	}),
	note(
		"kling-4.0-flash",
		"166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
		klingOrder,
		{ order: true, hint: atImage },
	),
	note("kling-o3/4K", klingO3, klingO3Four, { documentedMax: 4 }),
	...["kling-o3/pro", "kling-o3/standard"].map((model) =>
		note(model, klingO3, klingO3Four, {
			operation: "image-reference-to-video",
			documentedMax: 4,
		}),
	),
	...["seedance-2", "seedance-2-fast"].map((model) =>
		note(model, seedance2, seedance2Order, { order: true, hint: atImage }),
	),
	note(
		"seedance-2-mini",
		"7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
		"Optional reference image URLs for reference-to-video mode.",
	),
	// Seedance 2.5's schema describes no field, so its page alone carries the note.
	note("seedance-2.5", "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921", "", {
		hint: atImage,
		page: docsPage(
			"seedance-2.5",
			"33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946",
			"Mention them in the prompt as `@Image1`, `@Video1`, or `@Audio1`.",
		),
	}),
	note(
		"seedance-2.5-flash",
		"d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
		"Refer to reference media in upload order as @Image1",
		{
			quoteAt: "prompt",
			order: true,
			hint: atImage,
			page: docsPage(
				"seedance-2-5-flash",
				"ab1294a7fba9877b01f3c3448595c92778abd820679c1e04fc8c3cf1ac469c3d",
				"Reference indexes start at 1 and follow the order of the corresponding input array.",
			),
		},
	),
	note(
		"seedance-2.6",
		"22153b2be7371dda45b41262e422554d9c37698bd66122b6c40679713132e603",
		"addressed in order as @Image1, @Image2, and so on.",
		{
			order: true,
			hint: atImage,
			page: docsPage(
				"seedance-2-6",
				"13bca728aa44f1c5dfb2ccc7e72d4aaad631d0efe2ef13d928fcee6aa4242c7b",
				"Reference tags count independently per media type in array order",
			),
		},
	),
	note(
		"seedance-2.6-flash",
		"cbe2870c1b9d5d26a0d8af90ee66ff1db824754c6b27d10e2c8c3be0e6d7d15d",
		"addressed in order as @Image1, @Image2, and so on.",
		{
			order: true,
			hint: atImage,
			page: docsPage(
				"seedance-2-6-flash",
				"1c59dbaf976f7a8913f33d9588fdadb36b7d50441c55462c05e7be1acce64d00",
				"Reference tags count independently per media type in array order",
			),
		},
	),
	note(
		"vidu-q4",
		"52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
		"Provide 1-12 reference images.",
	),
	note(
		"wan2.7-reference-to-video",
		"46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919",
		"Reference images for wan2.7-reference-to-video.",
	),
	...["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"].map((model) =>
		note(model, wan30, "Reference images for reference-to-video."),
	),
];
