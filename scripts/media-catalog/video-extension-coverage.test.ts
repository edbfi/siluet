import { expect, test } from "bun:test";
import { coverage } from "./coverage";

test("all fifteen M8 keys name an evidence hold and still block D11(A)", () => {
	const result = coverage();
	const slice = "P3 · video extension";
	const keys = result.items.filter((item) => item.slice === slice && !item.option);
	expect(keys).toHaveLength(15);
	expect(keys.filter(({ provider }) => provider === "toapis")).toHaveLength(11);
	for (const id of ["seedance-2-6", "seedance-2-6-flash"])
		expect(
			keys.find(({ provider, model }) => provider === "toapis" && model === id)?.reason,
		).toContain("adaptive output");
	const muse = keys.filter(({ model }) => model === "muse-video-2");
	expect(muse.find(({ provider }) => provider === "poyo")?.reason).toContain(
		"source video, price and Save",
	);
	expect(muse.find(({ provider }) => provider === "toapis")?.reason).toContain(
		"whether the returned clip includes the source",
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
