// G8b T4: the reference inputs Siluet does not send are counted (G8b): one reference count
// item per reference key, video and audio references, Omni Flash's source video, Wan 3.0's file
// and webpage references, and a start frame documented beside references.
import { describe, expect, test } from "bun:test";
import {
	type CoverageItem,
	coverage,
	expandKeys,
	framesWithReferences,
	inputObligations,
} from "./coverage";
import { deriveRows, pinned } from "./derive";
import { checkWanGuidance } from "./providers/poyo/verification";
import catalogSource from "./sources/poyo-ecfa180.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const referenceOperations = ["reference-to-video", "image-reference-to-video"];
const result = coverage({ rows });
const inputs = [
	"reference_image_urls",
	"image_urls",
	"reference_video_urls",
	"reference_audio_urls",
];
const counted = (item: CoverageItem) =>
	item.provider === "poyo" &&
	referenceOperations.includes(item.operation) &&
	!!item.option &&
	[...inputs, "video_urls", "reference_file_urls", "reference_link_urls"].includes(item.option);
const items = result.items.filter(counted);

describe("G8b reference input items", () => {
	test("10 reference count items remain, including image_urls on Omni Flash", () => {
		const count = items.filter(
			(item) =>
				(item.option === "reference_image_urls" || item.option === "image_urls") &&
				!item.slice.includes("frames with image references"),
		);
		// From T5 H3 Max's reference mode is verified and offers its documented 9 whole: its count
		// item leaves.
		// T6's five keys leave too, but Wan 2.7, whose maximum no source states, keeps its tail.
		// T7's four keys offer their documented maximum whole, so theirs leave as well, and so do
		// Wan 3.0's two, which offer their documented 1–10 whole. The re-pin to 31c3c39 adds
		// HappyWan, HappyWan Prime and MAGI-2, each pending its whole range. Veo 3.1 Fast's left with
		// its key at its retirement (2026-12-10). Flux 3.1's reference key, placed that day, rides its
		// references in image_urls. Seedance 2.0's and 2.0 Mini's queue on Runway's and BytePlus' pages
		// (2026-12-10) and offer their documented 9 whole, so theirs leave.
		// Flux 3.1 offers all eight images and MAGI-2 all ten.
		// Standard qualifies 1–50 while Prime retains its tail.
		expect(count).toHaveLength(10);
		expect(count.some((item) => item.model === "h3-max")).toBe(false);
		expect(count.filter((item) => item.option === "image_urls").map(({ model }) => model)).toEqual([
			"omni-flash",
		]);
		// A pending key counts its whole range; Omni Flash has no quoted role.
		expect(count.find((item) => item.model === "vidu-q4")).toMatchObject({
			values: "1–12",
			state: "pending",
		});
		expect(count.find((item) => item.model === "wan2.7-reference-to-video")).toMatchObject({
			values: "11–…",
			state: "unknown",
			question: 11,
		});
		// Seedance 2.5 queues (2026-12-10) at 1–10, the qualified count: its 11–30 tail stays.
		expect(count.find((item) => item.model === "seedance-2.5")?.values).toBe("11–30");
		expect(count.find((item) => item.model === "omni-flash")).toMatchObject({
			state: "pending",
			reason: "reference role not quoted",
		});
	});

	test("MAGI-2 covers all ten images and keeps both other roles pending", () => {
		expect(
			items.filter((item) => item.model === "magi-2").map(({ option, state }) => [option, state]),
		).toEqual([
			["reference_video_urls", "pending"],
			["reference_audio_urls", "pending"],
		]);
		expect(
			result.tag
				.filter(
					(item) => item.key?.model === "magi-2" && item.key.operation === "reference-to-video",
				)
				.map((item) => item.kind),
		).toEqual(["C", "D"]);
	});

	test("Wan 3.0 guidance covers only one clip on each reference key", () => {
		expect(
			items
				.filter((item) => item.option === "reference_video_urls" && item.model.startsWith("wan3.0"))
				.map(({ model, values }) => [model, values]),
		).toEqual([
			["wan3.0-prime-reference-to-video", "2–5"],
			["wan3.0-reference-to-video", "2–5"],
		]);
	});
	test("the remaining public video and audio reference obligations", () => {
		const media = items.filter((item) => item.slice === "P3 · video or audio references");
		// 31c3c39 adds both on HappyWan, HappyWan Prime and MAGI-2: 17 and 13. Flux 3.1's reference
		// key (2026-12-10) adds both: 18 and 14.
		expect(media.filter((item) => item.option === "reference_video_urls")).toHaveLength(18);
		expect(media.filter((item) => item.option === "reference_audio_urls")).toHaveLength(14);
		for (const item of media)
			expect(item).toMatchObject({ state: "pending", reason: "P3 · video or audio references" });
	});

	test("Omni Flash's video_urls is a source-video item", () => {
		expect(
			items
				.filter((item) => item.option === "video_urls")
				.map(({ model, slice, state }) => [model, slice, state]),
		).toEqual([["omni-flash", "P3 · source-video operations on Poyo.ai", "pending"]]);
	});

	test("Wan 3.0's file and webpage references are question items", () => {
		const question = "file and webpage references (accepted types, who fetches)";
		expect(
			items
				.filter(
					(item) => item.option === "reference_file_urls" || item.option === "reference_link_urls",
				)
				.map(({ model, option, state, question: asked }) => [model, option, state, asked]),
		).toEqual(
			["wan3.0-prime-reference-to-video", "wan3.0-reference-to-video"].sort().flatMap((model) => [
				[model, "reference_file_urls", "unknown", question],
				[model, "reference_link_urls", "unknown", question],
			]),
		);
	});

	test("a start frame documented beside references: Kling 4.0, Kling 4.0 Flash and Kling O3 ×3", () => {
		expect(
			items
				.filter(
					(item) => item.slice === "P3 · frames with image references" && item.state === "pending",
				)
				.map(({ model, operation, option }) => [model, operation, option]),
		).toEqual([
			["kling-4.0", "reference-to-video", "image_urls"],
			["kling-4.0-flash", "reference-to-video", "image_urls"],
			["kling-o3/4K", "reference-to-video", "image_urls"],
			["kling-o3/pro", "image-reference-to-video", "image_urls"],
			["kling-o3/standard", "image-reference-to-video", "image_urls"],
		]);
	});

	test("59 in all at T4, counted once each; 58 once H3 Max is verified (T5), 54 after T6, 50 after T7, 48 once Wan 3.0's queue", () => {
		// 57 once 31c3c39 adds HappyWan, HappyWan Prime and MAGI-2's three items each, 56 once Veo 3.1
		// Fast's count item leaves with its retired key (2026-12-10), and 59 once Flux 3.1's reference
		// key adds its three that day, then 57 once Seedance 2.0's and 2.0 Mini's count items leave as
		// their keys queue. Omni 1.1’s seventh reference now adds one disputed item.
		// Flux 3.1’s, MAGI-2’s and both Veo Official image counts leave. Audio and video remain pending.
		// HappyWan Standard clears the 11–50 image tail.
		expect(items.filter((item) => item.state !== "verified")).toHaveLength(52);
		// The running total lives in the reconciliation tests (1,880 at T4).
	});
});

describe("a covered reference key keeps only its tail", () => {
	const key = (model: string) => {
		const found = expandKeys().find(
			(candidate) =>
				candidate.provider === "poyo" &&
				candidate.model === model &&
				candidate.operation === "reference-to-video",
		);
		if (!found) throw new Error(model);
		return found;
	};
	const tail = (model: string) =>
		inputObligations(key(model), row(model), "G8b", "contract-covered").filter(
			(item) => item.option === "reference_image_urls",
		);

	test("a documented tail above 10 is pending under Phase 3; an undocumented one is question 11", () => {
		expect(tail("seedance-2.5")).toEqual([
			expect.objectContaining({
				values: "11–30",
				state: "pending",
				slice: "P3 · more than 10 video references",
				reason: "P3 · more than 10 video references",
			}),
		]);
		expect(tail("vidu-q4")[0]).toMatchObject({ values: "11–12", state: "pending" });
		expect(tail("wan2.7-reference-to-video")).toEqual([
			expect.objectContaining({ values: "11–…", state: "unknown", question: 11 }),
		]);
		// H3 Max offers its documented 9 whole: no tail.
		expect(tail("h3-max")).toEqual([]);
	});
});

test("each frames-beside-references quote stands in its row's catalog image_urls description", () => {
	for (const [model, quote] of Object.entries(framesWithReferences)) {
		const entry = catalogSource.entries.find((candidate) => candidate.model_id === model);
		const properties = (entry?.input_schema.properties ?? {}) as unknown as Record<
			string,
			{ description?: string }
		>;
		expect([model, properties.image_urls?.description?.includes(quote)]).toEqual([model, true]);
	}
});

test("G8e binds both input schemas, the role, OpenAPI and output evidence per key", () => {
	checkWanGuidance(rows);
	for (const model of ["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"]) {
		const current = row(model);
		const stale = "0".repeat(64);
		for (const patch of [
			{ catalog: stale },
			{ rest: stale },
			{ inputs: current.inputs.filter((input) => input !== "reference_video_urls") },
		])
			expect(() =>
				checkWanGuidance(rows.map((entry) => (entry === current ? { ...entry, ...patch } : entry))),
			).toThrow(model);
		expect(() =>
			checkWanGuidance(rows, {
				...pinned,
				manifest: { ...pinned.manifest, [String(current.spec)]: stale },
			}),
		).toThrow(model);
		const pages = Object.fromEntries(
			Object.entries(pinned.pages ?? {}).filter(([, page]) => !page.outputs?.[model]),
		);
		expect(() => checkWanGuidance(rows, { ...pinned, pages })).toThrow(model);
	}
});
