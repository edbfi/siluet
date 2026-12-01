import { expect, test } from "bun:test";
import { videoQueueRows } from "../media-catalog/video-queue";
import { poyoFrameNote } from "./poyo-frames";

const ratio = [{ wire: "aspect_ratio" }];

test("the composer's framing note follows whether the row follows its starting frame", () => {
	expect(poyoFrameNote({ following: true, fields: [] })).toBe(
		"Framing follows the starting frame.",
	);
	expect(poyoFrameNote({ following: true, fields: ratio })).toBe(
		"Review states what sets this clip's framing.",
	);
	// An explicit-ratio row: the chosen ratio sets the shape, as Review states no framing.
	expect(poyoFrameNote({ fields: ratio })).toBe("The chosen ratio sets this clip's shape.");
	const row = (model: string, operation: string) =>
		videoQueueRows.find((entry) => entry.key.model === model && entry.key.operation === operation);
	for (const [model, operation, note] of [
		["seedance-2", "first-and-last-frame-to-video", "The chosen ratio sets this clip's shape."],
		["seedance-2", "first-frame-to-video", "Review states what sets this clip's framing."],
		["gemini-omni-1.1-flash", "first-frame-to-video", "The chosen ratio sets this clip's shape."],
		["h3-max", "first-frame-to-video", "Framing follows the starting frame."],
	] as const)
		expect([model, operation, poyoFrameNote(row(model, operation) ?? { fields: [] })]).toEqual([
			model,
			operation,
			note,
		]);
});
