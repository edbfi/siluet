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
});

test("detailed prompts can be compared without building a table for unchanged text", () => {
	const scene = "A wave breaks. ".repeat(400);
	expect(changes(`${scene}Day. ${scene}`, `${scene}Night. ${scene}`)).toEqual([
		{ kind: "same", text: scene },
		{ kind: "removed", text: "Day." },
		{ kind: "added", text: "Night." },
		{ kind: "same", text: ` ${scene}` },
	]);
	expect(changes("a ".repeat(500), "b ".repeat(500))).not.toBeNull();
	expect(changes("a ".repeat(1000), "b ".repeat(1000))).toBeNull();
});
