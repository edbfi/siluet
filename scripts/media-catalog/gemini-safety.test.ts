import { expect, test } from "bun:test";
import { optionClass } from "../../src/lib/shared/media-catalog/eligibility";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { completeSafetyFields } from "../../src/lib/shared/media-catalog/toapis/gemini-safety";
import { geminiOutputModels, samplingRepresentative } from "../../tests/fixtures/gemini-sampling";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const prefix = "metadata.safetySettings.";
// Pinned category order in the four Official generation guides. See 2.5 Flash line 146,
// 3 Pro line 190, 3.1 Flash line 189 and Nano Banana 2.1 line 146.
const categories = [
	"HATE_SPEECH",
	"DANGEROUS_CONTENT",
	"SEXUALLY_EXPLICIT",
	"HARASSMENT",
	"CIVIC_INTEGRITY",
];
const wires = categories.flatMap((name) =>
	["threshold", "method"].map((child) => `${prefix}HARM_CATEGORY_${name}.${child}`),
);

test("only eight Gemini Official keys offer ten optional safety fields under one array declaration", () => {
	const rows = toapisQueueRows().filter((row) =>
		row.fields.some((field) => field.wire.startsWith(prefix)),
	);
	expect(rows.map(({ key }) => [key.model, key.operation]).sort()).toEqual(
		geminiOutputModels
			.flatMap((model) =>
				["text-to-image", "reference-image-edit"].map((operation) => [model, operation]),
			)
			.sort(),
	);
	for (const wire of wires)
		expect(optionClass({ field: wire, kind: "enum", domain: {} })).toBe("nested object");
	for (const row of rows) {
		const page = toapisAdmittedPages.find((p) => p.models.includes(row.key.model));
		if (!page) throw new Error("Missing Gemini guide");
		expect(row.fields.filter((field) => field.wire.startsWith(prefix))).toMatchObject(
			wires.map((wire) => ({ wire, kind: "enum", optional: true })),
		);
		const fields = [...row.fields].reverse();
		expect(completeSafetyFields(fields)).toBeTrue();
		const schemas = toapisSchemas({ ...row, fields }, page);
		const properties = schemas.metadata.catalog.schema.properties as Record<string, unknown>;
		expect(Object.keys(properties).filter((name) => name.startsWith("safetySettings"))).toEqual([
			"safetySettings",
		]);
		expect(properties.safetySettings).toMatchObject({
			type: "array",
			minItems: 1,
			maxItems: 5,
			items: { type: "object" },
		});
	}
});

test("incomplete or changed category options require fresh guide evidence", () => {
	const page = toapisAdmittedPages.find((p) => p.models.includes(samplingRepresentative));
	if (!page) throw new Error("Missing Gemini guide");
	const field = page.fields.find((f) => f.wire === wires[0]);
	if (!field) throw new Error("Missing Gemini threshold");
	for (const fields of [
		page.fields.filter((f) => f !== field),
		[...page.fields, field],
		page.fields.map((f) => (f === field ? { ...f, values: ["OFF"] } : f)),
		page.fields.map((f) => (f === field ? { ...f, quote: { ...f.quote, line: 1 } } : f)),
	])
		expect(() => toapisQueueRows([{ ...page, fields }])).toThrow(/safety settings evidence/);
});
