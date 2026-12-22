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
import { committedBaseline } from "./drift";
import { checkClipEvidence } from "./providers/poyo/verification";
import { reviewManuals } from "./review-manuals";
import catalogSource from "./sources/poyo-51e1b35.json";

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

describe("Poyo inputs on held operations", () => {
	const options = (model: string, operation: string) =>
		result.items.filter(
			(item) =>
				item.provider === "poyo" &&
				item.model === model &&
				item.operation === operation &&
				item.option,
		);
	test("Muse sources stay with their own operation, and PixVerse keeps video references", () => {
		const mediaOf = (model: string, operation: string) =>
			options(model, operation)
				.flatMap(({ option }) => (option?.includes("url") ? [option] : []))
				.sort();
		const references = ["reference_audio_urls", "reference_image_urls"];
		expect(mediaOf("muse-video-2", "reference-to-video")).toEqual(references);
		expect(mediaOf("muse-video-2", "video-to-video")).toEqual([
			...references,
			"reference_video_urls",
		]);
		expect(mediaOf("muse-video-2", "video-extension")).toEqual([...references, "video_url"]);
		expect(mediaOf("pixverse-v7", "reference-to-video")).toEqual([
			...references,
			"reference_video_urls",
		]);
		for (const model of ["muse-video-2", "pixverse-v7"]) {
			expect(mediaOf(model, "text-to-video")).toEqual([]);
			expect(mediaOf(model, "first-frame-to-video")).toEqual([]);
		}
	});

	test("Kling 4.5 upgrades take only the draft task ID", () => {
		const fields = (operation: string) =>
			[...new Set(options("kling-4.5-preview", operation).map(({ option }) => option))]
				.filter((option) => option !== "aspect_ratio × resolution")
				.sort();
		expect(fields("draft-to-final-video")).toEqual(["draft_task_id"]);
		expect(fields("text-to-video")).toEqual(["aspect_ratio", "duration", "prompt", "resolution"]);
		for (const operation of ["first-frame-to-video", "first-and-last-frame-to-video"])
			expect(fields(operation)).toEqual(["duration", "prompt", "resolution"]);
	});

	test("PixVerse V7 accepts auto only in reference mode", () => {
		const ratios = (operation: string) =>
			options("pixverse-v7", operation).find(({ option }) => option === "aspect_ratio")?.values;
		expect(ratios("text-to-video")).toBe(
			'"16:9", "9:16", "4:3", "3:4", "1:1", "3:2", "2:3", "21:9"',
		);
		expect(ratios("reference-to-video")).toContain('"auto"');
		expect(ratios("first-frame-to-video")).toBeUndefined();
	});
});
describe("G8b reference input items", () => {
	test("14 reference count items remain, including image_urls on Omni Flash", () => {
		const count = items.filter(
			(item) =>
				(item.option === "reference_image_urls" || item.option === "image_urls") &&
				!item.slice.includes("frames with image references"),
		);
		expect(count).toHaveLength(14);
		expect(count.find((item) => item.model === "muse-video-2")).toMatchObject({
			values: "11–20",
			state: "pending",
		});
		expect(count.find((item) => item.model === "pixverse-v7")).toMatchObject({
			values: "11–30",
			state: "pending",
		});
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
		expect(media.filter((item) => item.option === "reference_video_urls")).toHaveLength(19);
		// Both Gemini Omni reference keys offer every documented clip.
		expect(media.filter((item) => item.model.startsWith("gemini-omni-"))).toEqual([]);
		expect(media.filter((item) => item.option === "reference_audio_urls")).toHaveLength(18);
		expect(media.find((item) => item.model === "muse-video-2")).toMatchObject({
			option: "reference_audio_urls",
			values: "1–5 audio clips alone or with 1–20 images",
		});
		expect(
			media.filter((item) => item.model === "seedance-2.6-flash").map((item) => item.values),
		).toEqual([
			"1–5 clips, up to 30 seconds combined",
			"1–5 audio clips with visual references, up to 30 seconds combined",
		]);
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

	test("counts all outstanding reference inputs once", () => {
		expect(items.filter((item) => item.state !== "verified")).toHaveLength(61);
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

test("each clip offer binds both input schemas, the role, OpenAPI and output evidence per key", () => {
	checkClipEvidence(rows);
	for (const model of [
		"wan3.0-reference-to-video",
		"wan3.0-prime-reference-to-video",
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
	]) {
		const current = row(model);
		const stale = "0".repeat(64);
		for (const patch of [
			{ catalog: stale },
			{ rest: stale },
			{ inputs: current.inputs.filter((input) => input !== "reference_video_urls") },
		])
			expect(() =>
				checkClipEvidence(
					rows.map((entry) => (entry === current ? { ...entry, ...patch } : entry)),
				),
			).toThrow(model);
		expect(() =>
			checkClipEvidence(rows, {
				...pinned,
				manifest: { ...pinned.manifest, [String(current.spec)]: stale },
			}),
		).toThrow(model);
		const pages = Object.fromEntries(
			Object.entries(pinned.pages ?? {}).filter(([, page]) => !page.outputs?.[model]),
		);
		expect(() => checkClipEvidence(rows, { ...pinned, pages })).toThrow(model);
	}
});

test("both Gemini Omni manuals are watched, stop derivation and leave other Reviews unbound", () => {
	for (const [model, sha256] of [
		["gemini-omni-1.1-flash", "28547c77d183b9d1121586cfbcecea54f9bb056e3a9dbbad6643508519aff78e"],
		["gemini-omni-1.2-flash", "4c08e0e576a3e32372972c5b9933181e44070e891cc9ddaa3d3d82f902ca7687"],
	]) {
		const url = `https://docs.poyo.ai/api-manual/video-series/${model}.md`;
		expect(committedBaseline().pages.find((page) => page.url === url)).toMatchObject({ sha256 });
		const page = pinned.pages?.[url];
		if (!page) throw new Error(`Unwatched manual for ${model}.`);
		const pages = { ...pinned.pages, [url]: { ...page, sha256: "0".repeat(64) } };
		expect(() => checkClipEvidence(rows, { ...pinned, pages })).toThrow(model);
		expect(reviewManuals([model], committedBaseline().pages)).toEqual({});
	}
});
