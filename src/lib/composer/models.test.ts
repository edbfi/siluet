import { expect, test } from "bun:test";
import type { ModelSpec } from "#lib/core/model.ts";
import { reel, sketch } from "./models.fixture.ts";
import { groupModels, namesOf, related } from "./models.ts";
import { priceText } from "./price.ts";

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

test("names an entry by the words its operations share, and by its operation", () => {
	const zoom = { ...reel, operation: "video.zoom-out", title: "Reel Zoom" };
	const pan = { ...reel, operation: "video.pan", title: "Reel Pan" };
	const full = [...namesOf([zoom, pan, sketch, ten]).values()].map(({ full }) => full);
	expect(full).toEqual(["Reel (Zoom out)", "Reel (Pan)", "Sketch 1", "Sketch 10"]);
});

test("relates the models of one line at one provider", () => {
	const upscale = { ...sketch, operation: "sketch.upscale", id: "sketch-upscale" };
	expect(related(upscale, sketch)).toBe(true);
	expect(related(upscale, reel)).toBe(false);
	expect(related(upscale, { ...sketch, provider: "south" })).toBe(false);
});

test("words a price for one and for several jobs", () => {
	const credits = { known: true, amount: 0.1, currency: "credits", basis: "maximum" } as const;
	expect(priceText(credits, 3)).toBe("Up to 0.1 credits each, up to 0.3 credits in total");
	expect(priceText({ ...credits, amount: 1, basis: "exact" }, 1)).toBe("1 credit");
	expect(priceText({ known: true, amount: 0.0125, currency: "USD", basis: "list" }, 1)).toBe(
		"About $0.0125 at list price",
	);
	expect(priceText({ known: true, amount: 0.2, currency: "USD", basis: "list" }, 2)).toBe(
		"About $0.20 each, about $0.40 in total at list price",
	);
	expect(priceText({ ...credits, amount: 0 }, 1)).toBe("No extra charge");
	expect(priceText({ known: false, text: "2 per second" }, 1)).toBe("Price unknown");
	expect(priceText(undefined, 1)).toBe("Price unknown");
});
