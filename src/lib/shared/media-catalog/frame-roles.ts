// Reviewed role notes for the frame slots of Poyo.ai frame rows (catalog engine spec, "Frame
// roles"). The engine reads no wire name as a role: each slot of a first-frame or
// first-and-last-frame operation is typed from a note bound to its row's catalog hash, whose quote
// stands in that schema's description of the slot's wire, or in a pinned docs page's review under
// `roles` at the page's SHA-256. A row without a quoted role for each slot stays pending.

/** The two frame operations a derived Poyo.ai video row can be built for (G8). */
export const frameOperations = ["first-frame-to-video", "first-and-last-frame-to-video"] as const;
export type FrameOperation = (typeof frameOperations)[number];

/** Whether an operation is a frame operation. */
export const isFrameOperation = (operation: string): operation is FrameOperation =>
	(frameOperations as readonly string[]).includes(operation);

export type FrameRole = "start" | "end";

/** The roles each frame operation sends, in order. */
export const operationRoles: Readonly<Record<FrameOperation, readonly FrameRole[]>> = {
	"first-frame-to-video": ["start"],
	"first-and-last-frame-to-video": ["start", "end"],
};

/**
 * One frame slot: its wire, its index within an array wire (none on a scalar wire such as
 * `start_image_url`), its role, and the provider's words that give the role.
 */
export type FrameSlot = {
	readonly wire: string;
	readonly index?: number;
	readonly role: FrameRole;
	readonly quote: string;
};

export type FrameRoleNote = {
	readonly model: string;
	readonly operation: FrameOperation;
	/** The row's catalog schema SHA-256. */
	readonly schemaSha256: string;
	readonly slots: readonly FrameSlot[];
	/** A docs page whose review records each slot's quote under `roles`, at this SHA-256. */
	readonly page?: { readonly url: string; readonly sha256: string };
};

const ff = "first-frame-to-video" as const;
const flf = "first-and-last-frame-to-video" as const;

/** A note per frame operation of an array-wire row whose description names both roles. */
const ordered = (
	model: string,
	schemaSha256: string,
	start: string,
	end: string,
	operations: readonly FrameOperation[] = [ff, flf],
): FrameRoleNote[] =>
	operations.map((operation) => ({
		model,
		operation,
		schemaSha256,
		slots: [
			{ wire: "image_urls", index: 0, role: "start", quote: start },
			...(operation === flf
				? [{ wire: "image_urls", index: 1, role: "end" as const, quote: end }]
				: []),
		],
	}));

/** A note per frame operation of a row with scalar start and end wires. */
const scalar = (
	model: string,
	schemaSha256: string,
	start: string,
	end: string,
	operations: readonly FrameOperation[] = [ff, flf],
): FrameRoleNote[] =>
	operations.map((operation) => ({
		model,
		operation,
		schemaSha256,
		slots: [
			{ wire: "start_image_url", role: "start", quote: start },
			...(operation === flf ? [{ wire: "end_image_url", role: "end" as const, quote: end }] : []),
		],
	}));

const both = (quote: string) => [quote, quote] as const;

const flux3 = "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c";
const kling30 = "f852ca467199b1b66f484e41a65210bbddae2722ccbe1db856fae81557652a0f";
const klingO3 = "9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225";
const kling16 = "6778c00251972c2504f27559295ad61e7905dd10da1b18a2a0bd3e1ad98a2804";
const kling21 = "82119d2525581cc169f1f42706c599bd265cd40d8db492f5fcd3315b107473c3";
const kling30Turbo = "c3a887caedac099bbc8bb610f89ddfb0f8172fce381674c8c36b5766dcd19979";
const seedance2 = "ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0";
const veo = "e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86";
const veoOfficial = "0637c6a9e37f88c8f3c50c25b19bf27799c4e82942861b5fe3086d6442f7b841";
const wan30 = "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b";
const hailuo02 = "fdc2e5aebec6f3cfc3b7ea0ca3719c9281a422def88ba4699cb0250f139e6fc1";

/** PixVerse V6 Max's docs page, read anonymously on 2026-11-30 at this digest. */
export const pixversePage = {
	url: "https://docs.poyo.ai/api-manual/video-series/pixverse-v6-max.md",
	sha256: "9215de8bfd6bcf70a4c8b9cf1cc83f772ec619ffa0abb961cdb3616b387814f8",
} as const;

/**
 * Every reviewed frame role note. Rows whose sources name no start role keep none, so their
 * frame operations stay pending with "role not quoted": `grok-imagine`, `omni-flash`,
 * `runway-gen-4.5`, `seedance-1.0-pro`, `wan2.2-image-to-video-fast`, `wan2.5-` and
 * `wan2.6-image-to-video`, both Veo first-frame keys ("Frame mode: first image is the start
 * frame" binds two images, not one), the Veo Official first-frame keys, and `seedance-2.5`, whose
 * schema has no description. `hailuo-02`, `hailuo-02-pro` and `kling-2.6` quote only their ending
 * frame: `image_urls` reads as references, so their start slot is unquoted.
 */
export const frameRoleNotes: readonly FrameRoleNote[] = [
	...ordered(
		"flux-3-max/image-to-video",
		"64722df30e44256420636bed523ffbc3a08afe3d5ee76dc36128ec35b811e1ff",
		"One starting image",
		"optionally followed by an ending image",
	),
	...ordered("flux-3/image-to-video", flux3, "item 0 is the first frame", "", [ff]),
	...ordered(
		"flux-3/first-last-frame-to-video",
		flux3,
		"item 0 is the first frame",
		"item 1 is the last frame",
		[flf],
	),
	...ordered(
		"gemini-omni-1.1-flash",
		"d6766e29ca57916585da8b7cb453339087258d31287b16718d04bfb2be9c017e",
		"First frame and optional last frame images.",
		"First frame and optional last frame images.",
	),
	...ordered(
		"gemini-omni-1.2-flash",
		"ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
		...both("First frame and optional last frame, in order."),
	),
	...ordered(
		"grok-imagine-video-1.5",
		"2ce8f7e1cae03236586697aab234a4bf2a7d3af28a71afe4d07a9f4a8a1b0748",
		"Single first-frame image for image-to-video.",
		"",
		[ff],
	),
	...ordered(
		"h3-max",
		"a6ed2d836a9301a26981500d1632c33c902732776f8e24cb692f09c61f02b3d4",
		...both("Starting frame and optional ending frame"),
	),
	...ordered(
		"h3-max-turbo",
		"40832515dde164fe9d0aaedc8023bf2e39d49ed89157bb4dfef55799ac7998f4",
		...both("First frame and optional last frame, in that order."),
	),
	...ordered(
		"hailuo-03",
		"3c1c62df8728e05689c50c207c8109bbd8584b13c36478bd3197d512294a66a9",
		...both("Starting frame and optional ending frame."),
	),
	...scalar(
		"hailuo-2.3",
		"b911ce491899639b69eefdca3f33656c57c941118d5500e28aed1052338f65c3",
		"Optional first-frame image URL",
		"",
		[ff],
	),
	...ordered(
		"happy-horse",
		"b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
		"Single-item first-frame image URL array for image-to-video.",
		"",
		[ff],
	),
	...ordered(
		"happy-horse-1.1",
		"997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1",
		"Single-item first-frame image URL array for image-to-video.",
		"",
		[ff],
	),
	...scalar(
		"kling-1.6/pro",
		kling16,
		"First frame image URL for image-to-video",
		"Last frame image URL for Pro image-to-video",
	),
	...scalar("kling-1.6/standard", kling16, "First frame image URL for image-to-video", "", [ff]),
	...scalar(
		"kling-2.1/pro",
		kling21,
		"Required first frame image URL",
		"Optional last frame image URL",
	),
	...scalar("kling-2.1/standard", kling21, "Required first frame image URL", "", [ff]),
	...scalar(
		"kling-2.5-turbo-pro",
		"ea8ba139fa21becb1ce08747b34d3137e8fedb6f0c687bcf8c641461181a71fe",
		"Optional first frame image URL",
		"Optional last frame image URL",
	),
	...["kling-3.0-turbo/pro", "kling-3.0-turbo/standard"].flatMap((model) =>
		ordered(model, kling30Turbo, "Optional first-frame image URL array.", "", [ff]),
	),
	...ordered(
		"kling-3.0/4K",
		"a50b59b2c7d464410d00be018c298ba92633582664c23e524d0e4a1b2e209d17",
		"`image_urls[0]` is the start frame",
		"`image_urls[1]` is the end frame",
	),
	...["kling-3.0/pro", "kling-3.0/standard"].flatMap((model) =>
		ordered(model, kling30, ...both("provide start and end frame URLs")),
	),
	...ordered(
		"kling-4.0",
		"cc88ed1db96333ec4fe3061f3a4298184dd67bc6c6dc5f4866f23e8d78bbc276",
		...both("Ordered first and optional last frame."),
	),
	...ordered(
		"kling-4.0-flash",
		"166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
		"Start frame for image-to-video",
		"",
		[ff],
	),
	...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].flatMap((model) =>
		ordered(
			model,
			klingO3,
			"In `image-to-video`, `image_urls[0]` is sent as `image_url`",
			"`image_urls[1]` is sent as `end_image_url`",
		),
	),
	...ordered(
		"ltx-2.5-fast",
		"d8a0f9f840792c62ea25dafd0e34d1ca930519b5aafed8df479d8e6de751a7b5",
		...both("Start frame and optional end frame, in order (image-to-video)."),
	),
	...ordered(
		"ltx-2.5-pro",
		"d2971b4708dbf60f5dae1c8805c5b8f6794f1bfaad2b44499fea6168b35b7fe2",
		...both("Start frame and optional end frame, in order (image-to-video)."),
	),
	// Its schema says only "Exactly one public HTTP or HTTPS image URL"; the docs page names the mode.
	{
		model: "pixverse-v6-max",
		operation: ff,
		schemaSha256: "ac75d2b2e83d8ed99ec594cbbbb349d91bd4f19bfb0a5978c5ed0a1b10b577e1",
		slots: [
			{
				wire: "image_urls",
				index: 0,
				role: "start",
				quote:
					"Provide exactly one URL in `image_urls`. `prompt` is required. The output follows the image",
			},
		],
		page: pixversePage,
	},
	...ordered(
		"seedance-1.5-pro",
		"35e396fc170a02b7264777f407fc26428e62e4fa8f0f872ba93da56651437218",
		"1st image as the first frame",
		"2nd image as the last frame",
	),
	...["seedance-2", "seedance-2-fast"].flatMap((model) =>
		ordered(
			model,
			seedance2,
			"Index 0 is mapped to the starting frame",
			"index 1 is mapped to the optional ending frame",
		),
	),
	...ordered(
		"seedance-2-mini",
		"7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390",
		"Index 0 is the starting frame",
		"index 1 is the optional ending frame",
	),
	...ordered(
		"seedance-2.5-flash",
		"d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86",
		...both("First frame and optional last frame, in order."),
	),
	...["veo3.1-fast", "veo3.1-quality"].flatMap((model) =>
		ordered(
			model,
			veo,
			"Frame mode: first image is the start frame",
			"second image is the end frame",
			[flf],
		),
	),
	...["veo3.1-fast-official", "veo3.1-quality-official", "veo3.1-lite-official"].flatMap((model) =>
		ordered(model, veoOfficial, ...both("2 images: first/last-frame video."), [flf]),
	),
	...ordered(
		"vidu-q4",
		"52bfed0e7e12fa41091d186fe0f2243aea373c36bc958437a154d099458eefb4",
		"Exactly one starting-frame image for image-to-video.",
		"",
		[ff],
	),
	...ordered(
		"wan2.7-image-to-video",
		"46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919",
		"The first item maps to image_url",
		"the second item maps to end_image_url",
	),
	...["wan3.0-image-to-video", "wan3.0-prime-image-to-video"].flatMap((model) =>
		ordered(model, wan30, ...both("Image-to-video start frame and optional end frame.")),
	),
	// `image_urls` reads "Reference image URLs for image-to-video generation": only the end is quoted.
	...["hailuo-02", "hailuo-02-pro"].map(
		(model): FrameRoleNote => ({
			model,
			operation: flf,
			schemaSha256: hailuo02,
			slots: [
				{
					wire: "end_image_url",
					role: "end",
					quote: "the image to use as the last frame",
				},
			],
		}),
	),
	{
		model: "kling-2.6",
		operation: flf,
		schemaSha256: "82339f41b24cd31d5fe9bbe886f32ef3cc54c10e64ee27fc30038cef6bcf8208",
		slots: [{ wire: "end_image_url", role: "end", quote: "the image to use as the last frame" }],
	},
];

/**
 * The slots one operation of a row sends, in role order, when its notes quote every role; null
 * when a role is not quoted.
 */
export function slotsFor(
	notes: readonly FrameRoleNote[],
	operation: FrameOperation,
): readonly FrameSlot[] | null {
	const slots = notes.filter((note) => note.operation === operation).flatMap((note) => note.slots);
	const ordered = operationRoles[operation].map((role) => slots.find((slot) => slot.role === role));
	return ordered.every((slot) => !!slot) ? (ordered as FrameSlot[]) : null;
}
