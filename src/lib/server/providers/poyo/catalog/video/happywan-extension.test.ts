import { expect, test } from "bun:test";
import { happyWanInputs } from "../../../../../shared/media-catalog/poyo-happywan";
import type { Schema } from "../../../../../shared/media-catalog/schema";
import pinned from "../../queue-schemas.json";
import { happyWanExtensionSchemasMatch } from "./happywan-extension";

const input = {
	prompt: "Extend Video1 only after its last frame.\nThe boat sails away.",
	reference_task_type: "extend",
	reference_video_urls: ["https://media.example.org/boat.mov"],
	aspect_ratio: "adaptive",
	resolution: "1080p",
	duration: 5,
	generate_audio: false,
	output_format: "mp4",
	return_last_frame: false,
};

for (const model of ["happywan", "happywan-prime"]) {
	test(`${model} extension requires the positive duration branch`, () => {
		const { duration, ...withoutDuration } = input;
		expect(happyWanExtensionSchemasMatch(model, input)).toBe(true);
		expect(happyWanExtensionSchemasMatch(model, withoutDuration)).toBe(false);
		expect(happyWanExtensionSchemasMatch(model, { ...input, duration: -1 })).toBe(false);
	});

	test(`${model} extension checks URI items and closed input properties`, () => {
		expect(
			happyWanExtensionSchemasMatch(model, { ...input, reference_video_urls: ["boat.mov"] }),
		).toBe(false);
		expect(happyWanExtensionSchemasMatch(model, { ...input, enable_safety_checker: false })).toBe(
			false,
		);
	});
}

test("only the exact HappyWan editions and extension selector qualify", () => {
	expect(happyWanExtensionSchemasMatch("happywan-standard", input)).toBe(false);
	expect(happyWanExtensionSchemasMatch("happywan", { ...input, reference_task_type: "edit" })).toBe(
		false,
	);
});

for (const [source, hash] of Object.entries(happyWanInputs)) {
	test(`rejects ${source} schema drift even when the input still validates`, () => {
		const schemas: Record<string, Schema> = pinned.schemas;
		const original = schemas[hash];
		try {
			schemas[hash] = { ...original, description: "Changed provider documentation" };
			expect(happyWanExtensionSchemasMatch("happywan", input)).toBe(false);
		} finally {
			schemas[hash] = original;
		}
	});
}
