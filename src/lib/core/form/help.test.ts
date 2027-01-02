import { expect, test } from "bun:test";
import type { JsonSchema } from "../schema";
import { readForm } from "./fields";
import { leadOf, readableHelp } from "./help";

const text = { type: "string" } as const;
const schema: JsonSchema = {
	type: "object",
	properties: {
		image_urls: { type: "array", items: { ...text, format: "uri" } },
		size: text,
		thinkingLevel: text,
		first_frame: { ...text, format: "uri" },
		last_frame: { ...text, format: "uri" },
		metadata: {
			type: "object",
			properties: { seed: text, size: { ...text, title: "Inner size" } },
		},
		shots: {
			type: "array",
			items: { type: "object", properties: { shot_text: text } },
		},
		role: { type: "string", enum: ["first_frame", "other"] },
		sample_image: { ...text, title: "Sample" },
		sample_image_url: { ...text, title: "Sample" },
	},
};
const fields = readForm(schema, []);
const help = (text: string, ...path: (string | number)[]) => readableHelp(text, fields, path);

test("names of fields become the labels that the form shows", () => {
	expect(help("Cannot be used together with image_urls.")).toBe(
		"Cannot be used together with Images.",
	);
	expect(help("Set `size` or thinkingLevel, not `metadata.seed`.")).toBe(
		"Set Size or Thinking level, not Metadata › Seed.",
	);
	expect(help("`image_urls[0]` needs `size=2K`, or metadata.seed")).toBe(
		"Images 1 needs Size = 2K, or Metadata › Seed",
	);
	// The nearest field of that name is meant.
	expect(help("Same as `size`.", "metadata", "seed")).toBe("Same as Inner size.");
	expect(help("Each has a `shot_text`.", "shots")).toBe("Each has a Shot text.");
	expect(help("Follows `shot_text`.", "shots", 0, "shot_text")).toBe("Follows Shot text.");
	expect(help("As in `shots[0].shot_text`.")).toBe("As in Shots 1 › Shot text.");
	// Values between them do not make them values.
	expect(help("Fixed at `1`, and `image_urls` takes `jpg` / `png`.")).toBe(
		"Fixed at 1, and Images takes jpg / png.",
	);
});

test("what may be anything but a field of the form stays as it is", () => {
	for (const text of [
		"The size and the role of each image.",
		"Not sent: image_url, metadata.parameters.seed and Image_urls.",
		"See https://example.com/image_urls and @image_urls.",
		"Two fields share the label of sample_image_url.",
		'For example { "image_urls": ["a"] }, and size[0].size.',
	])
		expect(help(text)).toBe(text);
	// A value of another option, or one in a list with names that are no fields.
	expect(help("Use `first_frame`.")).toBe("Use first_frame.");
	expect(help("With `role` set to `last_frame`.")).toBe("With Role set to last_frame.");
	expect(help("Protected: `size`, `model` or `input`.")).toBe("Protected: size, model or input.");
	expect(help("Roles: `last_frame`, `middle_frame` or `size`.")).toBe(
		"Roles: last_frame, middle_frame or size.",
	);
});

test("marks of Markdown do not show", () => {
	expect(help("**Required** for `4K`, see [Voices](/docs#voices).")).toBe(
		"Required for 4K, see Voices.",
	);
});

test("the same field in two forms still has one label", () => {
	const scene: JsonSchema = {
		oneOf: [
			{ type: "object", properties: { prompt: text, role: text } },
			{ type: "object", properties: { prompt: text, seed: text } },
		],
	};
	const fields = readForm({ properties: { scene } }, []);
	expect(readableHelp("Use scene.prompt.", fields, [])).toBe("Use Scene › Prompt.");
});

test("keeps a path as written if a label inside a list is ambiguous", () => {
	const fields = readForm(
		{
			properties: {
				shots: {
					type: "array",
					items: { properties: { mask_url: text, mask: text, seed: text } },
				},
			},
		},
		[],
	);
	expect(readableHelp("Use shots[0].mask_url with shots[0].seed.", fields, [])).toBe(
		"Use shots[0].mask_url with Shots 1 › Seed.",
	);
});

test("a long text leads with its first sentence", () => {
	const rest = "It goes on for a good while after that, with details that few people need at once.";
	expect(leadOf("Short. And whole.")).toBe("Short. And whole.");
	expect(leadOf(`The length of the clip, e.g. 5 or 7.5 seconds. ${rest} ${rest}`)).toBe(
		"The length of the clip, e.g. 5 or 7.5 seconds.",
	);
	expect(leadOf(`Optional. ${rest} ${rest}`)).toBe(`Optional. ${rest}`);
	expect(leadOf(`One of ${"1024x1024, ".repeat(40)}or auto.`)).toMatch(
		/^One of .{80,110}1024x1024…$/,
	);
	expect(leadOf("How sharp it is\n- 1K\n- 2K")).toBe("How sharp it is");
});
