import { describe, expect, test } from "bun:test";
import poyoRows from "../../../shared/media-catalog/poyo-rows.json";
import { saveDisclosure } from "../../../shared/video-studio/save-profile";
import {
	type MeasuredSave,
	measuredRecordDigest,
	measuredRecords,
	measuredSaveFor,
	measuredSaveProblem,
	measuredSaves,
} from "./measured-saves";
import record from "./wan2.2-text-to-video-fast.check.json";

const [entry] = measuredSaves;
const derived = poyoRows.rows.find((row) => row.model === "wan2.2-text-to-video-fast");
const row = {
	model: "wan2.2-text-to-video-fast",
	catalog: derived?.catalog ?? null,
	durationField: derived?.options.some((option) => option.field === "duration") ?? true,
};

describe("wan2.2-text-to-video-fast's measured Save limit (owner decisions, 2026-12-10)", () => {
	test("its row has no duration field, and its docs page and schema are the ones the check ran under", () => {
		expect(measuredSaves).toHaveLength(1);
		expect(row.durationField).toBe(false);
		expect(entry).toMatchObject({
			model: "wan2.2-text-to-video-fast",
			operation: "text-to-video",
			seconds: 5,
			reviewed: "2026-12-10",
			catalog: row.catalog,
			page: record.page,
		});
		// The record ran at the 31c3c39 pin; c7d4ccd kept the model's schema digest.
		expect(record.estimate.basis).toContain("31c3c39");
	});

	test("it binds the 2026-12-09 record, which settled an MP4 of 5.031 s", () => {
		expect(entry.record).toBe(measuredRecordDigest(record));
		expect(record).toMatchObject({ model: entry.model, date: "2026-12-09", outcome: "mp4" });
		expect(record.request.body).toEqual({
			model: "wan2.2-text-to-video-fast",
			input: {
				prompt: "A paper boat drifts across a still pond at dawn.",
				aspect_ratio: "16:9",
				resolution: "480p",
			},
		});
		expect(record.download).toMatchObject({ status: 200, sha256: record.file.sha256 });
		expect(record.file).toMatchObject({ sha256: entry.clip, duration: entry.measured });
		expect(record.file.codecs.video).toBe("H.264 High, yuv420p, 32 fps, 161 frames");
		// 161 frames at 32 fps is 5.031 s, within the 5 s limit and Gallery's 1 s allowance.
		expect(Math.round((161 / 32) * 1000) / 1000).toBe(entry.measured);
		expect(entry.measured).toBeGreaterThan(entry.seconds);
		expect(entry.measured).toBeLessThanOrEqual(entry.seconds + 1);
	});

	test("it sets a 5 s limit, and Review states how it was set", () => {
		expect(measuredSaveProblem(entry, row)).toBeNull();
		const save = measuredSaveFor(row, "text-to-video");
		expect(save).toEqual({
			seconds: 5,
			quote:
				"Poyo.ai documents no output length and no duration field. Siluet measured 5.031 s on its recorded check of this mode (clip ad10271), reviewed 2026-12-10.",
		});
		expect(saveDisclosure({ save: { seconds: 5, basis: "measured" } })).toContain(
			"up to 5 seconds, a limit set from the length Siluet measured on a recorded check of this mode, which its documentation does not state, plus 1 second",
		);
	});

	test("a duration field, a re-pinned schema or another operation drops it", () => {
		expect(measuredSaveProblem(entry, { ...row, durationField: true })).toBe(
			"the row documents a duration field",
		);
		expect(measuredSaveProblem(entry, { ...row, catalog: "0".repeat(64) })).toBe(
			"the review binds another schema",
		);
		expect(measuredSaveFor({ ...row, catalog: null }, "text-to-video")).toBeNull();
		expect(measuredSaveFor(row, "first-frame-to-video")).toBeNull();
		expect(measuredSaveFor({ ...row, model: "wan2.2-image-to-video-fast" }, "text-to-video")).toBe(
			null,
		);
	});

	test("only this model's unedited record, whose clip fits the limit and its allowance, holds it", () => {
		const problem = (patch: Partial<MeasuredSave>, records = measuredRecords) =>
			measuredSaveProblem({ ...entry, ...patch }, row, records);
		const edited = { ...record, file: { ...record.file, duration: 5.5 } };
		expect(problem({}, [edited])).toBe("no committed record matches the review");
		// Another model's record never stands in, even under this model's name.
		expect(problem({}, [{ ...record, model: "wan2.2-image-to-video-fast" }])).toBe(
			"no committed record matches the review",
		);
		const rebound = (changed: typeof record) =>
			problem({ record: measuredRecordDigest(changed) }, [changed]);
		expect(rebound({ ...record, outcome: "other" })).toBe(
			"the record does not show the measured clip",
		);
		expect(rebound({ ...record, page: { ...record.page, sha256: "0".repeat(64) } })).toBe(
			"the record does not show the measured clip",
		);
		expect(rebound({ ...record, download: { ...record.download, sha256: "0".repeat(64) } })).toBe(
			"the record does not show the measured clip",
		);
		expect(problem({ clip: "0".repeat(64) })).toBe("the record does not show the measured clip");
		expect(problem({ seconds: 0 })).toBe("the limit is not 1–60 whole seconds");
		expect(problem({ seconds: 61 })).toBe("the limit is not 1–60 whole seconds");
		// A 4 s limit would hold the measured 5.031 s clip: the allowance is 1 s.
		expect(problem({ seconds: 4 })).toBe("the measured length exceeds the limit and its allowance");
	});
});
