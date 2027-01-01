import { expect, test } from "bun:test";
import { readForm } from "#lib/core/form/fields.ts";
import { reel, reserved, sketch } from "#lib/core/models.fixture.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { arrange } from "./arrange.ts";

test("keeps required fields and plain media above common settings and folds only a longer rest", () => {
	const { common, more } = arrange(readForm(reel.input, reserved));
	expect(common.map((field) => field.name)).toEqual([
		"prompt",
		"camera",
		"start_image_url",
		"parent_task_id",
		"duration",
		"sound",
	]);
	expect(more.map(({ name }) => name).slice(0, 2)).toEqual(["mask_url", "end_image_url"]);
	expect(arrange(readForm(sketch.input, reserved)).more).toEqual([]);
});

test("a required last frame and optional duration and sound are easy to reach", () => {
	const url = { type: "string", format: "uri" } as const;
	const { common, more } = arrange(
		readForm(
			{
				type: "object",
				required: ["last_frame_url"],
				properties: {
					zoom_ratio: { type: "number" },
					first_frame_url: url,
					last_frame_url: url,
					generate_audio: { type: "boolean" },
					frame_duration_ms: { type: "number" },
					seconds: { type: "integer" },
					seed: { type: "integer" },
					prompt: { type: "string" },
				},
			},
			[],
		),
	);
	expect(common.map(({ name }) => name)).toEqual([
		"prompt",
		"last_frame_url",
		"first_frame_url",
		"seconds",
		"generate_audio",
	]);
	expect(more.map(({ name }) => name)).toEqual(["zoom_ratio", "frame_duration_ms", "seed"]);
});

test("an option that is needed in some cases is not folded away", () => {
	const text = (description: string): JsonSchema => ({ type: "string", description });
	const { common, more } = arrange(
		readForm(
			{
				type: "object",
				properties: {
					slot: text("Slot `1` to `4`. Required when `custom` is not provided."),
					host: text("**Required** in public host mode."),
					custom: text("When provided, `slot` is required for nothing."),
					mode: text("Reference mode is required to use one image."),
					seed: text("Not required for a draft."),
				},
			},
			[],
		),
	);
	expect(common.map(({ name }) => name)).toEqual(["slot", "host"]);
	expect(more).toHaveLength(3);
});

test("keeps a list with roles in reach when it is the only way to attach a clip", () => {
	const fields = readForm(
		{
			type: "object",
			properties: {
				seed: { type: "integer" },
				negative_prompt: { type: "string" },
				zoom_ratio: { type: "number" },
				image_url: { type: "string", format: "uri" },
				video_with_roles: {
					type: "array",
					items: {
						type: "object",
						properties: {
							url: { type: "string", format: "uri" },
							role: { enum: ["reference", "source"] },
						},
					},
				},
				video_operation: { enum: ["generate", "edit", "extend"] },
			},
		},
		[],
	);
	expect(arrange(fields).common.map(({ name }) => name)).toEqual([
		"video_operation",
		"image_url",
		"video_with_roles",
	]);
});
