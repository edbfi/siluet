import { expect, test } from "bun:test";
import { isMuseKey } from "../../../shared/media-catalog/muse";
import { queuedVideoChoices } from "../../../shared/media-catalog/picker";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { parseDerivedVideoRequest } from "../../services/queue/derived-video";
import { toapisVideoDescriptorFor, toapisVideoQueueRowFor } from "./video-rows";

test.each(["muse-video", "muse-video-2"])(
	"%s has no ToAPIs composer or server descriptor",
	(model) => {
		expect(
			queuedVideoChoices.some((row) => row.model === model && row.provider === "toapis"),
		).toBeFalse();
		for (const operation of [
			"text-to-video",
			"image-reference-to-video",
			"multimodal-reference-to-video",
		] as const) {
			const key = {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation,
			} as const;
			expect(videoQueueRowFor(key)).toBeUndefined();
			expect(toapisVideoDescriptorFor(key)).toBeUndefined();
			expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			expect(isMuseKey(key)).toBe(
				model === "muse-video" && operation !== "multimodal-reference-to-video",
			);
			expect(isMuseKey({ ...key, provider: "poyo" })).toBeFalse();
			expect(isMuseKey({ ...key, route: "POST /v1/images/generations" })).toBeFalse();
		}
	},
);

test("Only the original ToAPIs key reads a previous unlabelled reference list for replay", () => {
	const link = "https://images.example.org/one?a=%2F+b#crop";
	const operation = "image-reference-to-video";
	const parse = (model: string, references: unknown[]) =>
		parseDerivedVideoRequest(
			{
				operationKey: {
					provider: "toapis",
					model,
					route: "POST /v1/videos/generations",
					operation,
				},
				draft: {
					model,
					operation,
					prompt: " scene ",
					options: { duration: 10, aspect_ratio: "16:9" },
					references,
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: true,
			},
			"submit",
		);
	for (const count of [1, 9]) {
		const links = Array(count).fill(link);
		expect(parse("muse-video", links)?.draft.references).toEqual(links);
		expect(parse("muse-video-2", links)).toBeNull();
	}
	for (const links of [[], Array(10).fill(link), [{ url: link }]])
		expect(parse("muse-video", links)).toBeNull();
});
