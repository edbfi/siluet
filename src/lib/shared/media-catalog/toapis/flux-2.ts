import type { AdmittedPage } from "./descriptor";

/** ToAPIs' Flux 2.0 page, typed in full (G10a). Each quote is its line on the page. */
export const flux2Page: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/flux-2/generation",
	accessed: "2026-12-04",
	markdownSha256: "c682d21c8fc02a998cdba88b6dda79b14a8d964c6d671773d10d460443e58bd1",
	models: ["flux-2-flex", "flux-2-pro"],
	status: {
		names: [],
		links: [
			{
				line: 213,
				quote:
					"Image generation is an async task. After submission, a task ID is returned. Use the [Get Image Task Status](/docs/en/api-reference/tasks/image-status) endpoint to query generation progress and results.",
			},
		],
	},
	edit: {
		max: 8,
		countQuote: { line: 71, quote: "- Maximum 8 reference images" },
		file: { maxBytes: 30000000 },
		fileQuote: {
			line: 72,
			quote:
				"- Supports JPEG, PNG, and WebP; up to 30 MB per image via ToAPIs upload and mirroring",
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 88,
		quote:
			"Metadata parameters for additional configuration options (Flux 2.0 currently supports `metadata.resolution` only; each request generates 1 image and does not support `n`, `seed`, `steps`, or `guidance`).",
	},
	d4: {
		state: "open-absent",
	},
	count: null,
	saveBound: {
		mode: "tier",
		statement: "gallery",
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 47,
				quote:
					"Text description for image generation (official BFL limits generally support up to ~4,000 characters).",
			},
			maxLength: 4000,
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 53,
				quote:
					"Image aspect ratio (use `size` for this model; `aspect_ratio`, `width`, and `height` are not used).",
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
			default: "1:1",
		},
		{
			wire: "metadata.resolution",
			kind: "enum",
			quote: {
				line: 96,
				quote: "Output image resolution",
			},
			values: ["1K", "2K"],
			default: "1K",
		},
	],
	combinations: [],
	recorded: [],
};
