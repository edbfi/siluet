import { expect, test } from "bun:test";
import { toapisVideoRows } from "../../../../shared/media-catalog/toapis-video-rows";
import {
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { toapisVideoQueueRowFor, videoEvidenceProblem } from "../video-rows";
import { contractDigest } from "./frame-evidence";

const seedance2 = "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950";
const flash = "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09";
const tool = { type: "web_search" };
const search = { tools: "web_search" };
for (const [model, guide] of [
	["seedance-2", seedance2],
	["seedance-2-fast", seedance2],
	["seedance-2-mini", seedance2],
	["seedance-2-5-flash", flash],
] as const) {
	test(`${model} offers only the reviewed text search on the pinned guide`, () => {
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (!row) throw new Error(model);
		expect(row.page?.sha256).toBe(guide);
		const draft = createDerivedVideoDraft(row, "boat");
		const accepts = (options: Record<string, unknown>, extra = {}) =>
			validateDerivedVideoDraft(row, {
				...draft,
				options: { ...draft.options, ...options },
				...extra,
			}).ok;
		expect(accepts(search)).toBeTrue();
		for (const tools of [
			false,
			null,
			"",
			"image_search",
			JSON.stringify([tool]),
			tool,
			[tool],
			[tool, tool],
			[{ ...tool, extra: true }],
		])
			expect(accepts({ tools })).toBeFalse();
		for (const wire of [
			"metadata.tools",
			"image_urls",
			"image_with_roles",
			"audio_with_roles",
			"video_with_roles",
			"video_operation",
			"type",
		])
			expect(accepts({ ...search, [wire]: "web_search" })).toBeFalse();
		for (const wire of ["frames", "references", "referenceVideo", "referenceAudio", "stage"])
			expect(accepts(search, { [wire]: ["file"] })).toBeFalse();
		expect(draft.options).not.toHaveProperty("tools");
		const changed = { ...row, page: { accessed: "2026-12-21", sha256: "f".repeat(64) } };
		const { contract, ...definition } = changed;
		expect(
			videoEvidenceProblem({ ...definition, contract: contractDigest(definition) }),
		).toBeTruthy();
	});
}
test("Seedance media, Ext and other derived rows never inherit web search", () => {
	expect(
		toapisVideoRows
			.filter((row) => row.fields.some(({ wire }) => wire === "tools"))
			.map(({ key }) => [key.model, key.operation]),
	).toEqual(
		["seedance-2-mini", "seedance-2-5-flash", "seedance-2", "seedance-2-fast"].map((model) => [
			model,
			"text-to-video",
		]),
	);
});
