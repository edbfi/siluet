import { expect, test } from "bun:test";
import { mediaFileName } from "./file-name";

test("download names come from the job's short ID and its saved type", () => {
	expect(mediaFileName("0123abcd-ef", "image/png")).toBe("siluet-image-0123abcd.png");
	expect(mediaFileName("0123abcd-ef", "image/jpeg")).toBe("siluet-image-0123abcd.jpg");
	expect(mediaFileName("0123abcd-ef", "image/webp")).toBe("siluet-image-0123abcd.webp");
	expect(mediaFileName("0123abcd-ef", "video/mp4")).toBe("siluet-video-0123abcd.mp4");
	expect(mediaFileName('a"b/c\\d', "image/png")).toBe("siluet-image-abcd.png");
});

test("a set member's name carries its position, and the Kling series keeps its panel suffix", () => {
	expect(mediaFileName("0123abcd-ef", "image/jpeg", 3)).toBe("siluet-image-0123abcd-3.jpg");
	expect(mediaFileName("0123abcd-ef", "image/png", 2, true)).toBe(
		"siluet-image-0123abcd-panel-2.png",
	);
});
