import { expect, test } from "bun:test";
import type { ModelSpec } from "../src/lib/core/model";
import { compare } from "./compare";

const spec = (id: string): ModelSpec => ({
	provider: "demo",
	operation: "generate",
	id,
	title: id,
	output: "image",
	input: { type: "object", properties: { prompt: { type: "string" } } },
	examples: [],
	source: { url: "https://example.com", readAt: "", hash: "" },
});
const none = { passed: [], failed: [], excluded: [] };

test("marks a model that one of two listings still has", () => {
	const listings = [new Set(["a"]), new Set<string>()];
	const { models, changes } = compare([spec("a"), spec("b")], none, { listings, complete: true });
	expect(models).toEqual([{ ...spec("a"), possiblyWithdrawn: true }]);
	expect(changes.withdrawn.map(({ id }) => id)).toEqual(["b"]);
});

test("withdraws an operation that its page dropped, and a model that was excluded", () => {
	const listings = [new Set(["a", "b"]), new Set(["a"])];
	const { provider, operation, id } = spec("b");
	const excluded = [{ key: { provider, operation, id }, spec: undefined, evidence: [] }];
	const { models, changes } = compare(
		[spec("a"), spec("b")],
		{ ...none, excluded },
		{ listings, complete: true },
	);
	expect(models).toEqual([]);
	expect(changes.withdrawn.map(({ id }) => id)).toEqual(["a", "b"]);
});

test("draws no conclusion from a build that missed a page", () => {
	const { models, changes } = compare([spec("a")], none, { listings: [], complete: false });
	expect(models).toEqual([spec("a")]);
	expect(changes.withdrawn).toEqual([]);
});
