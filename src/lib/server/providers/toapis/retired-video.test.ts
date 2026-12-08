import { expect, test } from "bun:test";
import { retiredVideoPages } from "./retired-video";
import inventory from "./video-rows-inventory.json";

test("each retired page quotes the digest the G11a inventory pins for its IDs", () => {
	for (const page of retiredVideoPages)
		for (const model of page.models) {
			const pin = inventory.text.find((entry) => entry.model === model);
			expect(pin).toMatchObject({
				source: page.url,
				sha256: page.markdownSha256,
				disposition: "unsupported",
			});
		}
	expect(
		inventory.text
			.filter(({ disposition }) => disposition === "unsupported")
			.map(({ model }) => model),
	).toEqual(retiredVideoPages.flatMap(({ models }) => models));
});
