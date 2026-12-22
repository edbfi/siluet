import { expect, test } from "bun:test";
import { videoQueueRowFor as serverRow } from "#lib/server/providers/poyo/video-queue.ts";
import { frameShapeAnswer } from "#lib/server/services/file-edit/video-frames.ts";
import { videoQueueRowFor } from "#lib/shared/media-catalog/video-queue.ts";
import { frameRefusal } from "./file-response.ts";

test("Kling 4.0 paired frames distinguish Siluet’s starting-frame limit from maker guidance", () => {
	const model = "kling-4.0";
	const derivedRow = videoQueueRowFor({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "first-and-last-frame-to-video",
	});
	if (!derivedRow) throw new Error("Missing Kling 4.0 composer");
	const row = serverRow(derivedRow.key);
	if (!row) throw new Error("Missing Kling 4.0 contract");
	const refusal = frameRefusal(
		400,
		frameShapeAnswer(row, "720p", { width: 751, height: 300 }),
		{
			derivedRow,
			referenceCount: 0,
			usesMp4: false,
			localVideo: false,
			localReferences: false,
			localWav: false,
		},
		{
			frameHints: { poyoUploads: {} },
			referenceHints: { h3CombinedMediaMessage: "" },
			queueNotes: { files: { mp4: "", wav: "", image: "", frame: "", shape: "", links: "" } },
		},
	);
	expect(refusal?.message).toContain("Siluet accepts a starting frame between 2:5 and 5:2");
	expect(refusal?.message).toContain("Kling recommends");
	expect(refusal?.message).toContain("751 × 300");
});
