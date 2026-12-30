import { expect, test } from "bun:test";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, sketch } from "#lib/core/models.fixture.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { groupModels, takes } from "./models.ts";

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
	expect(takes(sketch)).toBe("Takes images");
	const url = { type: "string", format: "uri" } as const;
	const withFields = (properties: JsonSchema["properties"]): ModelSpec => ({
		...sketch,
		input: { type: "object", properties },
	});
	const deep = withFields({
		shots: { type: "array", items: { type: "object", properties: { video_url: url } } },
		voice_url: url,
		image_url: url,
	});
	expect(takes(deep)).toBe("Takes images, video and audio");
	expect(takes(deep, ["image_url"])).toBe("Takes video and audio");
	expect(takes(withFields({ prompt: { type: "string" }, callback_id: url }))).toBeUndefined();
});
