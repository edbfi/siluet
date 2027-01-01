import { describe, expect, test } from "bun:test";
import { newAttachmentId } from "#lib/core/attachment.ts";
import { readForm } from "#lib/core/form/fields.ts";
import {
	buildRequest,
	type Path,
	startValues,
	type Value,
	type Values,
	withLinks,
} from "#lib/core/form/request.ts";
import { isObject } from "#lib/core/json.ts";
import { reel, reserved, sketch } from "#lib/core/models.fixture.ts";
import { carry, place, touched, withEntry, withPath } from "./values.ts";

const reelFields = readForm(reel.input, reserved);
const sketchFields = readForm(sketch.input, reserved);

function leaves(value: Value, path: Path = []): [Path, Value][] {
	if (Array.isArray(value)) return value.flatMap((entry, at) => leaves(entry, [...path, at]));
	if (!isObject(value)) return [[path, value]];
	return Object.entries(value).flatMap(([name, entry]) => leaves(entry, [...path, name]));
}

test("returns every example unchanged, read as a whole or entered field by field", () => {
	for (const example of [...sketch.examples, ...reel.examples]) {
		expect(buildRequest(example)).toStrictEqual(example);
		let typed: Values = {};
		for (const [path, value] of leaves(example)) typed = withPath(typed, path, value) as Values;
		expect(buildRequest(typed)).toStrictEqual(example);
	}
});

test("an entry that is not set is taken out", () => {
	expect(withEntry({ a: 1, b: 2 }, "a", undefined)).toStrictEqual({ b: 2 });
});

describe("files", () => {
	test("fill the plainest free slot of their kind", () => {
		const first = place(reelFields, {}, "one", "image");
		expect(first).toEqual({ start_image_url: "one" });
		const second = place(reelFields, first ?? {}, "two", "image");
		expect(second).toEqual({ start_image_url: "one", image_with_roles: [{ url: "two" }] });
		const entries = {
			start_image_url: "one",
			image_with_roles: [{ role: "last" }, { url: "two" }],
		};
		expect(place(reelFields, entries, "three", "image")).toEqual({
			start_image_url: "one",
			image_with_roles: [{ role: "last", url: "three" }, { url: "two" }],
		});
		expect(place(reelFields, {}, "one", "audio")).toBeUndefined();
		const full = { image_urls: ["a", "b", "c"] };
		expect(place(sketchFields, full, "d", "image")).toBeUndefined();
	});

	test("are checked as links", () => {
		const id = newAttachmentId();
		const values = { prompt: "attachment: a red kite", list: [id, "x"] };
		expect(withLinks(values)).toEqual({
			prompt: "attachment: a red kite",
			list: ["https://files.invalid/attachment", "x"],
		});
	});
});

test("carries accepted values to another model, without untouched defaults", () => {
	const file = newAttachmentId();
	const values: Values = {
		...startValues(reelFields),
		prompt: "Waves",
		start_image_url: file,
		canvas: "wide",
	};
	const chosen = touched(reelFields, values);
	expect(chosen).not.toHaveProperty("duration");
	const files = [file];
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
