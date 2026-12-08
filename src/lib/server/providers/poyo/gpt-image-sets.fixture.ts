import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on GPT-4o Image and GPT Image 1.5 (multi-output image sets spec, S4). Pages read
// anonymously on 2026-12-08, the digests the spec pins:
// https://docs.poyo.ai/api-manual/image-series/gpt-4o-image.md
//   f41d964d20faf8aac54b720c8360bef467b39173bda53364064da507db2dc1c3
//   :18–19 `gpt-4o-image` is text-to-image and image-to-image; `gpt-4o-image-edit` edits.
//   :135–142 `size`: "Image size ratio", enum `1:1`, `2:3`, `3:2`; no pixels are stated.
//   :143–151 `n`: integer, "Number of images to generate", enum 1, 2, 3, 4.
// https://docs.poyo.ai/api-manual/image-series/gpt-image-1.5.md
//   b396f8d1194fe514f516589d2d29b97f14b8bef53756afaa2b0a2abdc600f7f2
//   :7 "Output size is 1024x1024, 1024x1536, or 1536x1024"; :23 the same, default 1024x1024.
//   :148–156 `n`: integer, "Number of images to generate", enum 1, 2, 3, 4.
// Pinned catalog `ec73207`, both rows of each page: billing `fixed` per `request`, 4 credits for
// GPT-4o Image and 2 for GPT Image 1.5, and no `n` text. The model pages
// (https://poyo.ai/models/gpt-4o-image-api/llms.txt, a70ad2bcdeeae906…, and
// https://poyo.ai/models/gpt-image-1-5-api/llms.txt, 9ee423097f751ff1…, :20) charge "per
// generation" and say "Failed tasks are not charged" (:16). The unit for N is undocumented, so
// more than one image has no known price and needs unknown-price consent. Neither page states
// the output type, an order, a refund or an expiry; the status guide (`task-management/status.md`,
// 26a5e20eb2ab053d…) keeps files for 3 days.
export const gptTask = "gpt-image-set-fixture";
export const gptPrompt = "Four labels for one jar of honey, each in another typeface.";
export const gptSource = "https://93.184.216.34/honey-source.png";

const route = "POST /api/generate/submit";
type Row = {
	readonly label: string;
	readonly key: QueueKey;
	/** The composer's preselected size. */
	readonly size: string;
	/** The exact submit body for `n` images. */
	readonly body: (n: number) => unknown;
	/** The fixed per-request credits that one image quotes. */
	readonly credits: string;
};

const operationKey = (model: string, operation: "text-to-image" | "reference-image-edit") =>
	({ provider: "poyo", model, route, operation }) as QueueKey;
const row = (
	model: string,
	operation: "text-to-image" | "reference-image-edit",
	size: string,
	credits: string,
	label = model,
): Row => ({
	label,
	key: operationKey(model, operation),
	size,
	credits,
	body: (n) => ({
		model,
		input: {
			prompt: gptPrompt,
			size,
			...(operation === "reference-image-edit" && { image_urls: [gptSource] }),
			n,
			enable_safety_checker: false,
		},
	}),
});

/** S4's six rows, each with the exact body its composer sends at its preselected size. */
export const gptRows: readonly Row[] = [
	row("gpt-4o-image", "text-to-image", "1:1", "4"),
	row("gpt-4o-image", "reference-image-edit", "1:1", "4", "gpt-4o-image edit"),
	row("gpt-4o-image-edit", "reference-image-edit", "1:1", "4"),
	row("gpt-image-1.5", "text-to-image", "1024x1536", "2"),
	row("gpt-image-1.5", "reference-image-edit", "1024x1536", "2", "gpt-image-1.5 edit"),
	row("gpt-image-1.5-edit", "reference-image-edit", "1024x1536", "2"),
];

// Deliberately reverse lexical path order: delivery order is the array order.
export const gptPaths = [
	"/result/gpt-set/d.png",
	"/result/gpt-set/c.jpg",
	"/result/gpt-set/b.webp",
	"/result/gpt-set/a.png",
] as const;
export const gptUrls = gptPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-gpt-fixture`,
);
export const gptFiles = gptUrls.map((file_url) => ({ file_type: "image", file_url }));
export const gptAck = () => Response.json({ code: 200, data: { task_id: gptTask } });
export const gptRejected = () =>
	Response.json({ code: 400, error: { type: "invalid_request_error" } }, { status: 400 });
export const gptUncertain = () => new Response(null, { status: 502 });
export const gptThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const gptStatus = (
	status = "finished",
	files: unknown = gptFiles.slice(0, 3),
	task_id = gptTask,
	credits_amount = 4,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const gptUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** A PNG, a JPEG, a still WebP and a PNG, in delivery order: the types Gallery verifies. */
export const gptImages = async () => {
	const image = (background: string) =>
		sharp({ create: { width: 80, height: 120, channels: 3, background } });
	return [
		{ bytes: await image("#e3b448").png().toBuffer(), mime: "image/png", extension: "png" },
		{ bytes: await image("#7a4419").jpeg().toBuffer(), mime: "image/jpeg", extension: "jpg" },
		{ bytes: await image("#2f3e46").webp().toBuffer(), mime: "image/webp", extension: "webp" },
		{ bytes: await image("#cad2c5").png().toBuffer(), mime: "image/png", extension: "png" },
	] as const;
};

export const gptDelivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
