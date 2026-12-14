// G8b closed-absent reference rows queue after G7’s D4 acknowledgement.
import { describe, expect, test } from "bun:test";
import { derivedVideoWording } from "../../src/lib/server/services/queue/derived-video/review";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { videoQueueRows } from "../../src/lib/shared/media-catalog/video-queue";
import { hintDisplay } from "../../src/lib/shared/video-studio/poyo-references";
import { priceFormFor } from "../pricing/providers/poyo/forms";
import { deriveRows } from "./derive";
import { queueProjection } from "./queue";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const r2v = "reference-to-video";
const projection = queueProjection(rows);
const queued = (model: string) => {
	const found = projection.rows.find(({ key }) => key.model === model && key.operation === r2v);
	if (!found) throw new Error(`${model} does not queue reference-to-video.`);
	return found;
};
const group = [
	"flux-3.1/reference-to-video",
	"gemini-omni-1.1-flash",
	"gemini-omni-1.2-flash",
	"kling-4.0-flash",
	"magi-2",
	"seedance-2.5-flash",
];

describe("T7: the closed-absent reference rows", () => {
	test("each queues after the acknowledgement, which names the schemas that close it", () => {
		for (const model of group) {
			const entry = queued(model);
			expect([model, entry.d4.d4]).toEqual([model, "closed-absent"]);
			const closedBy = "closedBy" in entry.d4 ? entry.d4.closedBy : undefined;
			expect(derivedVideoWording(entry as never).d4[0]).toBe(d4Acknowledgement(closedBy as never));
		}
	});

	test("auto and 4k stay unknown: no offered cell sends them", () => {
		for (const model of group) {
			const { cells } = queued(model);
			expect([
				model,
				cells?.offered.some(
					(cell) => cell.aspect_ratio === "auto" || String(cell.resolution).toLowerCase() === "4k",
				),
			]).toEqual([model, false]);
		}
		const held = (model: string) =>
			queued(model).cells?.held.map(({ cell }) => `${cell.resolution} ${cell.aspect_ratio}`) ?? [];
		expect(held("gemini-omni-1.1-flash")).toEqual(["4k 16:9", "4k 9:16"]);
		expect(held("gemini-omni-1.2-flash")).toEqual(["4k 16:9", "4k 9:16"]);
		expect(held("kling-4.0-flash")).toEqual(["720p auto"]);
		expect(held("seedance-2.5-flash")).toEqual(["480p auto", "720p auto"]);
	});

	test("MAGI-2 guides a 1080p clip with public images and holds only the published oversized frame", () => {
		const entry = queued("magi-2");
		expect(entry.fixed).toEqual({ resolution: "1080p" });
		expect(entry.save).toMatchObject({ seconds: 30 });
		expect(entry.fields.find(({ wire }) => wire === "aspect_ratio")).toMatchObject({
			preselect: "16:9",
			values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
		});
		expect(entry.cells?.offered.map((cell) => cell.aspect_ratio)).toEqual([
			"16:9",
			"9:16",
			"1:1",
			"4:3",
			"3:4",
		]);
		expect(entry.cells?.held).toMatchObject([{ cell: { aspect_ratio: "21:9" }, envelope: true }]);
		expect(entry.references).toEqual({
			wire: "reference_image_urls",
			min: 1,
			max: 10,
			documentedMax: 10,
			order: { caveat: true },
		});
		expect(entry.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
	});

	test("Seedance 2.5 Flash's prompt keeps the 4,000-byte envelope, and each slot names @Image1 to @Image10", () => {
		const flash = queued("seedance-2.5-flash");
		expect(flash.prompt).toMatchObject({ documented: false, maxBytes: 4000 });
		const shown = flash.references && hintDisplay(flash.references, flash.references.max);
		expect(shown && "slots" in shown && [shown.slots[0], shown.slots[9]]).toEqual([
			"@Image1",
			"@Image10",
		]);
	});

	test("Kling 4.0 Flash sends its one 720p fixed: the browser's cells leave it out", () => {
		expect(queued("kling-4.0-flash").fixed).toMatchObject({ resolution: "720p" });
		const browser = videoQueueRows.find(
			({ key }) => key.model === "kling-4.0-flash" && key.operation === r2v,
		);
		expect(browser?.cells?.fields).toEqual(["aspect_ratio"]);
		expect(JSON.stringify(browser?.cells?.offered)).not.toContain("720p");
	});

	test("Gemini 1.1's form prices reference mode with no input video", () => {
		const form = priceFormFor("gemini-omni-1.1-flash", r2v);
		expect(form?.operation).toBe(r2v);
		expect(JSON.stringify(form?.prices.steps)).toContain('"fixed":"false"');
		expect(form?.rule.formula).toBe("price_table[has_video_input][resolution_group][duration]");
	});

	test("each key's one MP4 comes from its model page", () => {
		for (const model of group)
			expect([model, row(model).counts?.[r2v], row(model).examples?.[r2v]]).toEqual([
				model,
				null,
				"mp4",
			]);
	});
});
