import { expect, test } from "bun:test";
import { coverage } from "./coverage";

test("all twelve M8 keys name an evidence hold and still block D11(A)", () => {
	const result = coverage();
	const slice = "P3 · video extension";
	const keys = result.items.filter((item) => item.slice === slice && !item.option);
	expect(keys).toHaveLength(12);
	expect(keys.find(({ model }) => model === "muse-video-2")?.reason).toContain(
		"source video, price and Save",
	);
	for (const { provider, model, state, reason, route, operation } of keys) {
		expect(state).toBe("pending");
		expect(reason).toMatch(/^P3 · video extension; .+/);
		expect(
			result.tag.find(
				({ key }) =>
					key?.provider === provider &&
					key.model === model &&
					key.route === route &&
					key.operation === operation,
			)?.kind,
		).toBe("A");
	}
});
