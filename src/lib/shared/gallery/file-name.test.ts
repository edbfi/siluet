import { expect, test } from "bun:test";
import { layerFileName, mediaFileName, originalFileName } from "./file-name";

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

test("only canonical v7 jobs take the random end of the ID for download and export", () => {
	const id = "019b2760-2000-7550-9124-b279deed2026";
	expect(originalFileName(id, 1)).toBe("siluet-original-deed2026-1.bin");
	expect(layerFileName(id, "image/png", 3)).toBe("siluet-deed2026-layer-02.png");
	for (const version of ["4", "5", "8"])
		expect(mediaFileName(id.replace("-7550", `-${version}550`), "video/mp4")).toBe(
			"siluet-video-019b2760.mp4",
		);
	expect(mediaFileName(id.replace("-9124", "-7124"), "video/mp4")).toBe(
		"siluet-video-019b2760.mp4",
	);
});
