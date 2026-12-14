import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { happyWanComposers } from "../../../../shared/media-catalog/happywan";
import { videoQueueRowFor } from "../../../../shared/media-catalog/video-queue";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import { toapisVideoQueueRowFor } from "../video-rows";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { happyWanCandidateFor, happyWanCandidates, happyWanEvidenceProblem } from "./happywan";

const first = "https://first.example.com/a?Sig=z%2f+1#keep";
const last = "https://last.example.com/b?Sig=z%2F#crop";
const page = "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c";
const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

test("HappyWan admits only the six reviewed keys in Queue and the composer", () => {
	expect(happyWanCandidates).toHaveLength(6);
	for (const { key } of happyWanComposers) {
		expect(videoQueueRowFor(key)?.key).toEqual(key);
		expect(toapisVideoQueueRowFor(key)).toEqual(happyWanCandidateFor(key));
		expect(happyWanCandidateFor(key)?.key).toEqual(key);
		expect(
			happyWanCandidateFor({ ...key, provider: "poyo", route: "POST /api/generate/submit" }),
		).toBeUndefined();
	}
});

test("HappyWan refuses unchanged descriptors when a source is re-pinned", () => {
	const row = happyWanCandidates[0];
	const generation = inventory.text.find((entry) => entry.model === row.key.model);
	if (!generation) throw new Error("Missing generation page");
	// Synchronous checks only. Restore each shared source before changing the next.
	expect(countNoteProblem(row, "a".repeat(64))).toBeString();
	for (const source of [generation, sources.pages.catalog]) {
		const previous = source.sha256;
		try {
			source.sha256 = "a".repeat(64);
			expect(happyWanCandidateFor(row.key)).toBeUndefined();
			for (const { key } of happyWanCandidates) {
				if (source === generation && key.model !== row.key.model)
					expect(toapisVideoQueueRowFor(key)).toBeDefined();
				else expect(toapisVideoQueueRowFor(key)).toBeUndefined();
			}
		} finally {
			source.sha256 = previous;
		}
	}
});

test("a stale page or status pin invalidates the signed HappyWan notes", () => {
	const row = happyWanCandidates.find(
		({ key }) => key.operation === "first-and-last-frame-to-video",
	);
	if (!row) throw new Error("Missing paired HappyWan frames.");
	const { contract: _, ...rest } = row;
	for (const [field, reason] of [
		["countNote", "output count"],
		["recoveryNote", "task recovery rules"],
		["ratioNote", "frame ratio requirements"],
	] as const) {
		const note = row[field];
		for (const replacement of [
			{ ...note, page: "a".repeat(64) },
			...(field === "ratioNote" ? [] : [{ ...note, statusGuide: "b".repeat(64) }]),
		]) {
			const descriptor = { ...rest, [field]: replacement };
			expect(happyWanEvidenceProblem({ ...descriptor, contract: digest(descriptor) })).toContain(
				reason,
			);
		}
	}
});

for (const row of happyWanCandidates) {
	const { key, contract, ...rest } = row;
	const name = `${key.model} ${key.operation}`;
	test(`${name} binds its pins independently, including its frame interpretation`, () => {
		expect(contract).toBe(digest({ key, ...rest }));
		expect(row.page).toEqual({ sha256: page, accessed: "2026-12-13" });
		expect(row.catalog).toBe("f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486");
		expect(row.countNote).toMatchObject({ key, page, statusGuide: videoStatusGuide.sha256 });
		expect(row.recoveryNote).toMatchObject({ key, page, statusGuide: videoStatusGuide.sha256 });
		expect(happyWanEvidenceProblem(row)).toBeNull();
		if (row.frames) {
			expect(row.ratioNote).toMatchObject({ key, page, lines: [84, 89, 188, 199] });
		} else expect(row.ratioNote).toBeUndefined();
	});
	test(`${name} sends one exact body without a business ID`, () => {
		const framed = key.operation !== "text-to-video";
		const paired = key.operation === "first-and-last-frame-to-video";
		const images = [
			{ url: first, role: "first_frame" },
			...(paired ? [{ url: last, role: "last_frame" }] : []),
		];
		for (const prompt of framed ? ["   ", " scene "] : [" scene "]) {
			const draft = createDerivedVideoDraft(row, prompt, [` ${first} `, last]);
			const result = validateDerivedVideoDraft(row, draft);
			if (!result.ok) throw new Error(JSON.stringify(result.errors));
			expect<Record<string, unknown>>(buildToapisDerivedVideoBody(row, result.draft)).toEqual({
				model: key.model,
				...(prompt.trim() && { prompt: "scene" }),
				reference_task_type: "auto",
				duration: 5,
				resolution: "1080p",
				ratio: "16:9",
				audio: true,
				watermark: false,
				output_format: "mp4",
				return_last_frame: false,
				disable_nsfw: false,
				...(framed && { image_with_roles: images }),
			});
		}
		expect(row.save).toMatchObject({ seconds: 45, basis: "provider" });
		expect(row.d4).toEqual({ d4: "declared" });
		expect(row.accountRegion).toBe(true);
		expect(row.recovery).toBe("uncorrelated");
		expect(row).not.toHaveProperty("containerNote");
		expect(row.submitObjects).toEqual(["generation.task"]);
		expect(row.recorded.map(({ wire }) => wire)).toEqual([
			"video_operation",
			"aspect_ratio",
			"generate_audio",
			...(framed ? [] : ["image_with_roles"]),
			"reference_images",
			"video_with_roles",
			"video_list",
			"audio_with_roles",
			"metadata",
			"metadata.media",
			"client_business_id",
			"callback_url",
			"trace_id",
		]);
	});
}
