import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Flux Kontext page, typed only as far as its key verdict needs (G10a T2).
 * Its key stays pending until the page states what the verdict needs.
 */
export const fluxKontextPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/flux-kontext/generation",
	accessed: "2026-12-09",
	markdownSha256: "b5f10c8e006d933a22d3529fd6b8777d8f8518da1e0d8415dda6268e4b4e83e4",
	models: ["flux-kontext-max", "flux-kontext-pro"],
	status: {
		names: [],
		links: [
			{
				line: 209,
				quote:
					"Image generation is an async task. After submission, a task ID is returned. Use the [Get Image Task Status](/docs/en/api-reference/tasks/image-status) endpoint to query generation progress and results.",
			},
		],
	},
	verdicts: {
		"text-to-image": {
			state: "unknown",
			question: "documented one output",
			reason: "one output not stated: “Maximum 1 image” (line 78) limits the input images",
		},
	},
};
