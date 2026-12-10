import { describe, expect, test } from "bun:test";
import { createDerivedDraft } from "../image-studio/derived";
import { imageCountFor, imagesField } from "./image-counts";
import { queueRows } from "./image-queue";
import { videoComposerRows } from "./video-queue";

// One output by default (owner decision, 2026-12-09): every count control starts at 1, or at the
// smallest count the provider's docs allow.
describe("count controls", () => {
	const offered = queueRows.filter((row) => imagesField(row));

	test("every image count starts at 1, or at a sequential set's documented minimum of 2", () => {
		expect(offered.length).toBeGreaterThan(0);
		for (const row of offered) {
			const min = imageCountFor(row.key)?.min ?? 1;
			expect([row.key, min]).toEqual([
				row.key,
				row.key.operation === "sequential-image-set" ? 2 : 1,
			]);
			expect([row.key, imagesField(row)?.preselect]).toEqual([row.key, min]);
			expect([row.key, createDerivedDraft(row).options.n]).toEqual([row.key, min]);
		}
	});

	test("ToAPIs Kling Image 4.0 offers Images 1–9 on text and edit, starting at 1", () => {
		for (const operation of ["text-to-image", "reference-image-edit"]) {
			const row = offered.find(
				({ key }) =>
					key.provider === "toapis" &&
					key.model === "kling-image-4.0" &&
					key.operation === operation,
			);
			expect(row && imagesField(row)).toEqual({
				wire: "n",
				kind: "integer",
				min: 1,
				max: 9,
				preselect: 1,
			});
		}
	});

	test("no video composer has a count control", () => {
		for (const row of videoComposerRows)
			expect(
				row.fields.filter((field) => /^(n|num_\w+|count|batch_size)$/.test(field.wire)),
			).toEqual([]);
	});
});
