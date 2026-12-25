import { describe, expect, test } from "bun:test";
import { isObject } from "#lib/core/json.ts";
import { readForm } from "./fields.ts";
import { reel, reserved, sketch } from "./models.fixture.ts";
import {
	buildRequest,
	carry,
	findReserved,
	type Path,
	place,
	replaceFiles,
	startValues,
	touched,
	type Value,
	type Values,
	withEntry,
	withLinks,
	withPath,
} from "./values.ts";

const reelFields = readForm(reel.input, reserved);
const sketchFields = readForm(sketch.input, reserved);

function leaves(value: Value, path: Path = []): [Path, Value][] {
	if (Array.isArray(value)) return value.flatMap((entry, at) => leaves(entry, [...path, at]));
	if (!isObject(value)) return [[path, value]];
	return Object.entries(value).flatMap(([name, entry]) => leaves(entry, [...path, name]));
}

describe("building a request", () => {
	test("starts with required defaults only, also inside required groups", () => {
		expect(startValues(reelFields)).toEqual({
			duration: 5,
			sound: false,
			camera: { move: "still" },
		});
		expect(startValues(sketchFields)).toEqual({});
	});

	test("returns every example unchanged, read as a whole or entered field by field", () => {
		for (const example of [...sketch.examples, ...reel.examples]) {
			expect(buildRequest(example)).toStrictEqual(example);
			let typed: Values = {};
			for (const [path, value] of leaves(example)) typed = withPath(typed, path, value) as Values;
			expect(buildRequest(typed)).toStrictEqual(example);
		}
	});

	test("leaves out what is not set and shares nothing with the draft", () => {
		const draft: Values = { shots: [{ prompt: "a" }, undefined], seed: undefined, tint: null };
		const request = buildRequest(draft);
		expect(request).toStrictEqual({ shots: [{ prompt: "a" }], tint: null });
		expect(request.shots).not.toBe(draft.shots as never);
		expect(withEntry({ a: 1, b: 2 }, "a", undefined)).toStrictEqual({ b: 2 });
	});
});

describe("files", () => {
	test("fill the plainest free slot of their kind", () => {
		const first = place(reelFields, {}, "one", "image");
		expect(first).toEqual({ start_image_url: "one" });
		const second = place(reelFields, first ?? {}, "two", "image");
		expect(second).toEqual({ start_image_url: "one", image_with_roles: [{ url: "two" }] });
		expect(place(reelFields, {}, "one", "audio")).toBeUndefined();
		const full = { image_urls: ["a", "b", "c"] };
		expect(place(sketchFields, full, "d", "image")).toBeUndefined();
	});

	test("are checked as links and can be taken out everywhere", () => {
		const values = { a: "attachment:1", list: ["attachment:1", "x"] };
		expect(JSON.stringify(withLinks(values))).not.toContain("attachment:");
		expect(replaceFiles(values, () => undefined)).toEqual({ a: undefined, list: ["x"] });
	});
});

test("carries accepted values to another model, without untouched defaults", () => {
	const values: Values = {
		...startValues(reelFields),
		prompt: "Waves",
		start_image_url: "attachment:1",
		canvas: "wide",
	};
	const chosen = touched(reelFields, values);
	expect(chosen).not.toHaveProperty("duration");
	const files = ["attachment:1"];
	const next = carry(
		chosen,
		files,
		sketchFields,
		() => true,
		() => "image",
	);
	expect(next).toEqual({
		values: { prompt: "Waves", image_urls: files },
		leftOut: ["start_image_url", "canvas"],
	});
	expect(
		carry(
			chosen,
			files,
			sketchFields,
			() => false,
			() => undefined,
		).values,
	).toEqual({});
});

test("finds reserved fields at the top and anywhere inside metadata and extra", () => {
	expect(findReserved({ prompt: "model", actor: { model: "x" } }, reserved)).toBeUndefined();
	expect(findReserved({ model: "x" }, reserved)).toBe("model");
	expect(findReserved({ metadata: { list: [{ callback_url: "x" }] } }, reserved)).toBe(
		"callback_url",
	);
	expect(findReserved({ extra: { model: "x" } }, reserved)).toBe("model");
	const extra = { type: "object", properties: { model: { type: "string" } } } as const;
	const [field] = readForm({ type: "object", properties: { extra } }, reserved);
	expect(field?.control).toEqual({ kind: "json" });
});
