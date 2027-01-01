import { expect, test } from "bun:test";
import type { MediaKind } from "#lib/core/form/media.ts";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, sketch } from "#lib/core/models.fixture.ts";
import { type Capability, capabilitiesOf, priorities } from "./capabilities.ts";
import { groupModels } from "./models.ts";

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

test("all attached kinds come first across providers, then matches needing more files, then the rest", () => {
	const url = { type: "string", format: "uri" } as const;
	const pair = { video_url: url, image_url: url };
	const both: ModelSpec = {
		...extend,
		input: { properties: pair, required: ["video_url", "image_url"] },
	};
	const optional = { ...reel, input: { properties: pair } };
	const vague = { ...ten, provider: "south", input: { properties: { file_url: url } } };
	const choices = [vague, both, optional, sketch];
	const catalog = capabilitiesOf(choices, providers);
	const search = (files: MediaKind[], filters: Capability[] = [], text = "") =>
		groupModels(choices, providers, text, priorities(catalog, filters, files)).flatMap(
			({ groups }) => groups.flatMap(({ specs }) => specs),
		);
	expect(search([])).toEqual([vague, both, optional, sketch]);
	expect(search(["video"])).toEqual([optional, both, vague, sketch]);
	expect(search(["image", "video"])).toEqual([both, optional, vague, sketch]);
	expect(search(["image"], ["video"], "reel")).toEqual([optional, both]);
	expect(search(["image"], ["Extend", "video"], "reel")).toEqual([both]);
	expect(search(["video"], [], "10")).toEqual([vague]);
});
