import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on Seedream 4, 4.5 and 5.0 Lite (multi-output image sets spec, S5). Pages read
// anonymously on 2026-12-08, the digests the spec pins:
// https://docs.poyo.ai/api-manual/image-series/seedream-4.md
//   3e66311d1477884b018a78f149d55fc596b85bd87f7f0790d1c626a2d01922ac
//   :18–19 `seedream-4` text-to-image; `seedream-4-edit` "`image_urls` is required".
//   :23–24 `size` "maps to aspect ratio"; `resolution` is `1K`, `2K` or `4K`. No pixels are stated.
//   :25–26 "`n` supports `1-15`"; "The total of `image_urls` plus `n` must not exceed `15`".
//   :152–153 `image_urls` 1–10.
//   :189–191 `n`: "Credits are pre-deducted based on this count and partially refunded if the
//        final number of generated images is smaller."
// https://docs.poyo.ai/api-manual/image-series/seedream-4-5.md
//   2d7089c624a17ee244179a528a0b89e82a470660f1d68f0b613f76ae63c1ea16
//   :7 "edits up to 10 reference images"; "## Size": a tier preset, a ratio preset or a custom
//        size (question 11), no preset's pixels.
//   :314–317 `n`: "Number of images to generate (1-6). Credits are pre-deducted based on this
//        count", maximum 6. The pinned catalog says 1–15 (question 8); Siluet offers 1–6.
// https://docs.poyo.ai/api-manual/image-series/seedream-5-0-lite.md
//   0e7e132ef2785b6b4c05fec269462bac31ab151ccf7a93854a7962d3243f5d10
//   :7 "edits up to 10 reference images"; "## Size" as for 4.5, with `2K` and `3K`.
//   :317–320 `n`: "Number of images to generate (1-15). Credits are pre-deducted based on this
//        count", maximum 15. No combined rule with `image_urls` is stated.
// Pinned catalog `ec73207`, all six rows: billing `fixed` per `request`, 5 credits. The model
// pages' `llms.txt`, read anonymously on 2026-12-08, price "5 credits ($0.025) per generation"
// (line 20), while their HTML pages (regenerated on each build, so not pinned) say "per image" in
// prose, and Seedream 4.5's says "$0.05 per image (10 credits)". The price entry, the catalog
// and `llms.txt` agree on 5 credits for one image.
// https://poyo.ai/models/seedream-4/llms.txt
//   0fcfbd154e2de6f6f4b73430bc1eb4f46c046266e6e51e1f76ebaf696e7e271b
// https://poyo.ai/models/seedream-4-5-api/llms.txt
//   61a141b39725a98473c3837827b8054b53fe343190e6277d706dd344ae2547f7
// https://poyo.ai/models/seedream-5-0-lite-api/llms.txt
//   e039aa87fea9b6003c6eea1f9177e5f6f563bee37c9a20656dfb9e0227bfcff7
// So the unit for N is disputed and more than one image has no known price: unknown-price
// consent, never an invented total. No page states the output type, an order or an expiry; the status guide (`task-management/status.md`, 26a5e20eb2ab053d…) keeps files for
// 3 days.
export const seedreamTask = "seedream-set-fixture";
export const seedreamPrompt = "A paper lantern festival on a river, each image from another bank.";
export const seedreamSources = Array.from(
	{ length: 10 },
	(_, index) => `https://93.184.216.34/seedream-source-${index + 1}.png`,
);

const route = "POST /api/generate/submit";
type Operation = "text-to-image" | "reference-image-edit";
type Row = {
	readonly label: string;
	readonly key: QueueKey;
	/** The composer's preselected options, without `n`. */
	readonly options: Readonly<Record<string, string>>;
	/** The documented maximum of `n`. */
	readonly max: number;
	/** The exact submit body for `n` images and the first `references` sources of an edit. */
	readonly body: (n: number, references?: number) => unknown;
};

const row = (
	model: string,
	operation: Operation,
	options: Readonly<Record<string, string>>,
	max: number,
): Row => ({
	label: model,
	key: { provider: "poyo", model, route, operation } as QueueKey,
	options,
	max,
	body: (n, references = 1) => ({
		model,
		input: {
			prompt: seedreamPrompt,
			...options,
			...(operation === "reference-image-edit" && {
				image_urls: seedreamSources.slice(0, references),
			}),
			n,
			enable_safety_checker: false,
		},
	}),
});

const seedream4 = { resolution: "4K", size: "1:1" } as const;

/** S5's six rows, each with the exact body its composer sends at its preselected options. */
export const seedreamRows: readonly Row[] = [
	row("seedream-4", "text-to-image", seedream4, 15),
	row("seedream-4-edit", "reference-image-edit", seedream4, 15),
	row("seedream-4.5", "text-to-image", { size: "4K" }, 6),
	row("seedream-4.5-edit", "reference-image-edit", { size: "4K" }, 6),
	row("seedream-5.0-lite", "text-to-image", { size: "3K" }, 15),
	row("seedream-5.0-lite-edit", "reference-image-edit", { size: "3K" }, 15),
];

const extensions = ["png", "jpg", "webp"] as const;
// Deliberately reverse lexical path order: delivery order is the array order.
export const seedreamPaths = Array.from(
	{ length: 15 },
	(_, index) =>
		`/result/seedream-set/${String(15 - index).padStart(2, "0")}.${extensions[index % 3]}`,
);
export const seedreamFiles = seedreamPaths.map((path) => ({
	file_type: "image",
	file_url: `https://93.184.216.34${path}?sig=private-seedream-fixture`,
}));
export const seedreamAck = () => Response.json({ code: 200, data: { task_id: seedreamTask } });
export const seedreamRejected = () =>
	Response.json({ code: 400, error: { type: "invalid_request_error" } }, { status: 400 });
export const seedreamUncertain = () => new Response(null, { status: 502 });
export const seedreamThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const seedreamStatus = (
	status = "finished",
	files: unknown = seedreamFiles.slice(0, 3),
	task_id = seedreamTask,
	credits_amount = 5,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const seedreamUnavailable = () => Response.json({ code: 404 }, { status: 404 });

const types = [
	{ mime: "image/png", extension: "png" },
	{ mime: "image/jpeg", extension: "jpg" },
	{ mime: "image/webp", extension: "webp" },
] as const;

/** Fifteen images in delivery order, cycling PNG, JPEG and still WebP: the types Gallery verifies. */
export const seedreamImages = async () =>
	Promise.all(
		seedreamPaths.map(async (_, index) => {
			const { mime, extension } = types[index % 3];
			const image = sharp({
				create: {
					width: 96,
					height: 64,
					channels: 3,
					background: { r: index * 16, g: 90, b: 140 },
				},
			});
			const bytes =
				extension === "png"
					? await image.png().toBuffer()
					: extension === "jpg"
						? await image.jpeg().toBuffer()
						: await image.webp().toBuffer();
			return { bytes, mime, extension };
		}),
	);

export const seedreamDelivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
