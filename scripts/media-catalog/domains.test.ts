import { expect, test } from "bun:test";
import { deriveRows } from "./derive";
import { excludedOn, verifiedTiers } from "./domains";

const rows = deriveRows();
const catalogOf = (model: string) => {
	const row = rows.find((candidate) => candidate.model === model);
	if (!row?.catalog) throw new Error(`${model} has no catalog schema`);
	return row.catalog;
};

test("verifiedTiers maps Kling 4.0's 8K to 1:1 on both operations, from its size-scoped tier", () => {
	for (const operation of ["text-to-image", "reference-image-edit"])
		expect(verifiedTiers("kling-4.0-image", operation, catalogOf("kling-4.0-image"))).toEqual({
			resolution: { "8K": { size: ["1:1"] } },
		});
});

test("a tier documented without a size, or on a stale schema, verifies no cell", () => {
	for (const model of ["minimax-h3-image", "flux-3-klein"])
		expect(verifiedTiers(model, "text-to-image", catalogOf(model))).toEqual({});
	expect(verifiedTiers("kling-4.0-image", "text-to-image", "0".repeat(64))).toEqual({});
	expect(verifiedTiers("kling-4.0-image", "text-to-video", catalogOf("kling-4.0-image"))).toEqual(
		{},
	);
});

test("Kling text excludes elements only on the two reviewed schema pins", () => {
	const model = "kling-4.0-image";
	const catalog = catalogOf(model);
	const key = { model, catalog, rest: catalog };
	expect(excludedOn(key, "text-to-image").has("kling_elements")).toBeTrue();
	for (const source of ["catalog", "rest"])
		expect(
			excludedOn({ ...key, [source]: "changed" }, "text-to-image").has("kling_elements"),
		).toBeFalse();
	for (const operation of ["reference-image-edit", "sequential-image-set"])
		expect(excludedOn(key, operation).has("kling_elements")).toBeFalse();
});
