import { describe, expect, test } from "bun:test";
import { reel, reserved, sketch } from "../models.fixture";
import type { JsonSchema } from "../schema";
import { type Control, type Field, readForm, shows } from "./fields";
import { fieldAt, labelAt } from "./paths";

const formOf = (properties: Record<string, JsonSchema>, rest: JsonSchema = {}) =>
	readForm({ type: "object", ...rest, properties }, reserved);
const find = (fields: Field[], name: string) => {
	const field = fields.find((entry) => entry.name === name);
	if (!field) throw new Error(`${name} is missing`);
	return field;
};
const media = (name: string, schema: JsonSchema) => {
	const { control } = find(formOf({ [name]: schema }), name);
	return control.kind === "media" ? control.accepts : control.kind;
};
const inside = (control: Control) => {
	if (control.kind === "list") return inside(control.item.control);
	if (control.kind !== "group") throw new Error("not a group");
	return control.fields;
};

describe("reading a schema", () => {
	test("picks a control for every kind of option", () => {
		const kinds = (fields: Field[]) =>
			Object.fromEntries(fields.map((field) => [field.name, field.control.kind]));
		expect(kinds(readForm(sketch.input, reserved))).toEqual({
			n: "number",
			size: "text",
			prompt: "text",
			quality: "choice",
			image_urls: "media",
		});
		expect(kinds(readForm(reel.input, reserved))).toEqual({
			prompt: "text",
			duration: "number",
			sound: "switch",
			camera: "group",
			mask_url: "media",
			end_image_url: "media",
			start_image_url: "media",
			image_with_roles: "list",
			shots: "list",
			canvas: "forms",
			tint: "group",
			parent_task_id: "task",
			extras: "json",
			metadata: "group",
			feather: "number",
		});
	});

	test("joins listed values with free text, and one value spelled as text and number", () => {
		const fields = readForm(sketch.input, reserved);
		expect(find(fields, "size").control).toMatchObject({ suggestions: ["1:1", "16:9"] });
		expect(find(fields, "quality").control).toMatchObject({ options: ["1", "2"] });
	});

	test("offers suggested values and still takes others", () => {
		const fields = formOf({
			style: { type: "string", "x-suggestions": ["ink", "oil"] },
			steps: { type: "integer", "x-suggestions": [20, 40] },
		});
		expect(find(fields, "style").control).toMatchObject({
			kind: "text",
			suggestions: ["ink", "oil"],
		});
		expect(find(fields, "steps").control).toMatchObject({ kind: "number", suggestions: [20, 40] });
	});

	test("hides reserved fields at the top and anywhere inside metadata, but nowhere else", () => {
		const metadata = inside(find(readForm(reel.input, reserved), "metadata").control);
		expect(metadata.map((field) => field.name)).toEqual(["inner"]);
		expect(inside(find(metadata, "inner").control).map((field) => field.name)).toEqual(["seed"]);
		const actor = formOf({ actor: { type: "object", properties: { model: { type: "string" } } } });
		expect(inside(find(actor, "actor").control)).toHaveLength(1);
	});

	test("shows the options of every form, and requires only what all forms require", () => {
		const fields = readForm(
			{
				oneOf: [
					{
						required: ["mode", "text"],
						properties: { mode: { const: "a" }, text: { type: "string" } },
					},
					{ required: ["mode"], properties: { mode: { const: "b" }, seed: { type: "integer" } } },
				],
			},
			[],
		);
		expect(fields.map(({ name, required }) => [name, required])).toEqual([
			["mode", true],
			["text", false],
			["seed", false],
		]);
		expect(find(fields, "mode").control).toEqual({ kind: "choice", options: ["a", "b"] });
	});
});

test("finds media fields and their kind from the name, the format and the description", () => {
	const text = (description?: string): JsonSchema => ({ type: "string", description });
	const uri: JsonSchema = { type: "string", format: "uri" };
	expect(media("mask_url", text())).toEqual(["image"]);
	expect(media("video_cover_image_url", text())).toEqual(["image"]);
	expect(media("lastFrame", text("Address of the end frame, as a URL."))).toEqual(["image"]);
	expect(media("reference_urls", { type: "array", items: uri })).toEqual([
		"image",
		"video",
		"audio",
	]);
	expect(
		media("reference_urls", { type: "array", items: uri, description: "Reference video URLs" }),
	).toEqual(["video"]);
	expect(
		media("sources", { type: "array", items: text("Each is an image URL or a code.") }),
	).toEqual(["image"]);
	expect(media("audio_setting", text("Optional setting."))).toBe("text");
	const mode = text("What to do. `edit` needs a video URL.");
	expect(media("video_mode", { ...mode, "x-suggestions": ["edit", "extend"] })).toBe("text");
	expect(media("reference_link_urls", { type: "array", items: uri })).toBe("list");
	expect(media("prompt", text("Refer to image URLs by number."))).toBe("text");

	const [url] = inside(find(readForm(reel.input, reserved), "image_with_roles").control);
	expect(url).toMatchObject({ label: "Image", control: { kind: "media", accepts: ["image"] } });
});

test("tells the ID of an earlier task from other IDs", () => {
	const kind = (name: string, description: string) =>
		find(formOf({ [name]: { type: "string", description } }), name).control.kind;
	expect(kind("task_id", "")).toBe("task");
	expect(kind("video_id", "Original video task ID")).toBe("task");
	expect(kind("custom_id", "Button from the parent task.")).toBe("text");
});

test("names fields readably and points at the place of a problem", () => {
	const fields = readForm(reel.input, reserved);
	expect(find(fields, "start_image_url").label).toBe("Start image");
	expect(
		find(formOf({ image_urls: { type: "array", items: { type: "string" } } }), "image_urls").label,
	).toBe("Images");
	expect(find(formOf({ n: { type: "integer", title: "Pictures" } }), "n").label).toBe("Pictures");
	expect(labelAt(fields, ["shots", 1, "prompt"])).toBe("Shots 2 › Prompt");
	expect(labelAt(fields, ["unlisted"])).toBe("unlisted");
	expect(labelAt(fields, [])).toBe("");
});

test("knows which values a control cannot display", () => {
	const fields = readForm(reel.input, reserved);
	expect(shows(find(fields, "canvas"), { width: 1, height: 1 })).toBe(true);
	expect(shows(find(fields, "canvas"), 5)).toBe(true);
	expect(shows(find(fields, "canvas"), [5])).toBe(false);
	expect(shows(find(fields, "duration"), "5")).toBe(false);
	expect(shows(find(fields, "tint"), null)).toBe(false);
});

test("an index belongs to the enclosing field until the path names a field inside it", () => {
	const fields = readForm(reel.input, reserved);
	expect(fieldAt(fields, ["shots", 1])).toBe(find(fields, "shots"));
	expect(fieldAt(fields, ["shots", 1, "prompt"])?.name).toBe("prompt");
	expect(fieldAt(fields, ["canvas", "width"])?.name).toBe("width");
	expect(fieldAt(fields, ["duration", 0])).toBeUndefined();
	expect(fieldAt(fields, ["shots", 1, "missing"])).toBeUndefined();
	expect(labelAt(fields, ["shots", 1, "missing"])).toBe("Shots 2 › missing");

	const images = readForm(sketch.input, reserved);
	expect(fieldAt(images, ["image_urls", 0])).toBe(find(images, "image_urls"));
	expect(fieldAt(images, ["image_urls", 0, 0])).toBeUndefined();
	expect(labelAt(images, ["image_urls", 0])).toBe("Images 1");
});

test("metadata under an ordinary option belongs to that option", () => {
	const fields = formOf({
		actor: {
			type: "object",
			properties: {
				metadata: { type: "object", properties: { model: { type: "string" } } },
			},
		},
	});
	expect(fieldAt(fields, ["actor", "metadata", "model"])?.name).toBe("model");
});
