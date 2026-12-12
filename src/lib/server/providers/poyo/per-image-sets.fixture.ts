import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// Images on S2's per-image rows (multi-output image sets spec, S2). Pages read anonymously on
// 2026-12-08, at the original fixture pins:
// https://docs.poyo.ai/api-manual/image-series/flux-3-klein.md
//   5bfab0667f87fdf5571ac7b17c4ac70174ea4a333146d32af9234cb8379a0b4a
//   :23 "Generate 1–4 images per request in PNG, JPEG, or WebP."
//   :45 "`n` (integer): Number of output images, from 1 through 4. Defaults to 1."
//   :51 "For an aspect ratio, `resolution` sets the long edge to 1024, 2048, or 4096 pixels. The
//        short edge follows the requested ratio and is rounded to the nearest multiple of 16."
//   Both `flux-3-klein` and `flux-3-klein-edit`. Pinned catalog `ec73207`, both rows: billing
//   `tiered` per `image`, "n * resolution_credits[resolution]"; `n`: "Requested image count, 1-4;
//   defaults to 1." No refund is stated.
// https://docs.poyo.ai/api-manual/image-series/grok-imagine-image-2-0.md
//   edf706d7bc0b2d969e85632bc04a06d70b51916ddfdb8707dc832f5e405ed458
//   :16 "When `input.image_urls` is empty or omitted, the model creates images from the prompt.
//        When `input.image_urls` contains one to three images, the model edits those images."
//   :18 "… and `input.n` to request up to four output images. Usage depends on the selected
//        output count, quality, resolution, and number of input images."
//   :148–153 `n`: integer, minimum 1, maximum 4, default 1. `aspect_ratio` and `resolution`
//        (:155–172) name a ratio and a tier, never pixels.
//   Pinned catalog: "number_of_images * price_table[resolution][quality] + reference_image_count
//   * input_image_credits", references charged once. No refund is stated.
// https://docs.poyo.ai/api-manual/image-series/ideogram-v4-5.md
//   c803eb83ee8a713cc858f2c7d55cdf41039c2e3942e1afaa4016d83a3b027b04
//   :29 "**n**: Number of output images. Integer from `1` to `8`. Default is `1`" (both models)
//   :41 lists the text presets and exact sizes without the presets' pixels; :45 "`ideogram-v4.5-edit`
//        defaults to `auto`, which preserves the source size."
//   :104 "Successful responses return `files`, where generated images use `file_type: image`."
//   Pinned catalog, both rows: "n * quality_credits[quality]". No refund is stated.
// No page states an order or an expiry; the status guide (`task-management/status.md`,
// 26a5e20eb2ab053d…) keeps files for 3 days. The model pages (`poyo.ai/models/<slug>/llms.txt`) say
// "Failed tasks are not charged".
export const perImageTask = "per-image-set-fixture";
export const perImagePrompt = "Four studio shots of one teapot, each from another side.";
export const perImageSource = "https://93.184.216.34/teapot-source.png";

const route = "POST /api/generate/submit";
type Row = {
	readonly label: string;
	readonly key: QueueKey;
	/** The composer's preselected options, without `n`. */
	readonly options: Readonly<Record<string, unknown>>;
	/** The documented maximum of `n`. */
	readonly max: number;
	/** The exact submit body for `n` images. */
	readonly body: (n: number) => unknown;
	/** Each image's credits at the preselected options, and each reference's once. */
	readonly each: string;
	readonly references?: { readonly count: number; readonly each: string };
	/** The member types the request asks for: PNG where it sends `output_format: png`. */
	readonly mimes: readonly string[];
};

const allTypes = ["image/png", "image/jpeg", "image/webp"] as const;
const edit = (model: string): QueueKey => ({
	provider: "poyo",
	model,
	route,
	operation: "reference-image-edit",
});
const text = (model: string): QueueKey => ({
	provider: "poyo",
	model,
	route,
	operation: "text-to-image",
});
const flux = { output_format: "png", resolution: "4K", size: "1:1" } as const;
const grok = { aspect_ratio: "1:1", quality: "medium", resolution: "2K" } as const;

/** S2's six rows, each with the exact body its composer sends at its preselected options. */
export const perImageRows: readonly Row[] = [
	{
		label: "flux-3-klein",
		key: text("flux-3-klein"),
		options: flux,
		max: 4,
		body: (n) => ({
			model: "flux-3-klein",
			input: { prompt: perImagePrompt, ...flux, n, enable_safety_checker: false },
		}),
		each: "7.2",
		mimes: ["image/png"],
	},
	{
		label: "flux-3-klein-edit",
		key: edit("flux-3-klein-edit"),
		options: flux,
		max: 4,
		body: (n) => ({
			model: "flux-3-klein-edit",
			input: {
				prompt: perImagePrompt,
				...flux,
				image_urls: [perImageSource],
				n,
				enable_safety_checker: false,
			},
		}),
		each: "7.2",
		mimes: ["image/png"],
	},
	{
		label: "grok-imagine-image-2.0",
		key: text("grok-imagine-image-2.0"),
		options: grok,
		max: 4,
		body: (n) => ({
			model: "grok-imagine-image-2.0",
			input: { prompt: perImagePrompt, ...grok, n, enable_safety_checker: false },
		}),
		each: "16",
		mimes: allTypes,
	},
	{
		label: "grok-imagine-image-2.0 edit",
		key: edit("grok-imagine-image-2.0"),
		options: grok,
		max: 4,
		body: (n) => ({
			model: "grok-imagine-image-2.0",
			input: {
				prompt: perImagePrompt,
				...grok,
				image_urls: [perImageSource],
				n,
				enable_safety_checker: false,
			},
		}),
		each: "16",
		references: { count: 1, each: "2" },
		mimes: allTypes,
	},
	{
		label: "ideogram-v4.5",
		key: text("ideogram-v4.5"),
		options: { quality: "medium", size: "2048x2048" },
		max: 8,
		body: (n) => ({
			model: "ideogram-v4.5",
			input: { prompt: perImagePrompt, quality: "medium", size: "2048x2048", n },
		}),
		each: "12",
		mimes: allTypes,
	},
	{
		label: "ideogram-v4.5-edit",
		key: edit("ideogram-v4.5-edit"),
		options: { edit_precision: "regular", quality: "medium", size: "auto" },
		max: 8,
		body: (n) => ({
			model: "ideogram-v4.5-edit",
			input: {
				prompt: perImagePrompt,
				edit_precision: "regular",
				quality: "medium",
				size: "auto",
				image_urls: [perImageSource],
				n,
			},
		}),
		each: "12",
		mimes: allTypes,
	},
];

// Deliberately reverse lexical path order and no extension: delivery order is the array order,
// and each member's type is its bytes'.
export const perImagePaths = [
	"/result/per-image-set/d",
	"/result/per-image-set/c",
	"/result/per-image-set/b",
	"/result/per-image-set/a",
] as const;
export const perImageFiles = perImagePaths.map((path) => ({
	file_type: "image",
	file_url: `https://93.184.216.34${path}?sig=private-per-image-fixture`,
}));
export const perImageAck = () => Response.json({ code: 200, data: { task_id: perImageTask } });
export const perImageRejected = () =>
	Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
export const perImageUncertain = () => new Response(null, { status: 502 });
export const perImageThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const perImageStatus = (
	status = "finished",
	files: unknown = perImageFiles.slice(0, 3),
	task_id = perImageTask,
	credits_amount = 48,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const perImageUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/**
 * Four members in delivery order, cycling through the types a row's set accepts: PNG only where
 * the request sends `output_format: png`, otherwise PNG, JPEG and still WebP.
 */
export async function perImageImages(mimes: readonly string[]) {
	const colors = ["#c7a37b", "#5d8aa8", "#3b3355", "#8fae6b"];
	return Promise.all(
		colors.map(async (background, index) => {
			const mime = mimes[index % mimes.length];
			const image = sharp({ create: { width: 80, height: 64, channels: 3, background } });
			const bytes =
				mime === "image/jpeg"
					? await image.jpeg().toBuffer()
					: mime === "image/webp"
						? await image.webp().toBuffer()
						: await image.png().toBuffer();
			return { bytes, mime };
		}),
	);
}
