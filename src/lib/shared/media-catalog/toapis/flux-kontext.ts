import type { ToapisPage } from "./descriptor";

/**
 * Stub descriptor of ToAPIs' Flux Kontext page, typed only as far as its key verdict needs (G10a T2).
 * Its key stays pending until the page states what the verdict needs.
 */
export const fluxKontextPage: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/flux-kontext/generation",
	accessed: "2026-12-04",
	markdownSha256: "594b359c80cd7ad01056c816d924e6ffff084a7cfcd37da18cfe220aca446c25",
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
