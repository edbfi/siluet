import type { ToapisPage } from "./descriptor";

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

const request = {
	state: "pending",
	reason: "request: qualify Muse Image 2 independently of muse-image",
} as const;

export const museImage2Page: ToapisPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/muse-image-2/generation",
	accessed: "2026-12-18",
	markdownSha256: "0367a53ea00b3430a0aa94b683e995b5be38a2e44d71d3d381a1e9853f16b5ea",
	models: ["muse-image-2"],
	status: {
		names: [],
		links: [
			{
				line: 129,
				quote:
					"Use the returned `id` to poll [Get Image Task Status](/docs/en/api-reference/tasks/image-status) for progress and the final image URL.",
			},
			{
				line: 231,
				quote:
					"The `id` in the submission response is the task ID. Use the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve task status and final images (once completed, the image URL is returned at `result.data[0].url`). See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous notifications.",
			},
		],
	},
	verdicts: { "text-to-image": request, "reference-image-edit": request },
};
