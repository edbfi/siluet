import { expect, test } from "bun:test";
import { changes } from "./changes";

test("the comparison preserves quotes, spacing and order on both sides", () => {
	const before = 'The title "Light"  in blue.';
	const after = 'The title "Light"\nin red.';
	const diff = changes(before, after);
	expect(
		diff
			?.filter((p) => p.kind !== "removed")
			.map((p) => p.text)
			.join(""),
	).toBe(after);
	expect(
		diff
			?.filter((p) => p.kind !== "added")
			.map((p) => p.text)
			.join(""),
	).toBe(before);
	expect(changes("a ".repeat(1000), "b ".repeat(1000))).toBeNull();
});
