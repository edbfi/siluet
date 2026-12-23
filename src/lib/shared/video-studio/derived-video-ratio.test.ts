// G15: a frame row's aspect ratio follows the starting frame, among the cells offered at the
// current resolution, and stays matched after other choices.
import { expect, test } from "bun:test";
import type { VideoQueueOperation } from "../media-catalog/queue-row";
import { videoQueueRowFor } from "../media-catalog/video-queue";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	followsVideoInput,
	selectableValue,
	validateDerivedVideoDraft,
	videoRatioFor,
} from "./derived-video";

const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";
const frameRow = (model: string, operation: VideoQueueOperation = ff) => {
	const row = videoQueueRowFor({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation,
	});
	if (!row) throw new Error(`${model} ${operation} is not projected`);
	return row;
};
const match = (model: string, operation: VideoQueueOperation, width: number, height: number) => {
	const row = frameRow(model, operation);
	return videoRatioFor(row, createDerivedVideoDraft(row).options, { width, height });
};

test("Muse lets Poyo.ai match the starting frame without filling in a ratio on duration changes", () => {
	const row = frameRow("muse-video-2");
	const { options } = createDerivedVideoDraft(row);
	expect(options).toStrictEqual({ duration: 5 });
	expect(followsVideoInput(row, undefined)).toBe(true);
	expect(followsVideoInput(row, "auto")).toBe(false);
	const shape = { width: 6000, height: 900 };
	expect(videoRatioFor(row, options, shape)).toBeNull();
	for (const match of [undefined, { wire: "aspect_ratio", shape }]) {
		expect(chooseVideoOption(row, options, "duration", 30, match)).toStrictEqual({
			options: { duration: 30 },
			changes: [],
		});
	}
	for (const value of ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]) {
		expect(selectableValue(row, options, "aspect_ratio", value)).toBe(true);
		const lock = chooseVideoOption(row, options, "aspect_ratio", value);
		expect(chooseVideoOption(row, lock.options, "duration", 4).options).toStrictEqual({
			duration: 4,
			aspect_ratio: value,
		});
	}
});

test("Muse omission requires every preset and a genuinely absent ratio", () => {
	const row = frameRow("muse-video-2");
	const draft = createDerivedVideoDraft(row, "Drift", ["https://frames.example.com/start.png"]);
	expect(validateDerivedVideoDraft(row, draft)).toStrictEqual({ ok: true, draft });
	for (const aspect_ratio of [undefined, "", "auto", "adaptive"]) {
		const options = { ...draft.options, aspect_ratio };
		expect(validateDerivedVideoDraft(row, { ...draft, options })).toMatchObject({
			ok: false,
			errors: { aspect_ratio: expect.any(String) },
		});
	}
	if (!row.cells) throw new Error("Missing Muse preset cells");
	const cells = { ...row.cells, offered: row.cells.offered.slice(1) };
	expect(validateDerivedVideoDraft({ ...row, cells }, draft).ok).toBe(false);
});

test("the closest offered ratio at the row's resolution", () => {
	const cases: [string, VideoQueueOperation, number, number, string][] = [
		["happywan", ff, 2206, 946, "21:9"],
		["happywan-prime", flf, 900, 1200, "3:4"],
		["seedance-2-mini", ff, 3000, 2000, "4:3"],
		["gemini-omni-1.1-flash", ff, 3000, 2000, "16:9"],
		["seedance-2-mini", ff, 2000, 3000, "3:4"],
		["gemini-omni-1.2-flash", flf, 2000, 3000, "9:16"],
		["seedance-2-mini", ff, 2048, 2048, "1:1"],
		["gemini-omni-1.1-flash", ff, 2048, 2048, "16:9"],
		["gemini-omni-1.2-flash", flf, 2048, 2048, "16:9"],
		["flux-3/image-to-video", ff, 6000, 1500, "21:9"],
		["flux-3.1/image-to-video", ff, 1080, 1920, "3:4"],
		["seedance-2-mini", ff, 3024, 4032, "3:4"],
		["wan2.7-image-to-video", ff, 2000, 3000, "3:4"],
	];
	for (const [model, operation, width, height, expected] of cases)
		expect({ model, width, value: match(model, operation, width, height) }).toEqual({
			model,
			width,
			value: expected,
		});
});

test("the filter is selectableValue: a held cell is skipped and the resolution never changes", () => {
	// seedance-2's first and last frames hold 21:9 at their 1080p default; 720p offers it.
	const row = frameRow("seedance-2", flf);
	const options = createDerivedVideoDraft(row).options;
	expect(options.resolution).toBe("1080p");
	expect(videoRatioFor(row, options, { width: 6000, height: 1500 })).toBe("16:9");
	expect(
		videoRatioFor(row, { ...options, resolution: "720p" }, { width: 6000, height: 1500 }),
	).toBe("21:9");
	// seedance-2 offers auto only as a choice, so it is never selected.
	expect(match("seedance-2", ff, 3000, 2000)).toBe("4:3");
});

test("an offered follow value keeps its value; an unknown shape matches nothing", () => {
	expect(match("flux-3-max/image-to-video", ff, 3000, 2000)).toBe("auto");
	expect(match("ltx-2.5-pro", flf, 2000, 3000)).toBe("auto");
	const row = frameRow("wan2.7-image-to-video");
	expect(followsVideoInput(row, undefined)).toBe(false);
	expect(videoRatioFor(row, createDerivedVideoDraft(row).options, null)).toBeNull();
});

test("with match, the ratio re-ranks after another choice, as one change", () => {
	const row = frameRow("seedance-2", flf);
	const shape = { width: 6000, height: 1500 };
	const match = { wire: "aspect_ratio", shape };
	const at720 = {
		...createDerivedVideoDraft(row).options,
		resolution: "720p",
		aspect_ratio: "21:9",
	};
	const up = chooseVideoOption(row, at720, "resolution", "1080p", match);
	expect(up.options.aspect_ratio).toBe("16:9");
	expect(up.changes).toEqual([{ wire: "aspect_ratio", from: "21:9", to: "16:9" }]);
	// Back at 720p, 16:9 is already offered: the early return still re-ranks to 21:9.
	const down = chooseVideoOption(row, up.options, "resolution", "720p", match);
	expect(down.options.aspect_ratio).toBe("21:9");
	expect(down.changes).toEqual([{ wire: "aspect_ratio", from: "16:9", to: "21:9" }]);
	// Without match, the already-offered 16:9 stays.
	expect(chooseVideoOption(row, up.options, "resolution", "720p").options.aspect_ratio).toBe(
		"16:9",
	);
	// seedance-2 first and last frames: 4:3 at 720p becomes 16:9 at 1080p.
	const two = frameRow("seedance-2", flf);
	const four = { ...createDerivedVideoDraft(two).options, resolution: "720p", aspect_ratio: "4:3" };
	const moved = chooseVideoOption(two, four, "resolution", "1080p", {
		wire: "aspect_ratio",
		shape: { width: 3000, height: 2000 },
	});
	expect(moved.options.aspect_ratio).toBe("16:9");
	expect(moved.changes).toEqual([{ wire: "aspect_ratio", from: "4:3", to: "16:9" }]);
	expect(moved.options.resolution).toBe("1080p");
});

test("Seedance 2 frames never move to Auto, and a chosen Auto stays", () => {
	for (const [model, operation] of [
		["seedance-2", ff],
		["seedance-2", flf],
		["seedance-2-fast", ff],
		["seedance-2-fast", flf],
		["seedance-2-mini", ff],
		["seedance-2-mini", flf],
	] as const) {
		const row = frameRow(model, operation);
		const initial = createDerivedVideoDraft(row).options;
		const standardPair = model === "seedance-2" && operation === flf;
		expect(initial).toMatchObject({
			aspect_ratio: "1:1",
			resolution: standardPair ? "1080p" : "720p",
		});
		const options = chooseVideoOption(row, initial, "resolution", "720p").options;
		expect(followsVideoInput(row, "auto")).toBe(false);
		const shape = { width: 1920, height: 1080 };
		expect(videoRatioFor(row, options, shape)).toBe("16:9");
		const chosen = chooseVideoOption(row, options, "aspect_ratio", "auto");
		expect(chosen.changes).toEqual([]);
		expect(chooseVideoOption(row, chosen.options, "resolution", "480p").options).toMatchObject({
			aspect_ratio: "auto",
			resolution: "480p",
		});
		// The same model on ToAPIs keeps its own rule.
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation,
		} as const;
		expect(followsVideoInput({ ...row, key }, "auto")).toBe(true);
	}
	const pair = frameRow("seedance-2", flf);
	const { options } = createDerivedVideoDraft(pair);
	const at720 = { ...options, resolution: "720p", aspect_ratio: "auto" };
	expect(selectableValue(pair, at720, "aspect_ratio", "auto")).toBe(true);
	const up = chooseVideoOption(pair, at720, "resolution", "1080p");
	expect(up.options.resolution).toBe("1080p");
	expect(up.options.aspect_ratio).not.toBe("auto");
	expect(chooseVideoOption(pair, up.options, "resolution", "720p").options.aspect_ratio).toBe(
		up.options.aspect_ratio,
	);
});
