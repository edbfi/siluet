import { expect, test } from "bun:test";
import { nameIn, namesOf, related } from "./model-names";
import { reel, sketch } from "./models.fixture";

test("names an entry by the words its operations share, and by its operation", () => {
	const zoom = { ...reel, operation: "video.zoom-out", title: "Reel Zoom" };
	const pan = { ...reel, operation: "video.pan", title: "Reel Pan" };
	const models = [zoom, pan, sketch];
	const full = [...namesOf(models).values()].map(({ full }) => full);
	expect(full).toEqual(["Reel (Zoom out)", "Reel (Pan)", "Sketch 1"]);
	expect(models.map((spec) => nameIn(models, spec))).toEqual(full);
});

test("tells an operation on a link from the same one on a task", () => {
	const extend = { ...reel, operation: "video.extend", title: "Reel 2 Extend" };
	const byLink = { ...reel, operation: "video.extend-url", title: "Reel 2 Extend URL" };
	const names = namesOf([extend, byLink]);
	expect([...names.values()].map(({ full }) => full)).toEqual([
		"Reel 2 (Extend)",
		"Reel 2 (Extend URL)",
	]);
});

test("relates the models of one line at one provider", () => {
	const upscale = { ...sketch, operation: "sketch.upscale", id: "sketch-upscale" };
	expect(related(upscale, sketch)).toBe(true);
	expect(related(upscale, reel)).toBe(false);
	expect(related(upscale, { ...sketch, provider: "south" })).toBe(false);
});
