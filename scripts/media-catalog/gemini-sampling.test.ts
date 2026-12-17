import { expect, test } from "bun:test";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import { derivedWording } from "../../src/lib/shared/image-studio/catalog-review";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { queueRowFor } from "../../src/lib/shared/media-catalog/image-queue";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { samplingFields } from "../../src/lib/shared/media-catalog/toapis/gemini-sampling";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const models = [
	"gemini-2.5-flash-image-official",
	"gemini-3-pro-image-official",
	"gemini-3.1-flash-image-official",
];
const temperature = "metadata.temperature";
const topP = "metadata.topP";
const rows = toapisQueueRows();
test("only the six Gemini Official operations offer optional sampling numbers", () => {
	for (const wire of [temperature, topP]) {
		expect(
			rows
				.filter((row) =>
					row.fields.some(
						(field) => field.wire === wire && field.kind === "number" && field.optional,
					),
				)
				.map(({ key }) => [key.model, key.operation])
				.sort(),
		).toEqual(
			models
				.flatMap((model) => ["text-to-image", "reference-image-edit"].map((op) => [model, op]))
				.sort(),
		);
	}
});

for (const row of rows.filter((row) => models.includes(row.key.model))) {
	const { key } = row;
	test(`${key.model} ${key.operation} checks sampling independently in drafts, signed wording and closed bodies`, () => {
		const page = toapisAdmittedPages.find((page) => page.models.includes(key.model));
		const offer = queueRowFor(key);
		if (!page || !offer) throw new Error("Missing Gemini contract");
		const draft = createDerivedDraft(row, "Lake at dawn");
		if (row.references)
			draft.references = [{ kind: "url", url: "https://media.example.net/image.png" }];
		const schemas = toapisSchemas(row, page);
		const check = (options: Record<string, unknown>) =>
			validateDerivedDraft(row, { ...draft, options: { ...draft.options, ...options } });
		const base = buildToapisDerivedTemplate(row, draft);
		expect(draft.options).not.toHaveProperty([temperature]);
		expect(draft.options).not.toHaveProperty([topP]);
		expect(base.body.metadata).toEqual({
			...(key.model !== models[0] && { resolution: "4K", grounding: "none" }),
			imageOutputOptions: { mimeType: "image/png" },
		});
		for (const [wire, name, max] of [
			[temperature, "temperature", 2],
			[topP, "topP", 1],
		] as const) {
			for (const value of [
				"",
				"0.5",
				null,
				false,
				{},
				[],
				Number.NaN,
				Infinity,
				-0.01,
				max + 0.001,
			]) {
				expect(check({ [wire]: value }).ok).toBe(false);
				expect(
					validDerivedBody(key, schemas, {
						...base,
						body: Object.assign({}, base.body, {
							metadata: { ...base.body.metadata, [name]: value },
						}),
					}),
				).toBe(false);
			}
		}
		for (const invalid of [
			{ temperature: 1 },
			{ "metadata.top_p": 0 },
			{ metadata: { topP: 0 } },
			{ "metadata.maxOutputTokens": 1.5 },
		]) {
			expect(check(invalid).ok).toBe(false);
		}
		for (const invalid of [
			{ temperature: 1 },
			{ "metadata.topP": 1 },
			{ metadata: { top_p: 0 } },
			{ metadata: { maxOutputTokens: 1.5 } },
			{ metadata: { metadata: { topP: 0 } } },
		]) {
			expect(
				validDerivedBody(key, schemas, {
					...base,
					body: Object.assign(
						{},
						base.body,
						invalid,
						invalid.metadata && { metadata: { ...base.body.metadata, ...invalid.metadata } },
					),
				}),
			).toBe(false);
		}
		const { samePath } = derivedWording(offer, draft.options);
		expect(samePath).toContain(page.markdownSha256.slice(0, 7));
		expect(samePath).toContain("recording-provider fixtures");
		expect(samePath).toContain(models[2]);
		const representative = key.model === models[2] && key.operation === "text-to-image";
		expect(samePath.includes("not tested individually")).toBe(!representative);
		for (const [t, p] of [
			[0, 0],
			[2, 1],
			[1, 0.95],
			[0.12345, 0.67891],
			[undefined, 0.5],
			[1.5, undefined],
			[undefined, undefined],
		]) {
			const checked = check({
				...(t !== undefined && { [temperature]: t }),
				...(p !== undefined && { [topP]: p }),
			});
			if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
			const request = buildToapisDerivedTemplate(row, checked.draft);
			const metadata = {
				...base.body.metadata,
				...(t !== undefined && { temperature: t }),
				...(p !== undefined && { topP: p }),
			};
			expect<unknown>(request.body).toEqual({
				...base.body,
				metadata,
			});
			expect(validDerivedBody(key, schemas, request)).toBe(true);
			if (t !== undefined || p !== undefined) {
				const stale = {
					...schemas,
					metadata: {
						...schemas.metadata,
						catalog: { ...schemas.metadata.catalog, sha256: "f".repeat(64) },
					},
				};
				expect(validDerivedBody(key, stale, request)).toBe(false);
				expect(
					validDerivedBody(
						{ ...key, operation: row.references ? "text-to-image" : "reference-image-edit" },
						schemas,
						request,
					),
				).toBe(false);
				expect(
					validDerivedBody({ ...key, operation: "sequential-image-set" }, schemas, request),
				).toBe(false);
			}
			const wording = derivedWording(offer, checked.draft.options);
			expect(wording.defaults).toEqual([
				t === undefined
					? `Temperature left out: model default ${key.model === models[1] ? "undocumented" : "1"}.`
					: `Temperature set to ${t}.`,
				p === undefined ? "Top P left out: model default 0.95." : `Top P set to ${p}.`,
			]);
		}
	});
}

test("unreviewed pages, defaults, bounds, kinds and fields cannot inherit sampling", () => {
	const page = toapisAdmittedPages.find((p) => p.models.includes(models[2]));
	if (!page) throw new Error("Missing Gemini page");
	const fields = page.fields;
	expect(() => samplingFields(page, models[2], "sequential-image-set", [...fields])).toThrow(
		/sampling/,
	);
	const source = fields.find((field) => field.wire === temperature);
	if (!source) throw new Error("Missing sampling field");
	const future = { ...source, wire: "metadata.future" };
	const extended = { ...page, fields: [...fields, future] };
	expect(
		samplingFields(page, models[2], "text-to-image", [...extended.fields]).at(-1)?.gap,
	).toEqual({ state: "pending", reason: "ToAPIs number option awaiting review" });
	for (const row of toapisQueueRows([extended]))
		expect(row.fields.some((field) => field.wire === future.wire)).toBe(false);
	for (const other of [
		{ ...page, markdownSha256: "f".repeat(64) },
		{ ...page, models: ["unreviewed"] },
		...[
			{ max: 3 },
			{ quote: { ...source.quote, quote: "Example: 1" } },
			{ optional: undefined },
			{ default: 0 },
			{ kind: "integer" as const },
			{ wire: "metadata.renamed" },
		].map((change) => ({
			...page,
			fields: fields.map((f) => (f.wire === temperature ? { ...f, ...change } : f)),
		})),
	]) {
		expect(() => toapisQueueRows([other])).toThrow(/sampling/);
	}
});
