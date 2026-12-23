import { expect, test } from "bun:test";
import { clearRunAgain, hasRunAgain } from "./run-again";

test.each(["image", "video"])("Continue on the %s studio and its data requests", (studio) => {
	const page = new URL(`https://studio.test/${studio}?continue=job`);
	expect(hasRunAgain(page)).toBe(studio === "image");
	const data = new URL(page);
	data.pathname += "/__data.json";
	for (const url of [page, data]) {
		clearRunAgain(url);
		expect(url.search).toBe(studio === "image" ? "" : "?continue=job");
	}
});
