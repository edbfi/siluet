import { expect, test } from "bun:test";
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
	const refusal = frameRefusal(
		400,
		{ error: "frame-shape", tier: "720p", width: 751, height: 300, position: 1 },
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
			firstFrameGuidance: new Map([
				[model, { kling4: true, shapeLimits: new Map([["720p", [5, 2] as const]]) }],
			]),
			referenceHints: { h3CombinedMediaMessage: "" },
		},
	);
	expect(refusal?.message).toContain("Siluet accepts a starting frame between 2:5 and 5:2");
	expect(refusal?.message).toContain("Kling recommends");
	expect(refusal?.message).toContain("751 × 300");
});
