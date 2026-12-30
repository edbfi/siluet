import { expect, test } from "bun:test";
import { readForm } from "#lib/core/form/fields.ts";
import { reel, reserved, sketch } from "#lib/core/models.fixture.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { arrange } from "./arrange.ts";

test("puts the prompt, plain media and common options first and folds only a longer rest", () => {
	const { common, more } = arrange(readForm(reel.input, reserved));
	expect(common.map((field) => field.name)).toEqual([
		"prompt",
		"start_image_url",
		"mask_url",
		"end_image_url",
		"parent_task_id",
		"sound",
		"camera",
		"duration",
	]);
	expect(more).toHaveLength(7);
	expect(arrange(readForm(sketch.input, reserved)).more).toEqual([]);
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
