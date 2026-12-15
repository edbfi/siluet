import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on Wan 2.7 Image and Wan 2.7 Image Pro (multi-output image sets spec, S7). Pages read
// anonymously on 2026-12-08, the digests the spec pins:
// https://docs.poyo.ai/api-manual/image-series/wan-2-7-image.md
//   a6af3a403fd6186b72ac00ac37242fa25c8951265f48e16abe5f5ab423d601b6
//   :18–19 one model ID for both: without `image_urls` it is text-to-image, with them an edit.
//   :32 "`n` - Number of images, `1-4`"; :290–298 integer, minimum 1, maximum 4, default 1,
//       "Credits are charged by image count." (:293–294).
//   :38–47 `size` presets, "Default value: `1024x1024`", or a custom `{ width, height }` object.
// https://docs.poyo.ai/api-manual/image-series/wan-2-7-image-pro.md
//   5b0b6af0da8c7af9ed8c248fe214b1242da83cff858f42f51de881e51b3baa85
//   The same shape for `wan-2.7-image-pro`: :32 `n` 1–4; :294–295 "charged by image count".
// Pinned catalog `ec73207`: billing `fixed` per `request`, 4.2 credits for Wan 2.7 Image and 10.5
// for Pro. The model page, read anonymously on 2026-12-08, prices both "per generation" (:20–21)
// and says "Failed tasks are not charged" (:16):
// https://poyo.ai/models/wan-2-7-image/llms.txt
//   f1365e1e7cc10bc10cc07c135e5b186eecc55d5a3aa6b7c0c04d6bacf079858f
// So the unit for N is disputed and more than one image has no known price: unknown-price
// consent, never an invented total. Neither page states the output type, an order, a refund or an
// expiry; the status guide (`task-management/status.md`, 26a5e20eb2ab053d…) keeps files for 3
// days. New requests send the selected preset explicitly (catalog/image/wan.ts).
export const wanSizes = ["512x512", "1024x1024", "768x1024", "1024x768", "576x1024", "1024x576"];
export const wanTask = "wan-image-set-fixture";
export const wanPrompt = "Three postcards of one harbour town, each in another season.";
export const wanSource = "https://93.184.216.34/harbour-source.png";

const route = "POST /api/generate/submit";
type Operation = "text-to-image" | "reference-image-edit";
type Row = {
	readonly label: string;
	readonly key: QueueKey;
	/** The exact submit body for `n` images. */
	readonly body: (n: number, size?: string) => unknown;
	/** The fixed per-request credits that one image quotes. */
	readonly credits: string;
};

const row = (model: string, operation: Operation, credits: string): Row => ({
	label: operation === "text-to-image" ? model : `${model} edit`,
	key: { provider: "poyo", model, route, operation } as QueueKey,
	credits,
	body: (n, size = "1024x1024") => ({
		model,
		input: {
			prompt: wanPrompt,
			size,
			...(operation === "reference-image-edit" && { image_urls: [wanSource] }),
			n,
			enable_safety_checker: false,
		},
	}),
});

/** S7's four rows, each with the exact body its composer sends. */
export const wanRows: readonly Row[] = [
	row("wan-2.7-image", "text-to-image", "4.2"),
	row("wan-2.7-image", "reference-image-edit", "4.2"),
	row("wan-2.7-image-pro", "text-to-image", "10.5"),
	row("wan-2.7-image-pro", "reference-image-edit", "10.5"),
];

// Deliberately reverse lexical path order: delivery order is the array order.
export const wanPaths = [
	"/result/wan-set/d.png",
	"/result/wan-set/c.jpg",
	"/result/wan-set/b.webp",
	"/result/wan-set/a.png",
] as const;
export const wanUrls = wanPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-wan-fixture`,
);
export const wanFiles = wanUrls.map((file_url) => ({ file_type: "image", file_url }));
export const wanAck = () => Response.json({ code: 200, data: { task_id: wanTask } });
export const wanRejected = () =>
	Response.json({ code: 400, error: { type: "invalid_request_error" } }, { status: 400 });
export const wanUncertain = () => new Response(null, { status: 502 });
export const wanThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const wanStatus = (
	status = "finished",
	files: unknown = wanFiles.slice(0, 3),
	task_id = wanTask,
	credits_amount = 4.2,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const wanUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** A PNG, a JPEG, a still WebP and a PNG, in delivery order: the types Gallery verifies. */
export const wanImages = async () => {
	const image = (background: string) =>
		sharp({ create: { width: 96, height: 96, channels: 3, background } });
	return [
		{ bytes: await image("#1d3557").png().toBuffer(), mime: "image/png", extension: "png" },
		{ bytes: await image("#e63946").jpeg().toBuffer(), mime: "image/jpeg", extension: "jpg" },
		{ bytes: await image("#a8dadc").webp().toBuffer(), mime: "image/webp", extension: "webp" },
		{ bytes: await image("#f1faee").png().toBuffer(), mime: "image/png", extension: "png" },
	] as const;
};

export const wanDelivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
