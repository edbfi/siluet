import sharp from "sharp";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";

// ToAPIs Seedream 5.0 sequential sets (multi-output image sets spec, T3), read 2026-12-19.
// https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0/generation.md
// b723fa0966ed71bb14cab5be0646083c3892bd40a6a80ff18f15d07d9cbf60e5
// Lines 42, 80, 140–153 identify the model, sizes and PNG default. 3K at 1:1 is 3072 × 3072.
// Lines 88–97, 109, 183–201 and 337–354 require auto and max_images for sets. Match n to
// max_images. References plus outputs cannot exceed 15. The maximum permits short delivery.
// Lines 263–279 give result.data[].url and 30-day expiry. The page specifies no order beyond
// delivery, partial failure format, set rate or refund for missing members. Task fixtures and
// the status guide are shared with T2 in image-sets.fixture.ts.
// For historical count rules, see the sequential quotes on the December 9 descriptors
// seedream40Page, seedream45Page and the prior 5.0 guide (d18e46b) covering Lite.
export const sequentialPrompt = "Four seasons of one orchard, one image for each season.";
export const sequentialSource = "https://93.184.216.34/sequential-set-source.png";

const model = "doubao-seedream-5-0";
export const seedreamSet = {
	key: {
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation: "sequential-image-set",
	} as const satisfies QueueKey,
	body: (n: number, references: readonly string[] = []) => ({
		model,
		prompt: sequentialPrompt,
		size: "1:1",
		n,
		disable_nsfw: false,
		...(references.length && { image_urls: [...references] }),
		metadata: {
			resolution: "3K",
			output_format: "png",
			watermark: false,
			sequential_image_generation: "auto",
			sequential_image_generation_options: { max_images: n },
		},
	}),
};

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
