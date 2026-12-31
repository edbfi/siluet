import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Evidence, ModelSpec } from "../src/lib/core/model";
import { namesOf } from "../src/lib/core/model-names";
import { sketch } from "../src/lib/core/models.fixture";
import { readFrom } from "../src/lib/server/catalog/catalog";
import { readFiles, readIndex } from "../src/lib/server/catalog/check";
import { nameModels } from "./names";
import { loadProviders } from "./providers";
import type { Corrections } from "./source";

const model = (id: string, title = id, operation = "generate"): ModelSpec => ({
	...sketch,
	id,
	title,
	operation,
});
const evidenceOf = (models: ModelSpec[]): Evidence[] =>
	models.map((spec) => ({ model: spec, path: [], ...spec.source, quote: spec.title }));
const named = (models: ModelSpec[], corrections: Corrections = {}) =>
	nameModels(models, evidenceOf(models), corrections);
const titles = (...given: Parameters<typeof named>) =>
	named(...given).models.map(({ title }) => title);

test("names each model of one page by its ID, whatever version the page is about", () => {
	const page = "Sketch 4.1 Image Generation";
	expect(
		titles([model("sketch-4.1", page), model("sketch-4.1-pro", page), model("sketch-4.0", page)]),
	).toEqual(["Sketch 4.1", "Sketch 4.1 Pro", "Sketch 4.0"]);
});

test("writes a bare ID as words, spelled as in its title or as reviewed", () => {
	expect(titles([model("sketch-3.0-turbo/pro")])).toEqual(["Sketch 3.0 Turbo Pro"]);
	expect(titles([model("constructor")])).toEqual(["Constructor"]);
	expect(titles([model("sketchpad-2-xl", "SketchPad-2-XL API")])).toEqual(["SketchPad 2 XL"]);
	expect(titles([model("sketch3.1-image-to-video-vip")])).toEqual([
		"Sketch 3.1 Image to Video VIP",
	]);
});

test("reads two numbers as a version only if a title says so", () => {
	expect(titles([model("sketch-2-5-pro", "Sketch 2.5 Pro")])).toEqual(["Sketch 2.5 Pro"]);
	expect(titles([model("sketch-v2-6", "Sketch v2.6 Video Generation")])).toEqual(["Sketch V2.6"]);
	expect(titles([model("sketch-2-5-pro", "Sketch")])).toEqual(["sketch-2-5-pro"]);
	expect(titles([model("sketch-2-5-pro")])).toEqual(["sketch-2-5-pro"]);
});

test("shows the ID of a model whose own title names another one, until its name is reviewed", () => {
	const spicy = model("sketch-2-hot", "Sketch 2 Mild");
	const { models, notes } = named([spicy, model("sketch-2", "Sketch 3")]);
	expect(models.map(({ title }) => title)).toEqual(["sketch-2-hot", "sketch-2"]);
	expect(notes[0]).toEqual({
		about: "model",
		subject: "sketch-2-hot",
		text: "It needs a reviewed name and shows its ID, since its title says something else: Sketch 2 Mild.",
		urgent: true,
	});
	expect(titles([model("sketch-2", "Sketch 2 Turbo")])).toEqual(["sketch-2"]);
	expect(titles([model("sketch-2", "Sketch 2+")])).toEqual(["sketch-2"]);
	// The name of a maker excuses no title of another one.
	expect(titles([model("sketch-2", "Vidu 2")])).toEqual(["sketch-2"]);
	expect(titles([spicy], { names: { "sketch-2-hot": "Sketch 2 Mild" } })).toEqual([
		"Sketch 2 Mild",
	]);
});

test("a model keeps its name without evidence, or with evidence that is older than itself", () => {
	const last = model("sketch-2", "Sketch 2 Turbo");
	expect(nameModels([last], [], {}).models).toEqual([last]);
	const older = evidenceOf([{ ...last, title: "Sketch 2", source: { ...last.source, hash: "9" } }]);
	expect(nameModels([last], older, {}).models).toEqual([last]);
});

test("models that would look the same show their IDs", () => {
	const clash = [model("sketch-3/pro"), model("sketch-3-pro"), model("sketch-v3.0-pro")];
	const { models, notes } = named([...clash, model("sketch-3-lite")]);
	expect(models.map(({ title }) => title)).toEqual([
		"sketch-3/pro",
		"sketch-3-pro",
		"sketch-v3.0-pro",
		"Sketch 3 Lite",
	]);
	expect(notes).toHaveLength(3);
	expect(titles([model("sketchpad-2"), model("sketch-pad-2")])).toEqual([
		"sketchpad-2",
		"sketch-pad-2",
	]);
	// The page writes the first as `Sketch 4 Extend`, with its operation.
	const operations = [model("sketch-4", undefined, "extend"), model("sketch-4", undefined, "pan")];
	expect(titles([...operations, model("sketch-4-extend")])).toEqual([
		"sketch-4 Extend",
		"sketch-4 Pan",
		"sketch-4-extend",
	]);
	const reviewed = { names: { "ink-1": "Sketch 1" } };
	expect(titles([model("ink-1"), model("sketch-1")], reviewed)).toEqual(["ink-1", "sketch-1"]);
	// Two makers can use the same name.
	expect(titles([model("bytedance/sketch-1"), model("google/sketch-1")])).toEqual([
		"bytedance/sketch-1",
		"google/sketch-1",
	]);
});

test("adds the operation to the name of a model that has several, once", () => {
	const operations = [
		model("sketch-1.5", "Sketch Extend", "video.extend"),
		model("sketch-1.5", "Sketch Generation", "video.generate"),
	];
	const { models } = named(operations);
	expect(models.map(({ title }) => title)).toEqual(["Sketch 1.5 Extend", "Sketch 1.5 Generate"]);
	expect(nameModels(models, [], {}).models).toEqual(models);
});

test("tells the maker from the start of an ID, and never guesses", () => {
	const makers = (...ids: string[]) =>
		named(ids.map((id) => model(id))).models.map(({ title, maker }) => [title, maker]);
	expect(makers("bytedance/sketch-1", "doubao-seedream-99", "viduq99-pro")).toEqual([
		["Sketch 1", "ByteDance"],
		["Seedream 99", "ByteDance"],
		["Vidu Q99 Pro", "ShengShu Technology"],
	]);
	expect(
		makers("acme/acme-1", "acme/sketch-1", "wander-1", "doubao-9.5", "magic2", "flux.99-x"),
	).toEqual([
		["Acme 1", undefined],
		["Acme Sketch 1", undefined],
		["Wander 1", undefined],
		["Doubao 9.5", undefined],
		["Magic 2", undefined],
		["Flux 99 X", "Black Forest Labs"],
	]);
});

test("every entry of the bundled catalog has the name that this step gives, and it is distinct", async () => {
	const read = readFrom(join(import.meta.dir, "../catalog"));
	const { models } = await readFiles((await readIndex(read)).index, read);
	for (const { source, corrections } of await loadProviders()) {
		const own = models.filter(({ provider }) => provider === source.provider);
		expect(nameModels(own, evidenceOf(own), corrections).models).toEqual(own);

		// The title alone tells every entry of a provider apart.
		expect(new Set(own.map(({ title }) => title)).size).toBe(own.length);
		const shown = [...namesOf(own).values()].map(({ full }) =>
			full
				.toLowerCase()
				.replace(/\bv(?=\d)|\.0\b/g, "")
				.replace(/[^a-z\d.]+/g, ""),
		);
		expect(shown.filter((name, at) => shown.indexOf(name) !== at)).toEqual([]);
		// No name states a version that the ID does not have.
		for (const { id, title } of own)
			for (const [version] of title.matchAll(/\d+(\.\d+)?/g))
				expect([id, id.replace(/(\d)-(?=\d)/g, "$1.")].join(" ")).toContain(version);
	}
});
