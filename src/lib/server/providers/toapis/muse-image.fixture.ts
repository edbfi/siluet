// Offline only. Both guides name api.toapis.com on line 5. Keep these keys out
// of the registry until the provider-wide origin decision. The recording
// transport exercises the shipped toapis.com path and establishes no alias.
import { createHash } from "node:crypto";
import ledger from "../../../../../docs/media-catalog.v1.json";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { toapisQueueRows, toapisSchemas } from "../../../../../scripts/media-catalog/toapis-derive";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { imageQueueRowFor } from "../../../shared/media-catalog/image-queue-row";
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import type { AdmittedPage } from "../../../shared/media-catalog/toapis/descriptor";

// https://docs.toapis.com/docs/en/api-reference/tasks/image-status.md (2026-12-13)
// GET by task ID (5, 39–43), states (461–468, plus pending on the model page at 100),
// one URL and Unix expiry (199–219, 359–381), optional billing (389), 30-day
// retention (514–522). Retry-After covers polling (530). No safe POST retry is stated.
const statusGuide = "6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f";

const sizeQuote = {
	line: 47,
	quote:
		"Output image aspect ratio (also accepts `aspect_ratio`). Defaults to `1:1`. Supported values (10 ratios):",
};
const countQuote = {
	line: 62,
	quote:
		"Number of images to generate per request, fixed at `1` (values greater than `1` are rejected).",
};
const referencesQuote = {
	line: 66,
	quote:
		"Array of reference image URL strings for image-to-image generation or editing (also accepts `reference_images`). Up to `10` images; each URL must be publicly accessible. The reference image count does not change the output image count.",
};

// The queued generation.task (191–200) uses its id for status and one result URL (206).
// Dimensions are automatic (56). Flat per-image billing (13) gives no rate.
export const museImagePage: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/muse-image/generation",
	accessed: "2026-12-13",
	markdownSha256: "4c4c8fd35a348b19a7faf55e10c7217756723ab9518671f8837255e880dfacab",
	models: ["muse-image"],
	origin: {
		line: 5,
		quote: "**API:** POST https://api.toapis.com/v1/images/generations",
	},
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
	oneOutput: countQuote,
	count: 1,
	edit: {
		max: 10,
		countQuote: referencesQuote,
		// No model-specific file limit or order guarantee (18, 66–69).
		file: {},
		fileQuote: {
			line: 18,
			quote:
				"`image_urls` only accepts publicly accessible HTTP(S) image URLs, not base64 or Data URI payloads. Use the [Upload Image API](/docs/en/api-reference/uploads/images) to upload local images and obtain URLs first.",
		},
	},
	d4: { state: "open-absent" },
	saveBound: { mode: "tier", statement: "gallery" },
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 41,
				quote:
					"Text description for image generation or editing. Supports both English and Chinese prompts.",
			},
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: sizeQuote,
			values: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
			default: "1:1",
		},
		{
			wire: "n",
			kind: "count",
			quote: countQuote,
			min: 1,
			max: 1,
			default: 1,
		},
	],
	combinations: [],
	recorded: [
		{
			wire: "aspect_ratio",
			quote: sizeQuote,
			reason: "alias",
		},
		{
			wire: "reference_images",
			quote: referencesQuote,
			reason: "alias",
		},
		{
			wire: "client_business_id",
			quote: {
				line: 78,
				quote:
					"Optional business identifier for your task, such as an order or transaction ID. You can query the task by this value through the same status endpoint.",
			},
			reason: "business identifier",
		},
		{
			wire: "callback_url",
			quote: {
				line: 82,
				quote:
					"Optional webhook callback URL invoked when the task completes. Configure and enable [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) on your API Key first.",
			},
			reason: "callback",
		},
	],
};

// Derive only these two candidates in memory. A new pin needs a fresh review.
const { sources: guides, lifecycleMarkdownPins } = ledger.providers.toapis;
if (
	guides["muse-image"] !== museImagePage.url ||
	guides.imageStatus !== "https://docs.toapis.com/docs/en/api-reference/tasks/image-status" ||
	sources.pages.museImage.sha256 !== museImagePage.markdownSha256 ||
	lifecycleMarkdownPins.imageStatus !== statusGuide
)
	throw new Error("Review the Muse Image generation and status guides again.");

export const museImageRows = toapisQueueRows([museImagePage]);
const candidates = museImageRows.map((row) => {
	const schemas = toapisSchemas(row, museImagePage);
	const contract = createHash("sha256").update(canonicalJson({ row, schemas })).digest("hex");
	return { key: row.key, schemas, contract };
});
const candidate = (key: QueueKey) => candidates.find((item) => sameQueueKey(item.key, key));

export const museImageOptions = {
	rows: {
		row: (key: QueueKey) => imageQueueRowFor(museImageRows, key),
		schemas: (key: QueueKey) => candidate(key)?.schemas,
	},
	contracts: (key: QueueKey) => candidate(key)?.contract,
};
