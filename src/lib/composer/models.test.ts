import { expect, test } from "bun:test";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
import { reel, sketch } from "#lib/core/models.fixture.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { groupModels, takenFiles } from "./models.ts";

const providers = [
	{ id: "south", name: "South", reservedFields: [], connected: true },
	{ id: "north", name: "North", reservedFields: [], connected: true },
];
const ten: ModelSpec = { ...sketch, id: "sketch-10", title: "Sketch 10", maker: "Pencil Works" };
const extend: ModelSpec = { ...reel, operation: "video.extend-clip" };
const models = [ten, reel, sketch, extend];
const found = (query: string) =>
	groupModels(models, providers, query).flatMap(({ groups }) =>
		groups.map(({ title, specs }) => `${title}: ${specs.map((spec) => spec.operation)}`),
	);

test("groups operations under their model and sorts numbers as numbers", () => {
	expect(found("")).toEqual([
		"Reel 2: generate,video.extend-clip",
		"Sketch 1: generate",
		"Sketch 10: generate",
	]);
	expect(groupModels(models, providers).map(({ provider }) => provider.id)).toEqual(["north"]);
});

test("finds a model by its words in any order, its ID, maker, operation or provider", () => {
	expect(found("10 SKETCH")).toEqual(["Sketch 10: generate"]);
	expect(found("reel-2 extend")).toEqual(["Reel 2: video.extend-clip"]);
	expect(found("pencil works")).toEqual(["Sketch 10: generate"]);
	expect(found("north")).toHaveLength(3);
	expect(found("south")).toEqual([]);
});

test("says which kinds of file a model takes, also deep inside its options", () => {
	const url = { type: "string", format: "uri" } as const;
	const taken = (id: string, properties: JsonSchema["properties"]): ModelSpec => ({
		...sketch,
		id,
		input: { type: "object", properties },
	});
	const all = (models: ModelSpec[], reservedFields: string[] = []) =>
		models.map((spec) =>
			takenFiles(
				models,
				providers.map((provider) => ({ ...provider, reservedFields })),
			).get(modelKey(spec)),
		);
	const deep = taken("sketch-3", {
		shots: { type: "array", items: { type: "object", properties: { video_url: url } } },
		voice_url: url,
		image_url: url,
	});
	expect(all([sketch, deep])).toEqual(["Takes images", "Takes images, video and audio"]);
	expect(all([deep], ["image_url"])).toEqual(["Takes video and audio"]);
	expect(all([taken("sketch-4", { prompt: { type: "string" }, callback_id: url })])).toEqual([
		undefined,
	]);

	// Tiers of a model take the same. Its tasks do not, whatever their shared description lists.
	const shared = { image_url: url };
	expect(all([taken("reel-3/pro", shared), taken("reel-3/standard", shared)])).toEqual([
		"Takes images",
		"Takes images",
	]);
	expect(
		all([taken("reel-3/text-to-video", shared), taken("reel-3/image-to-video", shared)]),
	).toEqual([undefined, undefined]);
	expect(all([taken("reel-3/text-to-video", shared)])).toEqual([undefined]);
	expect(all([taken("reel-3-t2v", shared), taken("reel-3-i2v", shared)])).toEqual([
		undefined,
		undefined,
	]);
	const limited = {
		image_url: url,
		clips: {
			type: "array",
			description: "Clips to follow. Not supported by `reel-3/lite`.",
			items: { type: "object", properties: { video_url: url } },
		},
	} as const;
	// Half an answer would read as the whole one.
	expect(all([taken("reel-3/pro", limited), taken("reel-3/lite", limited)])).toEqual([
		undefined,
		undefined,
	]);
	expect(all([taken("reel-3/pro", limited)])).toEqual([undefined]);
	const forTasks = {
		image_url: { ...url, description: "Image-to-video start frame." },
		clip_url: { ...url, description: "Clip for reference-to-video." },
	} as const;
	for (const task of ["image-to-video", "edit"])
		expect(all([taken(`reel-3/${task}`, forTasks)])).toEqual([undefined]);
	expect(all([taken("reel-3/pro", forTasks)])).toEqual(["Takes images and video"]);
	const extra = { ...limited, clip_url: url };
	expect(all([taken("reel-3/pro", extra), taken("reel-3/lite", extra)])).toEqual([
		"Takes images and video",
		"Takes images and video",
	]);
	expect(
		all([taken("acme/reel-3-image-to-video", shared), taken("acme/sketch-3-edit", shared)]),
	).toEqual(["Takes images", "Takes images"]);
});

test("a searched number means a version, and finds more only when no version fits", () => {
	const titles = (query: string, ...versions: string[]) =>
		groupModels(
			versions.map((version) => ({
				...sketch,
				id: `sketch-${version.replace(".", "-")}`,
				title: `Sketch ${version}`,
			})),
			providers,
			query,
		).flatMap(({ groups }) => groups.map(({ title }) => title));
	expect(titles("sketch 5", "4.5", "5", "5.5")).toEqual(["Sketch 5", "Sketch 5.5"]);
	expect(titles("sketch 2", "02", "1 i2v", "2.3")).toEqual(["Sketch 02", "Sketch 2.3"]);
	expect(titles("sketch 3", "2.3", "3.0", "v3")).toEqual(["Sketch 3.0", "Sketch v3"]);
	expect(titles("sketch 5,5", "5", "5.5")).toEqual(["Sketch 5.5"]);
	expect(titles("sketch 2", "1 i2v")).toEqual([]);
	expect(titles("sketch 4 5", "4.5", "5")).toEqual(["Sketch 4.5"]);
});
