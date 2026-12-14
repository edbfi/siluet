import { expect, test } from "bun:test";
import { videoPrefill } from "#lib/server/services/prompts/video-prefill.ts";
import { queuedVideoChoices, reviewOnlyVideoRows } from "#lib/shared/media-catalog/picker.ts";
import { releasedVideoOperations } from "#lib/shared/media-catalog/registry.ts";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
	type TabulatedVideoComposer,
} from "#lib/shared/media-catalog/video-cells-projection.ts";
import { videoComposerRows } from "#lib/shared/media-catalog/video-queue.ts";
import {
	editAcceptance,
	flashSourceHint,
	sourceClipHint,
} from "#lib/shared/video-studio/source-edit.ts";
import sources from "../../../scripts/media-catalog/sources/toapis-pages.json";
import { load } from "./+page.server";

test("Video Studio sends the picker in catalog order and both compact composers in catalog order", async () => {
	const locals = { studio: { cleaning: { read: async () => ({ enabled: true, revision: 0 }) } } };
	const url = new URL("http://localhost/video");
	const data = (await load({ locals, url } as never)) as Record<string, unknown>;
	const shippedPoyo: readonly string[] = releasedVideoOperations
		.filter(({ key }) => key.provider === "poyo")
		.map(({ key }) => key.model);
	const models = queuedVideoChoices
		.filter(({ provider, model }) => provider !== "poyo" || !shippedPoyo.includes(model))
		.map(({ provider, model }) => ({ provider, model }));

	expect(data.localMp4Qualified).toBe(true);
	expect(data.localMp4AudioQualified).toBe(true);
	expect(data.localMiniMp4Qualified).toBe(true);
	expect(data.localFlashMp4Qualified).toBe(true);
	expect(data.flashEditAvailable).toBe(false);
	expect(data.mp4Hints).toEqual({
		source: expect.stringContaining("H.264 video with optional AAC-LC audio, 4–15 seconds"),
		mini: expect.stringContaining(
			"1 to 3 H.264 MP4 files with optional AAC-LC audio, 2–15 seconds",
		),
		flash: expect.stringContaining("H.264 MP4 without audio, 4–15 seconds"),
	});
	expect(data.queueVideoModels).toStrictEqual(models);
	expect(data.referenceHints).toMatchObject({
		pair: [expect.stringContaining("JPEG"), expect.stringContaining("WAV")],
	});
	expect(data).not.toHaveProperty("queuedVideoChoices");
	expect(data.poyoSeedance).toEqual(
		[...queuedVideoChoices, ...reviewOnlyVideoRows].find(
			({ provider, model }) => provider === "poyo" && model === "seedance-2.5",
		),
	);
	const rows = [
		...expandVideoComposerRows(data.poyoVideoComposer as TabulatedVideoComposer),
		...expandToapisVideoComposerRows(data.toapisVideoComposer as TabulatedVideoComposer),
	];
	expect(rows).toHaveLength(139);
	expect(
		rows.filter(({ key }) => key.model === "muse-video").map(({ key }) => key.operation),
	).toEqual(["text-to-video", "image-reference-to-video"]);
	expect(JSON.stringify(rows)).toBe(JSON.stringify(videoComposerRows));
	expect(data.sourceEditCopy).toEqual({
		regularHint: sourceClipHint,
		flashHint: flashSourceHint,
		regularAcceptance: editAcceptance,
	});
	const reviewRows = data.reviewOnlyVideoRows;
	if (!Array.isArray(reviewRows)) throw new Error("Missing Video Studio review-only rows.");
	expect(reviewRows.slice(0, reviewOnlyVideoRows.length)).toEqual([...reviewOnlyVideoRows]);
	const extensionRows = reviewRows.slice(reviewOnlyVideoRows.length);
	for (const row of extensionRows) expect(row).toMatchObject({ operations: ["video-extension"] });
	// HappyWan now offers Extend video beside its live modes. Never duplicate the picker entry.
	for (const model of ["happywan", "happywan-prime"]) {
		expect(models.filter((row) => row.model === model && row.provider === "toapis")).toHaveLength(
			1,
		);
		expect(extensionRows).not.toContainEqual(
			expect.objectContaining({ provider: "toapis", model }),
		);
	}
	expect(data.extensionHolds).toEqual(
		expect.arrayContaining(
			["happywan", "happywan-prime"].map((model) =>
				expect.objectContaining({ provider: "toapis", model, operations: ["video-extension"] }),
			),
		),
	);
});

test("a stale catalog moves both Muse modes to Review only, including a direct selection", async () => {
	const pin = sources.pages.catalog;
	const original = pin.sha256;
	const model = { provider: "toapis", model: "muse-video" };
	const operations = ["text-to-video", "image-reference-to-video"];
	const locals = { studio: { cleaning: { read: async () => null } } };
	const url = new URL("http://localhost/video?model=toapis:muse-video");
	try {
		pin.sha256 = "0".repeat(64);
		const data = (await load({ locals, url } as never)) as Record<string, unknown>;
		expect(data.queueVideoModels).not.toContainEqual(model);
		expect(data.initialDerived).toBeUndefined();
		expect(data.initialReviewOnly).toMatchObject({
			...model,
			operations,
			reason: expect.stringMatching(/model catalog$/),
		});
		expect(data.reviewOnlyVideoRows).toContainEqual(data.initialReviewOnly);
		const saved = { v: 1, ...model, operation: operations[0], options: {}, text: {} } as const;
		expect(videoPrefill(saved, "Pier")).not.toHaveProperty("derived");
	} finally {
		pin.sha256 = original;
	}
});
