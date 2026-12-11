import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on ToAPIs MiniMax H3 Image and GPT-Image-2.6 Flare and Sunburst Official (multi-output
// image sets spec, T2). Pages read anonymously on 2026-12-09; the model pages match the digests
// their descriptors pin (`shared/media-catalog/toapis/minimax-h3-image.ts`,
// `gpt-image-2.6-official.ts`):
// https://docs.toapis.com/docs/en/api-reference/images/minimax-h3-image/generation.md
//   3c5ec2e24dd60a2d99e18f844b94baa505ad03c4576e7f10e3654bcbc3317a84
//   :37 "Number of images to generate, range 1-10 (defaults to `1` when omitted; passing `0`
//       returns `400`). The actual number of successful images may be lower than requested."
//   :165 "`result.data` contains only successful images. Each item's `image_index` is the
//       zero-based index of the original request, not the index in the success array."
//   :166 "On partial success, `result.failed_images` contains the failed items' `image_index` and
//       `error`; the field is omitted when all succeed. `completed` does not guarantee every
//       requested image succeeded."
//   :168 Charges follow tokens, "not by multiplying request `n` by a fixed per-image price".
// https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2.6-official/generation.md
//   ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02
//   :95 "Generates 1 to 4 images per request. `n` must be `1` when `output_format` is `svg`."
//       (Siluet offers no SVG.) :57 results are read from `result.data[].url`. :223 token pricing.
//   It states no order, no position, no short delivery and no refund for an undelivered image.
// https://docs.toapis.com/docs/en/api-reference/tasks/image-status.md (re-read 2026-12-11)
//   6dca954ba6183d5f22e30727f51f420ba2dcfe80988aca5ee2e14d9925e81a6f
//   :208–215 a completed task's `expires_at` and `result: {type: "image", data: [{url}]}`;
//   :359–381 expiry and result fields; :518 30-day image retention.
//   :387–403 optional task billing and final amounts independent of task status. Since the
//   2026-12-10 pin (`0b5564d8…`), the only change is `usage.results` for settled per-image
//   charges (:424, 429). It counts billed images. The delivered members come from `result.data`.
// https://docs.toapis.com/docs/en/api-reference/images/kling-image-4.0/generation.md
//   46a2bf71ee5f1bc521ee6400737bd494cefe0b16abab85d49168fa338e59c89c (read again 2026-12-10)
//   :65 `n` "Accepts an integer from `1` to `9` (default `1`)"; :83 "1 to 9 images per request".
//   :98 "final settlement is calculated from the **actual number of images successfully
//       delivered**, and any unused pre-authorized amount is refunded automatically".
//   :132 `result.data[].url` is the "URL of each generated image in a completed task (up to `n`
//       items)". The example result is a PNG (:211). It states no position, no
//       `failed_images` and no order, so its set keeps delivery order like the Official IDs'.
// Unknown and kept unknown: the Official IDs' failure reporting for one image of several, and
// whether either model refunds an image it does not deliver. Neither page orders `result.data[]`
// for the Official IDs, so their set keeps delivery order. Every value below is invented.
export const toapisSetTask = "toapis-image-set-fixture";
export const toapisSetPrompt = "Five lanterns along a canal at dusk, each a different colour.";
export const toapisSetSource = "https://93.184.216.34/toapis-set-source.png";

const route = "POST /v1/images/generations";
type Operation = "text-to-image" | "reference-image-edit";
export type ToapisSetRow = {
	readonly label: string;
	readonly key: QueueKey;
	/** The most images the row offers. */
	readonly max: number;
	/** H3 places each image by `image_index`; the Official IDs keep delivery order. */
	readonly indexed: boolean;
	/** The MIME type its default output format asks for, or its example's without a format. */
	readonly mime: "image/jpeg" | "image/png";
	/** The types its Save contract accepts, where more than `mime`: Kling names no format. */
	readonly mimes?: readonly string[];
	/** Whether its page documents a refund for each image it does not deliver. */
	readonly refunded?: true;
	/** The exact submit body for `n` images from the composer's starting options. */
	readonly body: (n: number) => unknown;
};

const h3 = (operation: Operation): ToapisSetRow => ({
	label: operation === "text-to-image" ? "minimax-h3-image" : "minimax-h3-image edit",
	key: { provider: "toapis", model: "minimax-h3-image", route, operation } as QueueKey,
	max: 10,
	indexed: true,
	mime: "image/jpeg",
	body: (n) => ({
		model: "minimax-h3-image",
		prompt: toapisSetPrompt,
		aspect_ratio: "auto",
		resolution: "4K",
		output_format: "jpeg",
		disable_prompt_enhanced: false,
		aigc_watermark: false,
		n,
		disable_nsfw: false,
		...(operation === "reference-image-edit" && { image_urls: [toapisSetSource] }),
	}),
});

const official = (model: string, operation: Operation): ToapisSetRow => ({
	label: operation === "text-to-image" ? model : `${model} edit`,
	key: { provider: "toapis", model, route, operation } as QueueKey,
	max: 4,
	indexed: false,
	mime: "image/png",
	body: (n) => ({
		model,
		prompt: toapisSetPrompt,
		size: "auto",
		resolution: "4k",
		quality: "medium",
		output_format: "png",
		moderation: "low",
		complexity: "high",
		n,
		disable_nsfw: false,
		...(operation === "reference-image-edit" && { image_urls: [toapisSetSource] }),
	}),
});

const kling = (operation: Operation): ToapisSetRow => ({
	label: operation === "text-to-image" ? "kling-image-4.0" : "kling-image-4.0 edit",
	key: { provider: "toapis", model: "kling-image-4.0", route, operation } as QueueKey,
	max: 9,
	indexed: false,
	mime: "image/png",
	mimes: ["image/png", "image/jpeg", "image/webp"],
	refunded: true,
	body: (n) => ({
		model: "kling-image-4.0",
		prompt: toapisSetPrompt,
		resolution: "4K",
		aspect_ratio: "auto",
		n,
		disable_nsfw: false,
		...(operation === "reference-image-edit" && { image_urls: [toapisSetSource] }),
	}),
});

/** T2's six rows and Kling Image 4.0's two, each with the exact body its composer sends. */
export const toapisSetRows: readonly ToapisSetRow[] = [
	h3("text-to-image"),
	h3("reference-image-edit"),
	official("gpt-image-2.6-flare-official", "text-to-image"),
	official("gpt-image-2.6-flare-official", "reference-image-edit"),
	official("gpt-image-2.6-sunburst-official", "text-to-image"),
	official("gpt-image-2.6-sunburst-official", "reference-image-edit"),
	kling("text-to-image"),
	kling("reference-image-edit"),
];

// Deliberately reverse lexical path order: neither the path nor the array orders the set.
export const toapisSetPaths = Array.from(
	{ length: 10 },
	(_, index) => `/result/toapis-set/${String.fromCharCode(106 - index)}.img`,
);
export const toapisSetUrls = toapisSetPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-toapis-set-fixture`,
);
/** One `result.data[]` item for path `index`, at request position `image_index` where given. */
export const toapisSetItem = (index: number, image_index?: number) => ({
	url: toapisSetUrls[index],
	...(image_index !== undefined && { image_index, size: "1024x1024", output_format: "jpeg" }),
});

/** ToAPIs' asynchronous acknowledgement. */
export const toapisSetAck = () =>
	Response.json({ id: toapisSetTask, object: "generation.task", status: "pending" });
export const toapisSetRejected = () =>
	Response.json(
		{ error: { code: "invalid_request", type: "invalid_request_error", message: "private" } },
		{ status: 400 },
	);
export const toapisSetUncertain = () => new Response(null, { status: 502 });
export const toapisSetThrottled = () =>
	Response.json(
		{ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15", "x-ratelimit-category": "async_submit" } },
	);
/** The links' expiry 30 days after `now`, in seconds, as `expires_at` carries it. */
export const toapisSetExpiry = (now: number) => Math.floor(now / 1000) + 30 * 86_400;

/**
 * A completed task with `result` as given. `expires_at` is in seconds: 30 days after the wall
 * clock unless given, so a built-app run on the real clock never sees its links expired. Tests
 * that simulate the clock pass a fixed one.
 */
export const toapisSetStatus = (
	result: unknown,
	{
		status = "completed",
		id = toapisSetTask,
		expires_at = toapisSetExpiry(Date.now()),
	}: { status?: string; id?: string; expires_at?: number } = {},
) =>
	Response.json({
		id,
		object: "generation.task",
		status,
		...(status === "completed" && { result, expires_at }),
		...(status === "failed" && { error: { code: "generation_failed", message: "private" } }),
		billing: { status: "settled", credits: "3.5", cost_usd: "0.0175" },
	});
export const toapisSetUnavailable = () =>
	Response.json({ error: { code: "task_not_found" } }, { status: 404 });

/** Ten small images of the row's type, in path order. */
export async function toapisSetImages(mime: "image/jpeg" | "image/png") {
	const colours = [
		"#1d3557",
		"#e63946",
		"#a8dadc",
		"#f1faee",
		"#457b9d",
		"#2a9d8f",
		"#e9c46a",
		"#f4a261",
		"#264653",
		"#8ab17d",
	];
	return Promise.all(
		colours.map(async (background) => {
			const image = sharp({ create: { width: 96, height: 96, channels: 3, background } });
			return {
				bytes: await (mime === "image/png" ? image.png() : image.jpeg()).toBuffer(),
				mime,
				extension: mime === "image/png" ? "png" : "jpg",
			};
		}),
	);
}

export const toapisSetDelivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
