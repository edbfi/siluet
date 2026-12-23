import type { AdmittedPage, ToapisPage } from "./descriptor";

// The December 13 page is historical evidence. On December 18 the URL
// redirected to another ID, without promising an alias or retiring this one.
const availability = {
	state: "pending",
	reason:
		"availability: the guide redirects to muse-image-2 and the catalog no longer lists muse-image",
} as const;

export const museImagePage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/muse-image/generation",
	accessed: "2026-12-13",
	markdownSha256: "4c4c8fd35a348b19a7faf55e10c7217756723ab9518671f8837255e880dfacab",
	models: ["muse-image"],
	status: {
		names: [],
		links: [
			{
				line: 206,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve task status and final images (once completed, the image URL is returned at `result.data[0].url`). See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous notifications.",
			},
		],
	},
	verdicts: { "text-to-image": availability, "reference-image-edit": availability },
};

// models.md:169 lists this exact ID. image-status.md:5,317–404,431–468,514–530
// covers polling, results, errors and billing. Recheck both before changing a pin.
export const museImage2Evidence = {
	catalog: "943039cf7ec7a37211bf6dfc71f4e5b2a38ce6219d4529abfd68cede60f7d318",
	imageStatus: "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f",
} as const;

const resolution = {
	line: 49,
	quote:
		"Output image resolution tier (also accepts `image_size`). Defaults to `1K`. Supported values:",
};
const size = {
	line: 60,
	quote:
		"Output image aspect ratio or exact pixel size (also accepts `aspect_ratio`). Defaults to `1:1`. Supported formats:",
};
const references = {
	line: 74,
	quote:
		"Array of reference image URL strings for image-to-image generation or editing (also accepts `reference_images`). Up to `20` images; each URL must be publicly accessible. The reference image count does not change the output image count.",
};
const webhook = {
	line: 90,
	quote:
		"Optional webhook callback URL invoked when the task completes (`callback_url` is also accepted). Configure and enable [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) on your API Key first.",
};

// Lines 11–18 distinguish text from edits. Billing is per generated image and tier (130).
export const museImage2Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/muse-image-2/generation",
	accessed: "2026-12-23",
	markdownSha256: "75629e9bc8161eaafd8dfbe16953fde0decf7a90870886cab22e55b77be0ca3e",
	models: ["muse-image-2"],
	status: {
		names: [],
		links: [
			{
				line: 126,
				quote:
					"Use the returned `id` to poll [Get Image Task Status](/docs/en/api-reference/tasks/image-status) for progress and the final image URL.",
			},
			{
				line: 228,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve task status and final images (once completed, the image URL is returned at `result.data[0].url`). See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous notifications.",
			},
		],
	},
	origin: { line: 5, quote: "**API:** POST https://api.toapis.com/v1/images/generations" },
	oneOutput: {
		line: 13,
		quote:
			"- Supports `1K` and `2K` resolution tiers, `auto` and `10` aspect ratios, exact pixel sizes (such as `759x645`), and up to `20` reference images, returning `1` image per request",
	},
	d4: { state: "open-absent" },
	count: 1,
	saveBound: { mode: "tier", statement: "gallery" },
	edit: {
		// Siluet has qualified ten, the guide's limit when it was read on 2026-12-18.
		max: 10,
		documentedMax: 20,
		countQuote: references,
		order: {
			line: 43,
			quote:
				"When passing multiple reference images, use case-sensitive 1-based tags such as `@Image1` and `@Image2` in `prompt` to reference items by their order in `image_urls`.",
		},
		// No model-specific file limits. The shared ToAPIs upload cap still applies.
		file: {},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 41,
				quote:
					"Text description for image generation or editing. Supports both English and Chinese prompts.",
			},
			gap: { state: "unknown", reason: "prompt limit not documented", question: 10 },
		},
		// Lines 47–52.
		{
			wire: "resolution",
			kind: "enum",
			quote: resolution,
			values: ["1K", "2K"],
			default: "1K",
		},
		// Lines 58–64. Exact pixels must be positive integers. The guide states no range.
		{
			wire: "size",
			kind: "enum",
			quote: size,
			values: ["auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
			default: "1:1",
			held: {
				values: ["auto"],
				slice: "G10a",
				reason: "the `auto` ratio is not reviewed for use",
				envelope: false,
			},
			custom: {
				gap: {
					state: "unknown",
					reason: "explicit pixel sizes have no documented range",
					question: 11,
				},
			},
		},
		{
			wire: "n",
			kind: "count",
			quote: {
				line: 70,
				quote:
					"Number of images to generate per request, fixed at `1` (values greater than `1` are rejected).",
			},
			min: 1,
			max: 1,
			default: 1,
		},
	],
	combinations: [],
	recorded: [
		{ wire: "image_size", reason: "alias", quote: resolution },
		{ wire: "aspect_ratio", reason: "alias", quote: size },
		{ wire: "reference_images", reason: "alias", quote: references },
		{
			wire: "client_business_id",
			reason: "business identifier",
			quote: {
				line: 86,
				quote:
					"Optional business identifier for your task, such as an order or transaction ID. You can query the task by this value through the same status endpoint.",
			},
		},
		{ wire: "webhook", reason: "callback", quote: webhook },
		{ wire: "callback_url", reason: "alias", quote: webhook },
	],
};
