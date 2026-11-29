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
const projected = [
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"grok-imagine-video-1.5",
	"h3-max-turbo",
	"kling-4.0-flash",
	"omni-flash",
	"veo3.1-fast",
	"veo3.1-lite",
	"veo3.1-quality",
];

test("from T7 the projected video rows sit in the Queue group, each labelled with its MP4 output", () => {
	expect(queueVideoRows.map(({ model }) => model).sort()).toEqual(projected);
	for (const row of queueVideoRows) expect(row.queue).toEqual(["text-to-video"]);
	expect(queueVideoRows.length + reviewOnlyVideoRows.length).toBe(videos.length);
	expect(reviewOnlyVideoRows.some(({ model }) => projected.includes(model))).toBe(false);
	expect(videoRowLabel("h3-max-turbo")).toBe("h3-max-turbo · MP4");
});
