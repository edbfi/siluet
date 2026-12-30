import { expect, test } from "bun:test";
import { namesOf, related } from "./model-names";
import { reel, sketch } from "./models.fixture";

test("names an entry by the words its operations share, and by its operation", () => {
	const zoom = { ...reel, operation: "video.zoom-out", title: "Reel Zoom" };
	const pan = { ...reel, operation: "video.pan", title: "Reel Pan" };
	const full = [...namesOf([zoom, pan, sketch]).values()].map(({ full }) => full);
	expect(full).toEqual(["Reel (Zoom out)", "Reel (Pan)", "Sketch 1"]);
});

test("relates the models of one line at one provider", () => {
	const upscale = { ...sketch, operation: "sketch.upscale", id: "sketch-upscale" };
	expect(related(upscale, sketch)).toBe(true);
	expect(related(upscale, reel)).toBe(false);
	expect(related(upscale, { ...sketch, provider: "south" })).toBe(false);
});
