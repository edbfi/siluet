import sharp from "sharp";

// Kling Image 4.0's image series completed (multi-output image sets spec, S9). Page re-read
// anonymously on 2026-12-08, at the original fixture pin shared with
// `kling-set.fixture.ts` and `kling-images.fixture.ts`:
// https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md
//   a6728387ab8f2a4f2d4350c2014af0cd7522348d6ff356049c93a71164901b86
//   :25 "Image series: generate 2 to 10 coherent images with consistent subjects and style in one
//        request, returned in order."
//   :33 "Image-to-image — Pass 1 to 10 URLs in `image_urls`. … `image_urls` and `kling_elements`
//        together hold up to 10 items."
//   :41 "`image_urls` (array of strings): 1 to 10 publicly accessible HTTP(S) reference image URLs.
//        Selects image-to-image mode."
//   :45 "`enable_sequential` (boolean): … `true` generates a coherent image series of `n` images,
//        returned in order."
//   :46 "When `enable_sequential` is `true`: 2–10, default 4."
//   :50–54 the tiers' example outputs: 2K "2048×2048 at `1:1`", 4K "5440×3072 at `16:9`", 8K
//        "8192×8192 at `1:1`", about 100 MB as PNG.
//   :58 "Images are returned in `files` as PNG. An image series is returned in order."
//   :122 "… a 10-image 8K series about 30 minutes."
// Pinned catalog `ec73207`: billing "n * resolution_credits[resolution] + reference_credits *
// (len(image_urls) + len(kling_elements))"; the published feed prices the series at 2K only and
// without references (`pricing/v1/poyo.json`, `kling-4.0-image:sequential-image-set`), so every
// other series quotes unknown. The page states no refund and no expiry; the status guide
// (`task-management/status.md`, 26a5e20eb2ab053d…) keeps files for 3 days. The series saves on
// the 8K profile (G13b, S9).
export const klingSeriesTask = "kling-series-s9-fixture";
export const klingSeriesPrompt =
	"A lighthouse keeper's night in panels: the same lamp, the same coat, the tide rising.";
/** Ten distinct public references, as the page's 1 to 10. */
export const klingSeriesReferences = Array.from(
	{ length: 10 },
	(_, index) => `https://93.184.216.34/keeper-${index + 1}.png`,
);

/** The composer's preselected start: 8K at 1:1 (G16) and two panels. */
export const klingSeriesStart = { resolution: "8K", size: "1:1" } as const;

/** The exact submit body for an `n`-panel series, with any references in slot order. */
export const klingSeriesBody = (
	n: number,
	options: Readonly<Record<string, string>> = klingSeriesStart,
	references?: readonly string[],
) => ({
	model: "kling-4.0-image",
	input: {
		prompt: klingSeriesPrompt,
		...options,
		enable_sequential: true,
		...(references?.length && { image_urls: [...references] }),
		n,
	},
});

// Deliberately reverse lexical path order and no extension: the series order is the array order.
export const klingSeriesPaths = Array.from(
	{ length: 10 },
	(_, index) => `/result/kling-series/${String.fromCharCode(106 - index)}`,
);
export const klingSeriesFiles = klingSeriesPaths.map((path) => ({
	file_type: "image",
	file_url: `https://93.184.216.34${path}?sig=private-kling-series-fixture`,
}));
export const klingSeriesAck = () =>
	Response.json({ code: 200, data: { task_id: klingSeriesTask } });
export const klingSeriesRejected = () =>
	Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
export const klingSeriesUncertain = () => new Response(null, { status: 502 });
export const klingSeriesThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const klingSeriesStatus = (
	files: unknown = klingSeriesFiles.slice(0, 4),
	status = "finished",
	task_id = klingSeriesTask,
	credits_amount = 128,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const klingSeriesUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** Ten small distinct PNGs, panels 1 to 10 in order. */
export async function klingSeriesPngs() {
	return Promise.all(
		Array.from({ length: 10 }, (_, index) =>
			sharp({
				create: {
					width: 96,
					height: 64,
					channels: 3,
					background: { r: 20 * index, g: 120, b: 240 - 20 * index },
				},
			})
				.png()
				.toBuffer(),
		),
	);
}
