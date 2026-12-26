import { expect, test } from "bun:test";
import type { Json } from "../src/lib/core/json";
import { cleanSchema, mediaPaths } from "./schema";

function clean(raw: Json) {
	const reports: string[] = [];
	const schema = cleanSchema(raw, (path, text) => reports.push(`${path.join(".")}: ${text}`));
	return { schema, reports };
}

test("keeps the known keywords and drops the rest", () => {
	const raw = { type: ["string"], example: "a", "x-note": "b", pattern: "^a$", default: "a" };
	expect(clean(raw)).toEqual({
		schema: { type: "string", examples: ["a"], pattern: "^a$", default: "a" },
		reports: [],
	});
});

test("leaves out a whole condition when a part of it is unsafe", () => {
	const unsafe = { pattern: "(a+)+$" };
	const { schema, reports } = clean({
		not: { properties: { a: unsafe } },
		if: unsafe,
		// biome-ignore lint/suspicious/noThenProperty: JSON Schema names it so.
		then: { required: ["b"] },
		oneOf: [unsafe, { type: "string" }],
		anyOf: [{ required: ["a"] }],
	});
	expect(Object.keys(schema)).toEqual(["then", "anyOf"]);
	expect(reports).toHaveLength(3);
});

test("refuses what it cannot represent", () => {
	let deep: Json = {};
	for (let level = 0; level < 20; level++) deep = { items: deep };
	const many = Object.fromEntries(Array.from({ length: 201 }, (_, at) => [`o${at}`, {}]));
	for (const raw of [null, true, { type: "file" }, { not: true }, deep, { properties: many }])
		expect(() => clean(raw)).toThrow();
	expect(clean({ enum: Array.from({ length: 501 }, (_, at) => at) }).schema).toEqual({});
});

test("finds the options that take a file", () => {
	const text = { type: "string" } as const;
	const list = { type: "array", items: text } as const;
	const schema = {
		properties: {
			image_urls: list,
			clips: { type: "array", items: { properties: { video_url: text } } },
			audio: { type: "boolean" },
			reference_urls: list,
			callback_url: text,
			video_id: text,
		},
	} as const;
	const found = (kind: "image" | "video" | "audio" | "unclear") =>
		mediaPaths(structuredClone(schema) as never, kind).map((path) => path.join("."));
	expect(found("image")).toEqual(["image_urls"]);
	expect(found("video")).toEqual(["clips.video_url"]);
	expect(found("audio")).toEqual([]);
	expect(found("unclear")).toEqual(["reference_urls"]);
});
