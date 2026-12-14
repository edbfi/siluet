// G11a Wan 3.0 amendment: a ratio sent as `ratio` bears on the frame as `aspect_ratio` does.
import { expect, test } from "bun:test";
import { cellVerdict } from "../../server/providers/poyo/catalog/frames/verdict";
import type { VideoComposerRow } from "../media-catalog/queue-row";
import { selectableValue } from "./derived-video";
import { cellRatio, frameFields } from "./frame-geometry";

test("frame verdicts read a cell's ratio on either wire", () => {
	expect(frameFields).toContain("ratio");
	expect(cellRatio({ resolution: "720p", ratio: "16:9" })).toBe("16:9");
	expect(cellRatio({ resolution: "720p", aspect_ratio: "4:3" })).toBe("4:3");
	for (const ratio of ["16:9", "9:16", "21:9"])
		expect(cellVerdict("any-model", { resolution: "720p", ratio })).toEqual(
			cellVerdict("any-model", { resolution: "720p", aspect_ratio: ratio }),
		);
	expect(cellVerdict("any-model", { resolution: "1080p", ratio: "21:9" })).toMatchObject({
		state: "unknown",
	});
});

test("the composer offers a `ratio` only beside the current tier, as it does `aspect_ratio`", () => {
	const row = {
		key: {
			provider: "toapis",
			model: "fixture",
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
		prompt: { min: 1, max: 4000, documented: false },
		fields: [
			{ wire: "resolution", kind: "enum", values: ["720p", "1080p"] },
			{ wire: "ratio", kind: "enum", values: ["16:9", "4:3"] },
		],
		combinations: [],
		cells: {
			fields: ["resolution", "ratio"],
			offered: [
				{ resolution: "720p", ratio: "16:9" },
				{ resolution: "720p", ratio: "4:3" },
				{ resolution: "1080p", ratio: "4:3" },
			],
		},
	} as const satisfies VideoComposerRow;
	expect(selectableValue(row, { resolution: "1080p", ratio: "4:3" }, "ratio", "16:9")).toBe(false);
	expect(selectableValue(row, { resolution: "720p", ratio: "4:3" }, "ratio", "16:9")).toBe(true);
});
