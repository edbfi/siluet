// G8b T6: the declared and open-absent reference rows queue (Grok, Happy Horse and 1.1, Seedance 2
// Fast and Wan 2.7), each on its ratio record's cells, at its documented reference count and Save.
import { describe, expect, test } from "bun:test";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import server from "../../src/lib/server/providers/poyo/video-queue.json";
import { derivedVideoWording } from "../../src/lib/server/services/queue/derived-video/review";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { hintDisplay } from "../../src/lib/shared/video-studio/poyo-references";
import { unpricedFor } from "../pricing/providers/poyo/unpriced";
import { inputObligations } from "./coverage";
import { deriveRows } from "./derive";
import { queueProjection, queueRow } from "./queue";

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
	"grok-imagine-video-1.5",
	"happy-horse",
	"happy-horse-1.1",
	"seedance-2-fast",
	"wan2.7-reference-to-video",
];

describe("T6: the declared and open-absent reference rows", () => {
	test("exactly these five keys queue beside H3 Max, with their cells", () => {
		const references = projection.rows.filter(({ key }) => key.operation === r2v);
		expect(references.map(({ key }) => key.model).sort()).toEqual(
			expect.arrayContaining(["h3-max", ...group]),
		);
		const cells = Object.fromEntries(
			group.map((model) => [model, queued(model).cells?.offered.length ?? 0]),
		);
		expect(cells).toEqual({
			"grok-imagine-video-1.5": 14,
			"happy-horse": 10,
			// Its 1080p 21:9 and 9:21 are held.
			"happy-horse-1.1": 16,
			"seedance-2-fast": 12,
			"wan2.7-reference-to-video": 10,
		});
	});

	test("Grok offers no 1080p and names why its price stays unknown", () => {
		const resolution = queued("grok-imagine-video-1.5").fields.find(
			({ wire }) => wire === "resolution",
		);
		expect(resolution?.values).toEqual(["480p", "720p"]);
		expect(unpricedFor("grok-imagine-video-1.5", r2v)?.slice).toBe("permanent");
		const shipped = server.rows.find(
			({ key }) => key.model === "grok-imagine-video-1.5" && key.operation === r2v,
		);
		expect(shipped?.unpriced).toBe(unpricedFor("grok-imagine-video-1.5", r2v)?.reason);
	});

	test("Grok's hint shows once: no source says which reference <IMAGE_0> is", () => {
		const references = queued("grok-imagine-video-1.5").references;
		if (!references) throw new Error("No references.");
		expect(references.order).toEqual({ caveat: true });
		expect(hintDisplay(references, 7)).toEqual({
			once: "Poyo.ai names references in the prompt as <IMAGE_0>, <IMAGE_1> and so on.",
		});
	});

	test("Seedance 2 Fast promises order: each slot names its @Image token", () => {
		const references = queued("seedance-2-fast").references;
		if (!references) throw new Error("No references.");
		const shown = hintDisplay(references, references.max);
		expect(shown && "slots" in shown && [shown.slots[0], shown.slots[8]]).toEqual([
			"@Image1",
			"@Image9",
		]);
		const happy = queued("happy-horse").references;
		expect(happy?.order).toMatchObject({ promised: true });
		for (const model of ["happy-horse-1.1", "wan2.7-reference-to-video"])
			expect([model, queued(model).references?.order]).toEqual([model, { caveat: true }]);
	});

	test("Wan 2.7 offers 1–10 with an 11–… question 11 tail, and saves up to 10 s", () => {
		const wan = queued("wan2.7-reference-to-video");
		expect(wan.references).toMatchObject({ min: 1, max: 10, documentedMax: null });
		expect(wan.save?.seconds).toBe(10);
		const items = inputObligations(
			{
				provider: "poyo",
				model: wan.key.model,
				route: wan.key.route,
				operation: r2v,
				verified: false,
			},
			row("wan2.7-reference-to-video"),
			"G8b",
			"contract-covered",
		).filter(({ option }) => option === "reference_image_urls");
		expect(items).toEqual([
			expect.objectContaining({ values: "11–…", state: "unknown", question: 11 }),
		]);
		expect(Object.fromEntries(group.map((model) => [model, queued(model).save?.seconds]))).toEqual({
			"grok-imagine-video-1.5": 15,
			"happy-horse": 15,
			"happy-horse-1.1": 15,
			"seedance-2-fast": 15,
			"wan2.7-reference-to-video": 10,
		});
	});

	test("Grok and Seedance 2 Fast send false with the disclosure; the others are declared", () => {
		for (const model of ["grok-imagine-video-1.5", "seedance-2-fast"]) {
			expect(queued(model).d4).toEqual({ d4: "open-absent" });
			expect(derivedVideoWording(queued(model) as never).d4).toEqual([d4Disclosure("poyo")]);
		}
		for (const model of ["happy-horse", "happy-horse-1.1", "wan2.7-reference-to-video"])
			expect([model, queued(model).d4]).toEqual([model, { d4: "declared" }]);
	});

	test("each key's one MP4 comes from its model page", () => {
		for (const model of group)
			expect([model, row(model).counts?.[r2v], row(model).examples?.[r2v]]).toEqual([
				model,
				null,
				"mp4",
			]);
	});

	test("Seedance 2 Fast is Review-only without its own example's binding", () => {
		const without = explicitRatios.filter(
			(record) => !(record.model === "seedance-2-fast" && record.operations.includes(r2v)),
		);
		expect(typeof queueRow(row("seedance-2-fast"), r2v, { records: { explicit: without } })).toBe(
			"string",
		);
		expect(typeof queueRow(row("seedance-2-fast"), r2v)).toBe("object");
	});
});
