import { expect, test } from "bun:test";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import { createDerivedDraft } from "../../src/lib/shared/image-studio/derived";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { geminiThinking } from "../../src/lib/shared/media-catalog/gemini-thinking";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { samplingRepresentative } from "../../tests/fixtures/gemini-sampling";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const { level, budget } = geminiThinking;
const models = [
	"gemini-3-pro-image-official",
	samplingRepresentative,
	"gemini-nano-banana-2.1-official",
];
const rows = toapisQueueRows();

test("only the six Official generation and reference keys have both thinking controls", () => {
	const expected = models
		.flatMap((model) =>
			["text-to-image", "reference-image-edit"].map((operation) => [model, operation]),
		)
		.sort();
	for (const wire of [level, budget])
		expect(
			rows
				.filter((row) => row.fields.some((field) => field.wire === wire))
				.map(({ key }) => [key.model, key.operation])
				.sort(),
		).toEqual(expected);
});

for (const row of rows.filter((row) => models.includes(row.key.model))) {
	const { key } = row;
	test(`${key.model} ${key.operation} validates thinking settings in the outgoing request`, () => {
		const page = toapisAdmittedPages.find((p) => p.models.includes(key.model));
		if (!page) throw new Error("Missing Gemini page");
		const schemas = toapisSchemas(row, page);
		const draft = createDerivedDraft(row, "Clouds");
		if (row.references)
			draft.references = [{ kind: "url", url: "https://media.example.net/first.png" }];
		const request = buildToapisDerivedTemplate(row, draft);
		expect(request.body.metadata).not.toHaveProperty("thinkingConfig");
		const accepts = (members: typeof draft.options) => {
			const probe = structuredClone(request);
			probe.body.metadata = { ...probe.body.metadata, ...members };
			return validDerivedBody(key, schemas, probe);
		};
		expect(accepts({ thinkingConfig: { thinkingBudget: 0 } })).toBeTrue();
		expect(accepts({ thinkingConfig: { thinkingLevel: "HIGH" } })).toBeTrue();
		const invalid: (typeof draft.options)[string][] = [
			{},
			null,
			[],
			"HIGH",
			{ thinkingLevel: "HIGH", thinkingBudget: 0 },
			{ thinkingLevel: "high" },
			{ thinkingLevel: "AUTO" },
			{ thinkingLevel: "HIGH", includeThoughts: false },
			{ thinkingBudget: 0.1 },
			{ thinkingBudget: -1 },
			{ thinkingBudget: 24577 },
			{ thinkingBudget: "0" },
			{ thinkingBudget: true },
		];
		if (key.model === samplingRepresentative)
			invalid.push({ thinkingLevel: "LOW" }, { thinkingLevel: "MEDIUM" });
		for (const thinkingConfig of invalid) expect(accepts({ thinkingConfig })).toBeFalse();
		expect(accepts({ thinkingBudget: 1 })).toBeFalse();
		expect(accepts({ "thinkingConfig.thinkingLevel": "HIGH" })).toBeFalse();
	});
}

test("thinking controls require the reviewed domain, sources and reciprocal resets", () => {
	const page = toapisAdmittedPages.find((p) => p.models.includes(samplingRepresentative));
	if (!page) throw new Error("Missing Flash page");
	for (const other of [
		{ ...page, fields: page.fields.filter((f) => f.wire !== budget) },
		{ ...page, fields: page.fields.map((f) => (f.wire === budget ? { ...f, min: 1 } : f)) },
		{
			...page,
			fields: page.fields.map((f) =>
				f.wire === level ? { ...f, quote: { ...f.quote, line: 1 } } : f,
			),
		},
		{
			...page,
			fields: page.fields.map((f) => (f.wire === level ? { ...f, values: ["LOW", "HIGH"] } : f)),
		},
		...[level, budget].map((wire) => ({
			...page,
			combinations: page.combinations.filter((c) => !Object.hasOwn(c.when, wire)),
		})),
	])
		expect(() => toapisQueueRows([other])).toThrow(/thinking evidence/);
});
