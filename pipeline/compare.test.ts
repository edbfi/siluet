import { expect, test } from "bun:test";
import type { ModelSpec } from "../src/lib/core/model";
import type { JsonSchema } from "../src/lib/core/schema";
import { changesOf, merge } from "./compare";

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
	const { models, withdrawn } = merge([spec("a"), spec("b")], none, { listings, unread: [] });
	expect(models).toEqual([{ ...spec("a"), possiblyWithdrawn: true }]);
	expect(withdrawn.map(({ id }) => id)).toEqual(["b"]);
});

test("withdraws an operation that its page dropped, and a model that was excluded", () => {
	const listings = [new Set(["a", "b"]), new Set(["a"])];
	const { provider, operation, id } = spec("b");
	const excluded = [{ key: { provider, operation, id }, spec: undefined, evidence: [] }];
	const { models, withdrawn } = merge(
		[spec("a"), spec("b")],
		{ ...none, excluded },
		{ listings, unread: [] },
	);
	expect(models).toEqual([]);
	expect(withdrawn.map(({ id }) => id)).toEqual(["a", "b"]);
});

test("draws no conclusion from a build that missed a page", () => {
	const { models, withdrawn } = merge([spec("a")], none, {
		listings: [],
		unread: ["https://example.com/a"],
	});
	expect(models).toEqual([spec("a")]);
	expect(withdrawn).toEqual([]);
});

test("names a change to what a list holds", () => {
	const holding = (items?: JsonSchema): ModelSpec => ({
		...spec("a"),
		input: {
			type: "object",
			properties: { image_urls: { type: "array", ...(items && { items }) } },
		},
	});
	const what = changesOf([holding()], [holding({ type: "string" })]).map((change) => change.what);
	expect(what).toEqual([["Changed image_urls"]]);
});

test("keeps everything when many models disappear at once", () => {
	const last = (count: number) => Array.from({ length: count }, (_, at) => spec(`m${at}`));
	const gone = { listings: [new Set<string>()], unread: [] };
	expect(merge(last(5), none, gone).models).toEqual([]);
	const { models, kept, withdrawn, notes } = merge(last(6), none, gone);
	expect([models.length, kept.length, withdrawn.length]).toEqual([6, 6, 0]);
	expect(notes).toMatchObject([
		{ about: "provider", subject: "demo", text: expect.stringContaining("6 of 6"), urgent: true },
	]);
});
