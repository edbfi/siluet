import { expect, test } from "bun:test";
import { queueImageRows, reviewOnlyImageRows } from "./picker";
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
