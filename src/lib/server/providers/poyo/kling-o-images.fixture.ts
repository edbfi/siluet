import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on Kling O1 Image Edit and Kling O3 Image (multi-output image sets spec, S6). Pages read
// anonymously on 2026-12-08, the digests the spec pins:
// https://docs.poyo.ai/api-manual/image-series/kling-o1.md
//   6dee9793a6cc4f798efe3f83dbabd3ddea37778106fffa5d1a4d2fb192d93eb4
//   :16 `kling-o1-image-edit` is the page's one model; :21 `image_urls` 1–10, required.
//   :26–28 `resolution` `1K` or `2K`; `size` `auto` and eight ratios; `output_format` `jpeg`,
//        `png` or `webp`. No preset's pixels are stated.
//   :29 "`n` - Number of output images, `1-9`"; :244–249 integer, minimum 1, maximum 9, default 1.
// https://docs.poyo.ai/api-manual/image-series/kling-o3.md
//   9fed0be8093b0e579995839340ee6d067f54504bc79024cda3eb4c4a17f6de90
//   :16–17 `kling-o3-image` generates from a prompt; `kling-o3-image-edit` edits references.
//   :27–28 `resolution` `1K`, `2K` or `4K`, and `size` eight ratios, plus `auto` on the edit.
//   :29 `output_format` as on O1. No preset's pixels are stated.
//   :30 "`n` - Number of output images, `1-9`"; :284–289 integer, minimum 1, maximum 9, default 1.
// Pinned catalog `ec73207`, all three rows: billing `tiered` per `request`, formula
// `resolution_credits[resolution]` (3.5 at 1K and 2K, 7 at 4K), while each row's `n` text says
// "Billing is based on the selected resolution and `n`". The model pages, read anonymously on
// 2026-12-08, price "per image" and say "Failed tasks are not charged" (:16):
// https://poyo.ai/models/kling-o1-image/llms.txt
//   515b4ff09cb6ff0a0e02a4ed2232789cdbd75f93b1208099600e99c134eef27d
//   :20 "1K - 2K Edit: 3.5 credits ($0.018) per image".
// https://poyo.ai/models/kling-o3-image/llms.txt
//   73eda60b86bc92c6904100f56151bd1d47790b5e8817f6a5a7f873afcab10bb5
//   :20–23 "1K - 2K: 3.5 credits ($0.018) per image", "4K: 7 credits ($0.035) per image", and
//        the same for the edit. Its summary (:3) names "connected series generation", which no
//        parameter on either page exposes.
// So the unit for N is disputed and more than one image has no known price: unknown-price
// consent, never an invented total. Neither page states an order or a refund for independent
// images, or an expiry; the status guide (`task-management/status.md`, 26a5e20eb2ab053d…) keeps
// files for 3 days. Each member is the type `output_format` asks for.
export const klingOTask = "kling-o-images-fixture";
export const klingOPrompt = "A paper crane on a windowsill, each image at another hour of the day.";
export const klingOSource = "https://93.184.216.34/crane-source.png";

const route = "POST /api/generate/submit";
type Operation = "text-to-image" | "reference-image-edit";
type Row = {
	readonly label: string;
	readonly key: QueueKey;
	/** The composer's preselected options, without `n`. */
	readonly options: Readonly<Record<string, string>>;
	/** The exact submit body for `n` images at the preselected options. */
	readonly body: (n: number) => unknown;
	/** The tier's per-request credits that one image quotes. */
	readonly credits: string;
};

const row = (
	model: string,
	operation: Operation,
	options: Readonly<Record<string, string>>,
	credits: string,
): Row => ({
	label: model,
	key: { provider: "poyo", model, route, operation } as QueueKey,
	options,
	credits,
	body: (n) => ({
		model,
		input: {
			prompt: klingOPrompt,
			...options,
			...(operation === "reference-image-edit" && { image_urls: [klingOSource] }),
			n,
			enable_safety_checker: false,
		},
	}),
});

/** S6's three rows at their preselected format, largest tier and ratio. */
export const klingORows: readonly Row[] = [
	row(
		"kling-o1-image-edit",
		"reference-image-edit",
		{ output_format: "png", resolution: "2K", size: "auto" },
		"3.5",
	),
	row(
		"kling-o3-image",
		"text-to-image",
		{ output_format: "png", resolution: "4K", size: "16:9" },
		"7",
	),
	row(
		"kling-o3-image-edit",
		"reference-image-edit",
		{ output_format: "png", resolution: "4K", size: "16:9" },
		"7",
	),
];

// Deliberately reverse lexical path order: delivery order is the array order.
export const klingOPaths = Array.from(
	{ length: 9 },
	(_, index) => `/result/kling-o-set/${String.fromCharCode(105 - index)}.png`,
);
export const klingOUrls = klingOPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-kling-o-fixture`,
);
export const klingOFiles = klingOUrls.map((file_url) => ({ file_type: "image", file_url }));
export const klingOAck = () => Response.json({ code: 200, data: { task_id: klingOTask } });
export const klingORejected = () =>
	Response.json({ code: 400, error: { type: "invalid_request_error" } }, { status: 400 });
export const klingOUncertain = () => new Response(null, { status: 502 });
export const klingOThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const klingOStatus = (
	status = "finished",
	files: unknown = klingOFiles.slice(0, 3),
	task_id = klingOTask,
	credits_amount = 7,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const klingOUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** Nine distinct PNGs, the type the preselected `output_format` asks for, in delivery order. */
export const klingOImages = async () =>
	Promise.all(
		Array.from({ length: 9 }, async (_, index) => ({
			bytes: await sharp({
				create: { width: 96, height: 54, channels: 3, background: `#${(index + 1) * 111}` },
			})
				.png()
				.toBuffer(),
			mime: "image/png",
			extension: "png",
		})),
	);

export const klingODelivery = (bytes: Buffer, mime = "image/png") =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
