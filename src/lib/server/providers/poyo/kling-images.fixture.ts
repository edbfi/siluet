import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Kling Image 4.0's independent images (multi-output image sets spec, S3). Page read anonymously
// on 2026-12-08, at the original fixture pin shared with `kling-set.fixture.ts`:
// https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md
//   a6728387ab8f2a4f2d4350c2014af0cd7522348d6ff356049c93a71164901b86
//   :26 "Up to 9 independent images per request."
//   :28 "PNG output."
//   :45 "`enable_sequential` (boolean): Default is `false`, which generates `n` independent images.
//        `true` generates a coherent image series of `n` images, returned in order."
//   :46 "`n` (integer): Number of images. When `enable_sequential` is `false`: 1–9, default 1. When
//        `enable_sequential` is `true`: 2–10, default 4."
//   :50–54 each tier's example output: 2K "2048×2048 at `1:1`", 4K "5440×3072 at `16:9`", 8K
//        "8192×8192 at `1:1`", about 100 MB as PNG.
//   :58 "Images are returned in `files` as PNG. An image series is returned in order."
//   :122 "… nine 8K images about 10 minutes …"
// Pinned catalog `ec73207`: "n * resolution_credits[resolution] + reference_credits *
// (len(image_urls) + len(kling_elements))", references charged once per task; its `n` text states
// no refund. The page states no order for independent images and no expiry; the status guide
// (`task-management/status.md`, 26a5e20eb2ab053d…) keeps files for 3 days. Both rows save on the
// 8K profile (G13b).
export const klingImagesTask = "kling-images-fixture";
export const klingImagesPrompt =
	"Three product shots of one copper kettle, each from another side.";
export const klingImagesSource = "https://93.184.216.34/kettle-source.png";

const fullLinks = Array.from({ length: 31 }, (_, i) => `https://93.184.216.34/image-${i + 1}.png`);
const viewLinks = Array.from({ length: 5 }, (_, i) => `https://93.184.216.34/view-${i}.png`);
const route = "POST /api/generate/submit";
type Row = {
	readonly label: string;
	readonly links?: string[];
	readonly elementViews?: number[];
	readonly key: QueueKey;
	/** The exact submit body for `n` images at the composer's preselected 8K 1:1. */
	readonly body: (n: number) => unknown;
	/** Each image's credits at 8K, and each reference's once. */
	readonly each: string;
	readonly references?: { readonly count: number; readonly each: string };
};

const options = { resolution: "8K", size: "1:1", enable_sequential: false } as const;

/** Kling 4.0's two independent-image rows. */
export const klingImagesRows: readonly Row[] = [
	{
		label: "text",
		key: { provider: "poyo", model: "kling-4.0-image", route, operation: "text-to-image" },
		body: (n) => ({
			model: "kling-4.0-image",
			input: { prompt: klingImagesPrompt, ...options, n },
		}),
		each: "32",
	},
	{
		label: "edit",
		key: { provider: "poyo", model: "kling-4.0-image", route, operation: "reference-image-edit" },
		body: (n) => ({
			model: "kling-4.0-image",
			input: { prompt: klingImagesPrompt, ...options, image_urls: [klingImagesSource], n },
		}),
		each: "32",
		references: { count: 1, each: "1" },
	},
	{
		label: "elements",
		key: { provider: "poyo", model: "kling-4.0-image", route, operation: "reference-image-edit" },
		elementViews: [2, 3],
		links: [klingImagesSource, ...viewLinks],
		body: (n) => ({
			model: "kling-4.0-image",
			input: {
				prompt: klingImagesPrompt,
				...options,
				image_urls: [klingImagesSource],
				kling_elements: [
					{ element_input_urls: viewLinks.slice(0, 2) },
					{ element_input_urls: viewLinks.slice(2) },
				],
				n,
			},
		}),
		each: "32",
		references: { count: 3, each: "1" },
	},
	{
		label: "31 positions",
		links: fullLinks,
		key: { provider: "poyo", model: "kling-4.0-image", route, operation: "reference-image-edit" },
		elementViews: [4, 4, 4, 4, 4, 4, 4],
		body: (n) => ({
			model: "kling-4.0-image",
			input: {
				prompt: klingImagesPrompt,
				...options,
				image_urls: fullLinks.slice(0, 3),
				kling_elements: Array.from({ length: 7 }, (_, i) => ({
					element_input_urls: fullLinks.slice(3 + 4 * i, 7 + 4 * i),
				})),
				n,
			},
		}),
		each: "32",
		references: { count: 10, each: "1" },
	},
];

// Deliberately reverse lexical path order and no extension: delivery order is the array order.
export const klingImagesPaths = [
	"/result/kling-images/d",
	"/result/kling-images/c",
	"/result/kling-images/b",
	"/result/kling-images/a",
] as const;
export const klingImagesFiles = klingImagesPaths.map((path) => ({
	file_type: "image",
	file_url: `https://93.184.216.34${path}?sig=private-kling-images-fixture`,
}));
export const klingImagesAck = () =>
	Response.json({ code: 200, data: { task_id: klingImagesTask } });
export const klingImagesRejected = () =>
	Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
export const klingImagesUncertain = () => new Response(null, { status: 502 });
export const klingImagesThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const klingImagesStatus = (
	status = "finished",
	files: unknown = klingImagesFiles.slice(0, 3),
	task_id = klingImagesTask,
	credits_amount = 96,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const klingImagesUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** Four small PNGs in delivery order, as the page documents. */
export async function klingImagesPngs() {
	const colors = ["#b87333", "#5d8aa8", "#3b3355", "#8fae6b"];
	return Promise.all(
		colors.map((background) =>
			sharp({ create: { width: 80, height: 64, channels: 3, background } })
				.png()
				.toBuffer(),
		),
	);
}
