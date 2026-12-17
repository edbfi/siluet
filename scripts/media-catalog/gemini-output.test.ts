import { expect, test } from "bun:test";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { geminiOutput } from "../../src/lib/shared/media-catalog/gemini-output";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { geminiOutputModels } from "../../tests/fixtures/gemini-sampling";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const { mime, quality } = geminiOutput;
const rows = toapisQueueRows();

test("only the eight reviewed ToAPIs image operations carry the paired output fields", () => {
	const keys = geminiOutputModels
		.flatMap((model) =>
			["text-to-image", "reference-image-edit"].map((operation) => [model, operation]),
		)
		.sort();
	for (const wire of [mime, quality])
		expect(
			rows
				.filter((row) => row.fields.some((field) => field.wire === wire))
				.map(({ key }) => [key.model, key.operation])
				.sort(),
		).toEqual(keys);
});

for (const row of rows.filter((row) => row.fields.some((field) => field.wire === mime))) {
	const { key } = row;
	test(`${key.model} ${key.operation} refuses missing, malformed and incompatible output options before and after substitution`, () => {
		const page = toapisAdmittedPages.find((p) => p.models.includes(key.model));
		if (!page) throw new Error("Missing Gemini page");
		const schemas = toapisSchemas(row, page);
		const draft = createDerivedDraft(row, "Clouds");
		if (row.references)
			draft.references = [{ kind: "url", url: "https://media.example.net/first.png" }];
		const request = buildToapisDerivedTemplate(row, draft);
		expect(draft.options[mime]).toBe("image/png");
		expect(Object.hasOwn(draft.options, quality)).toBeFalse();
		expect(validDerivedBody(key, schemas, request)).toBeTrue();
		const options = { ...draft.options };
		delete options[mime];
		const metadata = { ...request.body.metadata };
		delete metadata.imageOutputOptions;
		const accepts = (members: typeof draft.options) => {
			const probe = structuredClone(request);
			probe.body.metadata = { ...metadata, ...members };
			return validDerivedBody(key, schemas, probe);
		};
		expect(accepts({})).toBeFalse();
		for (const fields of [
			{},
			{ [quality]: 0 },
			{ [mime]: "image/jpg" },
			{ [mime]: "image/gif" },
			{ [mime]: "image/png", [quality]: 73 },
			{ [mime]: "image/webp", [quality]: 0 },
			{ "metadata.imageOutputOptions": { mimeType: "image/jpeg" } },
			{ output_format: "jpeg" },
			{ mimeType: "image/jpeg" },
			{ [mime]: "image/jpeg", "metadata.compressionQuality": 12 },
		]) {
			expect(
				validateDerivedDraft(row, { ...draft, options: { ...options, ...fields } }).ok,
			).toBeFalse();
		}
		const invalid: (typeof draft.options)[string][] = [
			null,
			[],
			"image/png",
			{ mimeType: "image/jpg" },
			{ compressionQuality: 0 },
			{ mimeType: "image/png", compressionQuality: 0 },
			{ mimeType: "image/webp", compressionQuality: 33 },
			{ mimeType: "image/jpeg", quality: 42 },
			{ mimeType: "image/jpeg", compressionQuality: 73, other: true },
			...[-1, 101, 0.5, "73", false, null].map((compressionQuality) => ({
				mimeType: "image/jpeg",
				compressionQuality,
			})),
		];
		for (const value of invalid) expect(accepts({ imageOutputOptions: value })).toBeFalse();
		expect(
			accepts({ imageOutputOptions: { mimeType: "image/jpeg" }, compressionQuality: 10 }),
		).toBeFalse();
		expect(
			validDerivedBody(
				{ ...key, operation: row.references ? "text-to-image" : "reference-image-edit" },
				schemas,
				request,
			),
		).toBeFalse();
	});
}

test("a new guide, field definition or quality pairing needs fresh evidence", () => {
	const page = toapisAdmittedPages.find((p) =>
		p.models.includes("gemini-nano-banana-2.1-official"),
	);
	if (!page) throw new Error("Missing Nano page");
	for (const other of [
		{ ...page, url: `${page.url}/other` },
		{ ...page, markdownSha256: "f".repeat(64) },
		{ ...page, combinations: page.combinations.slice(1) },
		{ ...page, fields: page.fields.filter((f) => f.wire !== mime) },
		{ ...page, fields: page.fields.map((f) => (f.wire === quality ? { ...f, max: 101 } : f)) },
		{
			...page,
			fields: page.fields.map((f) =>
				f.wire === mime ? { ...f, quote: { ...f.quote, line: 1 } } : f,
			),
		},
	])
		expect(() => toapisQueueRows([other])).toThrow(/image output evidence/);
});
