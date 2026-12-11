import { expect, test } from "bun:test";
import { queuedVideoChoices, reviewOnlyVideoRows } from "#lib/shared/media-catalog/picker.ts";
import { releasedVideoOperations } from "#lib/shared/media-catalog/registry.ts";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
	type TabulatedVideoComposer,
} from "#lib/shared/media-catalog/video-cells-projection.ts";
import { videoComposerRows } from "#lib/shared/media-catalog/video-queue.ts";
import { load } from "./+page.server";

test("Video Studio sends the picker in catalog order and compact composers with historic key order", async () => {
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
	expect(
		JSON.stringify(expandToapisVideoComposerRows(data.toapisComposer as TabulatedVideoComposer)),
	).toBe(JSON.stringify(videoComposerRows.filter(({ key }) => key.provider === "toapis")));
	expect(JSON.stringify(expandVideoComposerRows(data.poyoComposer as TabulatedVideoComposer))).toBe(
		JSON.stringify(videoComposerRows.filter(({ key }) => key.provider === "poyo")),
	);
	expect(data.reviewOnlyVideoRows).toEqual(reviewOnlyVideoRows);
});
