import { expect, test } from "bun:test";
import {
	geminiOutputModels,
	samplingRepresentative,
	samplingRequest,
} from "../../../../../tests/fixtures/gemini-sampling";
import { createDerivedDraft, type DerivedDraft } from "../../../shared/image-studio/derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import {
	parseDerivedRequest,
	resolveDerived,
	validDerivedBody,
} from "../../services/queue/derived";
import { toapisSchemas } from "./image-contracts";

// The four G10 guides list the same categories in this order. A method is optional.
const settings: { category: string; threshold: string; method?: string }[] = [
	{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF", method: "SEVERITY" },
	{ category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
	{ category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_LOW_AND_ABOVE" },
	{
		category: "HARM_CATEGORY_HARASSMENT",
		threshold: "BLOCK_MEDIUM_AND_ABOVE",
		method: "PROBABILITY",
	},
	{ category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_ONLY_HIGH" },
];
const choices: DerivedDraft["options"] = {};
for (const { category, threshold, method } of settings.toReversed()) {
	const prefix = `metadata.safetySettings.${category}`;
	if (method) choices[`${prefix}.method`] = method;
	choices[`${prefix}.threshold`] = threshold;
}

function fixture(model: string, operation: "text-to-image" | "reference-image-edit") {
	const key = {
		provider: "toapis",
		route: "POST /v1/images/generations",
		model,
		operation,
	} as const;
	const row = queueRowFor(key);
	const schemas = toapisSchemas(key);
	if (!row || !schemas) throw new Error(model);
	const url = "https://images.example.com/cloud.png";
	const prompt = "Rain clouds";
	const draft = {
		...createDerivedDraft(row, prompt),
		...(operation === "reference-image-edit" && { references: [{ kind: "url" as const, url }] }),
	};
	const review = (options: Record<string, unknown>) =>
		parseDerivedRequest({
			operationKey: key,
			draft: { ...draft, options: { ...draft.options, ...options } },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
	return { key, row, schemas, review, draft, url, prompt };
}

for (const model of geminiOutputModels)
	test.each(["text-to-image", "reference-image-edit"] as const)(
		`${model} %s emits safetySettings in guide order only when selected`,
		(operation) => {
			const { review, url, prompt } = fixture(model, operation);
			const nano = model === "gemini-nano-banana-2.1-official";
			const expected = samplingRequest(
				model,
				nano ? {} : { temperature: 0.125, topP: 0.75 },
				{ mimeType: "image/jpeg", compressionQuality: 80 },
				model === "gemini-2.5-flash-image-official" ? undefined : "HIGH",
			);
			const instruction = nano && "Use charcoal";
			const options = {
				...expected.options,
				...(instruction && { "metadata.systemInstruction": instruction }),
			};
			const metadata = {
				...expected.wire.metadata,
				...(instruction && { systemInstruction: instruction }),
			};
			const body = {
				model,
				prompt,
				size: "1:1",
				n: 1,
				disable_nsfw: false,
				...(operation === "reference-image-edit" && { image_urls: [url] }),
				metadata,
			};
			expect<unknown>(review(options)?.request?.body).toStrictEqual(body);
			expect<unknown>(review({ ...options, ...choices })?.request?.body).toStrictEqual({
				...body,
				metadata: { ...metadata, safetySettings: settings },
			});
		},
	);

test("Gemini rejects raw settings, aliases, orphan methods and malformed wire arrays", () => {
	const { review, key, schemas } = fixture(samplingRepresentative, "text-to-image");
	const [first, second] = settings;
	const prefix = `metadata.safetySettings.${first.category}`;
	for (const change of [
		{ "metadata.safetySettings": settings },
		{ "metadata.safetySettings.UNKNOWN.threshold": "OFF" },
		{ "metadata.safety_settings": "OFF" },
		{ [`${prefix}.method`]: "SEVERITY" },
		{ [`${prefix}.threshold`]: "off" },
		{ [`${prefix}.threshold`]: "OFF", [`${prefix}.method`]: "severity" },
		{ [`${prefix}.extra`]: "OFF" },
	])
		expect(review(change)).toBeNull();

	const request = review({})?.request;
	if (request?.url !== "https://api.toapis.com/v1/images/generations") throw new Error(key.model);
	const malformed: DerivedDraft["options"][string][] = [
		null,
		first,
		[],
		[null],
		[[]],
		[{}],
		[{ category: first.category }],
		[{ threshold: first.threshold }],
		[{ ...first, category: "HATE_SPEECH" }],
		[{ ...first, threshold: "off" }],
		[{ ...first, method: null }],
		[{ ...first, method: "OTHER" }],
		[{ ...first, extra: true }],
		[first, first],
		[second, first],
		[...settings, first],
	];
	for (const safetySettings of malformed) {
		const metadata = { ...request.body.metadata, safetySettings };
		const body = Object.assign({}, request.body, { metadata });
		expect(validDerivedBody(key, schemas, { ...request, body })).toBeFalse();
	}
});

test("Gemini requires complete safety evidence even on omission", () => {
	const { key, row, draft, schemas, review } = fixture(
		samplingRepresentative,
		"reference-image-edit",
	);
	const request = review({})?.request;
	if (!request) throw new Error(key.model);
	const changed = structuredClone(schemas);
	const properties = changed.metadata.catalog.schema.properties as Record<string, unknown>;
	delete properties.safetySettings;
	expect(validDerivedBody(key, changed, request)).toBeFalse();
	const original = schemas.metadata.catalog.schema.properties as Record<string, object>;
	properties.safetySettings = { ...original.safetySettings, maxItems: 4 };
	expect(validDerivedBody(key, changed, request)).toBeFalse();
	const crossed = fixture("gemini-3-pro-image-official", "reference-image-edit").schemas;
	for (const part of ["metadata", "top"] as const)
		expect(validDerivedBody(key, { ...schemas, [part]: crossed[part] }, request)).toBeFalse();
	expect(validDerivedBody({ ...key, operation: "text-to-image" }, schemas, request)).toBeFalse();
	expect(
		validDerivedBody({ ...key, operation: "sequential-image-set" }, schemas, request),
	).toBeFalse();
	expect(
		validDerivedBody(
			{ ...key, provider: "poyo", route: "POST /api/generate/submit" },
			schemas,
			request,
		),
	).toBeFalse();
	const resolve = (changed: typeof row) =>
		resolveDerived({ key, draft }, { row: () => changed, schemas: () => schemas });
	const fields = row.fields.filter(
		({ wire }) => wire !== "metadata.safetySettings.HARM_CATEGORY_CIVIC_INTEGRITY.method",
	);
	expect(resolve({ ...row, fields })).toBeNull();
	expect(resolve({ ...row, page: undefined })).toBeNull();
	const reversed = { ...row, fields: row.fields.toReversed() };
	expect(
		resolveDerived(
			{ key, draft: { ...draft, options: { ...draft.options, ...choices } } },
			{ row: () => reversed, schemas: () => schemas },
		)?.request.body,
	).toMatchObject({ metadata: { safetySettings: settings } });
});
