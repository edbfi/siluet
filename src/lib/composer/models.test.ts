import { expect, test } from "bun:test";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, sketch } from "#lib/core/models.fixture.ts";
import { groupModels } from "./models.ts";

const providers = [
	{ id: "south", name: "South", reservedFields: [], connected: true },
	{ id: "north", name: "North", reservedFields: [], connected: true },
];
const ten: ModelSpec = { ...sketch, id: "sketch-10", title: "Sketch 10" };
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

test("finds a model by its words in any order, its ID, its operation or its provider", () => {
	expect(found("10 SKETCH")).toEqual(["Sketch 10: generate"]);
	expect(found("reel-2 extend")).toEqual(["Reel 2: video.extend-clip"]);
	expect(found("north")).toHaveLength(3);
	expect(found("south")).toEqual([]);
});
