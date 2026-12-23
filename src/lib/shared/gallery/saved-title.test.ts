import { expect, test } from "bun:test";
import { savedTitle } from "./saved-title";

test("Gallery names a saved item by its layers, its set or its type, in that order", () => {
	const png = { mime: "image/png" };
	expect(savedTitle({ ...png, layerCount: 0, members: [] })).toBe("Image decomposition");
	expect(savedTitle({ ...png, members: [] })).toBe("Image set");
	expect(savedTitle({ ...png, members: [], series: true })).toBe("Image series");
	expect(savedTitle({ mime: "video/mp4" })).toBe("Video");
	expect(savedTitle(png)).toBe("Image");
});
