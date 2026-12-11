import { expect, test } from "bun:test";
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

	expect(data.queueVideoModels).toStrictEqual(models);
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
	expect(rows).toHaveLength(117);
	expect(JSON.stringify(rows)).toBe(JSON.stringify(videoComposerRows));
	expect(data.sourceEditCopy).toEqual({
		regularHint: sourceClipHint,
		flashHint: flashSourceHint,
		regularAcceptance: editAcceptance,
	});
	expect((data.reviewOnlyVideoRows as (typeof reviewOnlyVideoRows)[number][]).slice(0, -2)).toEqual(
		[...reviewOnlyVideoRows],
	);
	expect(data.reviewOnlyVideoRows).toEqual(
		expect.arrayContaining(
			["happywan", "happywan-prime"].map((model) =>
				expect.objectContaining({ provider: "toapis", model, operations: ["video-extension"] }),
			),
		),
	);
});
