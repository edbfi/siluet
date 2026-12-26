import type { ModelSpec } from "#lib/core/model.ts";
import type { JsonSchema } from "#lib/core/schema.ts";

/** Invented models with the shapes that real catalogs contain. */
function model(id: string, title: string, input: JsonSchema, more: Partial<ModelSpec> = {}) {
	return {
		provider: "north",
		operation: "generate",
		id,
		title,
		output: "image",
		input,
		examples: [],
		source: { url: "https://example.com/docs", readAt: "2026-01-02T03:04:05Z", hash: "0" },
		...more,
	} satisfies ModelSpec;
}

/** A few flat options, with a preset list beside free text. */
export const sketch = model(
	"sketch-1",
	"Sketch 1",
	{
		type: "object",
		required: ["prompt"],
		properties: {
			model: { type: "string" },
			n: { type: "integer", default: 1, minimum: 1, maximum: 4 },
			size: {
				type: "string",
				oneOf: [{ enum: ["1:1", "16:9"] }, { pattern: "^\\d+x\\d+$" }],
				default: "1:1",
			},
			prompt: { type: "string", minLength: 1 },
			quality: {
				oneOf: [
					{ type: "string", enum: ["1", "2"] },
					{ type: "number", enum: [1, 2] },
				],
			},
			image_urls: { type: "array", items: { type: "string", format: "uri" }, maxItems: 3 },
		},
	},
	{
		examples: [
			{ prompt: "A harbor", size: "640x480", quality: 2 },
			{ prompt: "A harbor", n: 2, image_urls: ["https://example.com/a.png"] },
		],
	},
);

/** Nested lists and groups, conditions, a mixed form, a task and settings that Siluet owns. */
export const reel = model(
	"reel-2",
	"Reel 2",
	{
		type: "object",
		required: ["duration", "sound", "camera"],
		allOf: [
			// biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword.
			{ if: { required: ["mask_url"] }, then: { properties: { feather: { type: "number" } } } },
			{ not: { required: ["shots", "prompt"] } },
		],
		oneOf: [{ required: ["prompt"] }, { required: ["shots"] }],
		properties: {
			prompt: { type: "string", maxLength: 2000 },
			duration: { type: "integer", default: 5, minimum: 3, maximum: 10 },
			sound: { type: "boolean", default: false },
			camera: {
				type: "object",
				required: ["move"],
				properties: {
					move: { type: "string", enum: ["still", "pan"], default: "still" },
					speed: { type: "number" },
				},
			},
			mask_url: { type: "string", format: "uri" },
			end_image_url: { type: "string", format: "uri" },
			start_image_url: { type: "string", format: "uri" },
			image_with_roles: {
				type: "array",
				maxItems: 2,
				items: {
					type: "object",
					required: ["url", "role"],
					properties: {
						url: { type: "string", description: "File URL" },
						role: { type: "string", enum: ["first", "last"] },
					},
				},
			},
			shots: {
				type: "array",
				items: {
					type: "object",
					required: ["prompt"],
					properties: { prompt: { type: "string" }, duration: { type: "integer" } },
				},
			},
			canvas: {
				oneOf: [
					{ type: "string", enum: ["wide", "tall"] },
					{
						type: "object",
						required: ["width", "height"],
						properties: { width: { type: "integer" }, height: { type: "integer" } },
					},
				],
			},
			tint: {
				anyOf: [
					{ type: "object", properties: { r: { type: "integer" }, g: { type: "integer" } } },
					{ type: "null" },
				],
			},
			parent_task_id: { type: "string" },
			extras: { type: "object" },
			metadata: {
				type: "object",
				properties: {
					callback_url: { type: "string" },
					inner: {
						type: "object",
						properties: { model: { type: "string" }, seed: { type: "integer" } },
					},
				},
			},
		},
	},
	{
		output: "video",
		examples: [
			{
				duration: 8,
				sound: true,
				camera: { move: "pan", speed: 0.5 },
				canvas: { width: 1280, height: 720 },
				tint: null,
				shots: [{ prompt: "Waves", duration: 3 }, { prompt: "Gulls" }],
				image_with_roles: [{ url: "https://example.com/a.png", role: "first" }],
				extras: { deep: [1, { two: null }] },
				metadata: { inner: { seed: 7 } },
			},
		],
	},
);

export const reserved = ["model", "callback_url"];
