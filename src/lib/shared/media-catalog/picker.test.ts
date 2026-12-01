import { expect, test } from "bun:test";
import {
	queueImageRows,
	queueVideoRows,
	reviewOnlyImageRows,
	reviewOnlyVideoRows,
	videoRowLabel,
} from "./picker";
import projection from "./poyo-picker.json";

const images = projection.rows.filter((row) => row.media === "image");

test("every derived image row sits in exactly one picker group: Queue when any operation queues", () => {
	for (const row of images) {
		const groups = [queueImageRows, reviewOnlyImageRows].filter((group) =>
			group.some((listed) => listed.model === row.model),
		);
		expect([row.model, groups.length]).toEqual([row.model, 1]);
	}
	const queued = queueImageRows.map(({ model }) => model);
	// Edit-only models and models with both operations list beside the text-to-image ones.
	for (const model of ["nano-banana-2-edit", "gpt-image-2-edit", "flux-3-klein-edit", "flux-dev"])
		expect(queued).toContain(model);
	// Background removal queues from G6, after the acknowledgement.
	expect(queued).toContain("bria-rmbg-3.0");
	expect(reviewOnlyImageRows).toHaveLength(31);
	expect(queueImageRows.length + reviewOnlyImageRows.length).toBe(images.length);
});

const videos = projection.rows.filter((row) => row.media === "video");
// Every firm text-to-video row whose example output is an MP4 queues: from T8, and wan2.5 from T9.
const projected = [
	"flux-3-max/text-to-video",
	"flux-3/text-to-video",
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"grok-imagine-video-1.5",
	"h3-max-turbo",
	"happy-horse",
	"happy-horse-1.1",
	"kling-4.0-flash",
	"ltx-2.5-fast",
	"ltx-2.5-pro",
	"pixverse-v6-max",
	"seedance-1.5-pro",
	"seedance-2",
	"seedance-2-fast",
	"seedance-2-mini",
	"seedance-2.5",
	"seedance-2.5-flash",
	"veo3.1-fast",
	"veo3.1-lite",
	"veo3.1-quality",
	"wan2.5-text-to-video",
	"wan2.7-text-to-video",
	"wan3.0-prime-text-to-video",
	"wan3.0-text-to-video",
];

test("the projected video rows sit in the Queue group, each labelled with its MP4 output", () => {
	// G8: H3 Max's derived frame operations queue beside its shipped text.
	expect(queueVideoRows.map(({ model }) => model).sort()).toEqual([...projected, "h3-max"].sort());
	for (const row of queueVideoRows)
		expect(row.queue).toEqual(
			{
				"h3-max": ["first-frame-to-video", "first-and-last-frame-to-video"],
				// G8 T5: the input-following rows without a ratio.
				"h3-max-turbo": ["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"],
				"kling-4.0-flash": ["text-to-video", "first-frame-to-video"],
				"pixverse-v6-max": ["text-to-video", "first-frame-to-video"],
				"seedance-2.5-flash": [
					"text-to-video",
					"first-frame-to-video",
					"first-and-last-frame-to-video",
				],
			}[row.model] ?? ["text-to-video"],
		);
	expect(queueVideoRows.length + reviewOnlyVideoRows.length).toBe(videos.length);
	expect(reviewOnlyVideoRows.some(({ model }) => projected.includes(model))).toBe(false);
	expect(videoRowLabel("h3-max-turbo")).toBe("h3-max-turbo · MP4");
});

test("a row whose example output is WebM is Review-only with its plain reason", () => {
	for (const model of [
		"omni-flash",
		"veo3.1-fast-official",
		"veo3.1-lite-official",
		"veo3.1-quality-official",
	])
		expect(reviewOnlyVideoRows.find((row) => row.model === model)?.reason).toBe(
			"Poyo.ai's example output for this model is WebM, which Gallery cannot save yet",
		);
});
