import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// ToAPIs Seedream 4.0, 4.5, 5.0 and 5.0 Lite sequential sets (multi-output image sets spec, T3). The
// three model pages, read anonymously on 2026-12-10 through `catalog:drift`'s mirror, match the
// digests their descriptors pin (`shared/media-catalog/toapis/seedream-4.0.ts`, `-4.5.ts`,
// `-5.0.ts`, accessed 2026-12-09). Line numbers are 4.0's, then 4.5's and 5.0's where they differ.
// https://docs.toapis.com/docs/en/api-reference/images/seedream-4.0/generation.md
//   e18a8e5845aa591b771cb769be911419fc43961f31f71e7aeca0e31a6f302dbe
// https://docs.toapis.com/docs/en/api-reference/images/seedream-4.5/generation.md
//   4ed5f0ff1f68fa39e0138a390a15475d85e358c3ebfab17893bc17c794c4c671
// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0/generation.md
//   d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07
//   :86 (88) `n` "Range: 1-15 (minimum 1, maximum 15)".
//   :92 (94) "To generate multiple images in one request, you must also set
//       `metadata.sequential_image_generation: "auto"` and
//       `metadata.sequential_image_generation_options: {"max_images": <count>}`. Passing `n > 1`
//       alone does not automatically enable sequential mode".
//   :95 (97) "Charges will be pre-deducted based on the number"; no rate for a set, no refund.
//   :108 (107, 109) "Maximum 14 images (combined reference images + generated images must be ≤ 15)".
//   :166 (163, 183) `disabled` "generates only 1 image" (default); :167 (164, 184) `auto` "can
//       generate multiple images"; :170 (167, 187) "(and match `n` if specified)".
//   :175 (172, 192) "Total reference images + generated images must be ≤ 15".
//   :138–142 (138–141, 140–143) "Resolution reference sizes" at 1:1 and 16:9: 1K 1024x1024 and
//       1280x720, 2K 2048x2048 and 2560x1440, 4K 4096x4096 and 5404x3040 (4.5 lists 2K and 4K);
//       5.0 lists 2K 2048×2048 and 2848×1600, 3K 3072×3072 and 4096×2304. Other ratios: unknown.
//   :184 (181, 201) `max_images` "Specify the maximum number of images to generate, Range: 1-15".
//   :246 (243, 263) `expires_at` "30 days after completion"; :262 (259, 279) `result.data` is a
//       "List of generated image objects, each containing a publicly accessible `url`".
// Unknown and kept unknown: the price of a set; whether undelivered images are refunded; whether
// `result.data[]` follows any order beyond delivery; the type of each image on 4.0 and 4.5, which
// offer no output format; and how a partly failed set reports its failures. `max_images` is a
// maximum, so a set may deliver fewer images than N. Every value below is invented. The status
// envelope and its helpers are T2's (`image-sets.fixture.ts`).
export const sequentialPrompt = "Four seasons of one orchard, one image for each season.";
export const sequentialSource = "https://93.184.216.34/sequential-set-source.png";

const route = "POST /v1/images/generations";

export type SequentialSetRow = {
	readonly label: string;
	readonly key: QueueKey;
	readonly resolution: string;
	readonly format?: "png";
	/** The MIME type the fixture delivers: 5.0's PNG output format, else Seedream's example PNG. */
	readonly mime: "image/png";
	/** The MIME types the set's Save contract accepts: 5.0 asks for PNG, 4.0 and 4.5 for none. */
	readonly mimes: readonly string[];
	/** The exact submit body for N images and these public references, from the composer's start. */
	readonly body: (n: number, references?: readonly string[]) => unknown;
};

const row = (model: string, resolution: string, format?: "png"): SequentialSetRow => ({
	label: model,
	resolution,
	...(format && { format }),
	key: { provider: "toapis", model, route, operation: "sequential-image-set" } as QueueKey,
	mime: "image/png",
	mimes: format ? ["image/png"] : ["image/png", "image/jpeg", "image/webp"],
	body: (n, references = []) => ({
		model,
		prompt: sequentialPrompt,
		size: "1:1",
		n,
		disable_nsfw: false,
		...(references.length && { image_urls: [...references] }),
		metadata: {
			resolution,
			...(format && { output_format: format }),
			watermark: false,
			sequential_image_generation: "auto",
			sequential_image_generation_options: { max_images: n },
		},
	}),
});

export const seedreamLiteSet = row("doubao-seedream-5-0-lite", "3K", "png");

/** T3's rows, each with the exact body its composer sends. */
export const sequentialSetRows: readonly SequentialSetRow[] = [
	row("doubao-seedream-4-0", "4K"),
	row("doubao-seedream-4-5", "4K"),
	row("doubao-seedream-5-0", "3K", "png"),
	seedreamLiteSet,
];

// Fifteen links in reverse lexical order: only the array orders the set (delivery order).
export const sequentialPaths = Array.from(
	{ length: 15 },
	(_, index) => `/result/seedream-set/${String.fromCharCode(111 - index)}.img`,
);
const sequentialUrls = sequentialPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-sequential-fixture`,
);
/** The first `k` images in delivery order, as a completed task's `result`. */
export const sequentialResult = (k: number, first = 0) => ({
	type: "image",
	data: sequentialUrls.slice(first, first + k).map((url) => ({ url })),
});

/** Fifteen small, distinct PNG images, in path order. */
export async function sequentialImages() {
	return Promise.all(
		Array.from({ length: 15 }, async (_, index) => {
			const background = { r: 16 * index, g: 255 - 16 * index, b: (97 * index) % 256 };
			return {
				bytes: await sharp({ create: { width: 64, height: 64, channels: 3, background } })
					.png()
					.toBuffer(),
				mime: "image/png" as const,
				extension: "png",
			};
		}),
	);
}
