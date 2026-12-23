// bun run catalog:derive, ToAPIs half (G10a): ToAPIs publishes no schema, so its rows come from
// page descriptors, never from derive.ts. It writes the browser's picker projection of ToAPIs'
// text-to-image IDs from the ledger and each page's key verdicts, in the compact format of
// projection-tables.ts, and gives coverage each admitted page's typed rows.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { createDerivedDraft } from "../../src/lib/shared/image-studio/derived";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { geminiOutput } from "../../src/lib/shared/media-catalog/gemini-output";
import { geminiThinking } from "../../src/lib/shared/media-catalog/gemini-thinking";
import { imageCountFor } from "../../src/lib/shared/media-catalog/image-counts";
import { largestOffered, tierField } from "../../src/lib/shared/media-catalog/largest-output";
import type { ReviewOnlyRow } from "../../src/lib/shared/media-catalog/picker-row";
import { tabulate } from "../../src/lib/shared/media-catalog/projection-tables";
import { promptOptimizationWire } from "../../src/lib/shared/media-catalog/prompt-optimization";
import { tabulateQueue } from "../../src/lib/shared/media-catalog/queue-fields-projection";
import type {
	QueueCombination,
	QueueField,
	ToapisImageRow,
	ValueMatch,
} from "../../src/lib/shared/media-catalog/queue-row";
import { releasedOperations, seedreamRoutes } from "../../src/lib/shared/media-catalog/registry";
import type { RowSchemas, Schema } from "../../src/lib/shared/media-catalog/schema";
import { seedreamSearchWire } from "../../src/lib/shared/media-catalog/seedream-search";
import type {
	AdmittedPage,
	DescriptorField,
	KeyVerdict,
} from "../../src/lib/shared/media-catalog/toapis/descriptor";
import {
	toapisAdmittedPages,
	toapisPages,
} from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { checkOutputFields } from "../../src/lib/shared/media-catalog/toapis/gemini-output";
import {
	checkSafetyFields,
	geminiSafetySchema,
} from "../../src/lib/shared/media-catalog/toapis/gemini-safety";
import { samplingFields } from "../../src/lib/shared/media-catalog/toapis/gemini-sampling";
import { checkThinkingFields } from "../../src/lib/shared/media-catalog/toapis/gemini-thinking";
import { museImage2Evidence } from "../../src/lib/shared/media-catalog/toapis/muse-image";
import {
	seedreamSearchRule,
	seedreamSearchSchema,
} from "../../src/lib/shared/media-catalog/toapis/seedream-5.0";
import { seedream55Descriptor } from "../../src/lib/shared/media-catalog/toapis/seedream-5.5";
import { isHeldSeedream } from "../../src/lib/shared/media-catalog/toapis/seedream-holds";
import { nanoThinkingWire } from "../../src/lib/shared/media-catalog/toapis-nano";
import type { DerivedOption, DerivedRow } from "./derive";
import sources from "./sources/toapis-pages.json";

// A typed page remains evidence for prior jobs even while its global POST is unavailable.
const { origin, path } = seedreamRoutes.toapis;
const pageHold = (page: AdmittedPage) =>
	page.models.some(isHeldSeedream)
		? "ToAPIs no longer lists this model. Its availability is unconfirmed"
		: page.origin.quote === `**API:** POST ${origin}${path}`
			? undefined
			: `ToAPIs does not document this model at ${new URL(origin).hostname}`;

/** One plain sentence for a text-to-image verdict that keeps a row Review-only. */
function verdictReason(model: string, verdict: KeyVerdict) {
	if (verdict.state === "unknown" && verdict.question === 2)
		return "ToAPIs does not say where to check this image's status";
	if (verdict.state === "unknown" && verdict.question === "documented one output")
		return "ToAPIs does not document that it returns one image";
	if (verdict.state === "pending" && verdict.reason.startsWith("availability: "))
		return "ToAPIs no longer lists this model. Its availability is unconfirmed";
	throw new Error(`No picker reason for ToAPIs ${model} (${verdict.state}).`);
}

/**
 * Every derived ToAPIs text-to-image ID the picker lists, in ledger order. Released IDs keep
 * their own entry, and a key a page shows is provider-unsupported is not listed.
 */
export function toapisPickerRows(): ReviewOnlyRow[] {
	const queueRows = toapisQueueRows();
	const released = new Set<string>(
		releasedOperations
			.filter(({ key }) => key.provider === "toapis")
			.map(({ key }) => `${key.model} ${key.operation}`),
	);
	const verdict = (model: string, operation: string) =>
		toapisPages.find((page) => page.models.includes(model))?.verdicts?.[operation];
	return ledger.providers.toapis.rows
		.filter(
			(row) =>
				row.contract === "documented" &&
				(row.operations as readonly string[]).includes("text-to-image"),
		)
		.flatMap((row) =>
			row.ids.flatMap((model): ReviewOnlyRow[] => {
				if (released.has(`${model} text-to-image`)) return [];
				const operations = row.operations.filter(
					(operation) => verdict(model, operation)?.state !== "unsupported",
				);
				if (!operations.includes("text-to-image")) return [];
				const held = verdict(model, "text-to-image");
				const typed = toapisAdmittedPages.find((page) => page.models.includes(model));
				const queue = queueRows
					.filter((row) => row.key.model === model)
					.map((row) => row.key.operation);
				return [
					{
						provider: "toapis",
						model,
						media: "image",
						operations,
						...(queue.length && { queue }),
						reason: held
							? verdictReason(model, held)
							: ((typed && pageHold(typed)) ??
								typed?.edit?.hold ??
								"This operation is available only in Review"),
					},
				];
			}),
		);
}

/** ToAPIs' one image route, as the ledger and the registry state it. */
const route = `POST ${path}` as const;

/** One ID's fields: those the page gives every ID or this one, with any per-ID values. */
export const fieldsOf = (page: AdmittedPage, model: string): DescriptorField[] =>
	page.fields
		.filter((field) => !field.models || field.models.includes(model))
		.map((field) =>
			field.valuesFor?.[model] ? { ...field, values: field.valuesFor[model] } : field,
		);

/**
 * A page with a sequential set makes one image without its mode, and `n` alone does not enable
 * it (`countAlone`), so its text and edit keep `n` at 1; the set offers the rest (T3).
 */
const pinnedCount = (page: AdmittedPage, field: DescriptorField): DescriptorField =>
	page.sequential && field.wire === "n" && field.kind === "count" ? { ...field, max: 1 } : field;

function operationFields(
	page: AdmittedPage,
	model: string,
	operation: ToapisImageRow["key"]["operation"],
) {
	const edit = operation === "reference-image-edit" ? page.edit : undefined;
	const fields = fieldsOf(page, model)
		.filter(
			({ wire, editOnly }) =>
				(!editOnly || edit !== undefined) && !Object.hasOwn(edit?.fixed ?? {}, wire),
		)
		.map((field): DescriptorField => {
			if (
				field.wire === seedreamSearchWire &&
				model === seedreamSearchRule.model &&
				seedreamSearchRule.operations.some((allowed) => allowed === operation) &&
				page.markdownSha256 === seedreamSearchRule.schemaSha256
			)
				return {
					wire: field.wire,
					kind: "enum",
					values: ["web_search"],
					optional: true,
					quote: { line: 159, quote: seedreamSearchRule.quote },
				};
			if (edit?.directPrompt && field.wire === "metadata.prompt_extend_mode")
				return { ...field, values: ["direct"], quote: edit.directPrompt };
			if (edit?.prompt && field.wire === "prompt")
				return {
					...field,
					gap: {
						state: "unknown",
						question: 11,
						reason:
							"the prompt limit depends on language and reference count (8–10 references: 10,000 English, 4,200 other)",
					},
				};
			return field;
		});
	const checked = samplingFields(page, model, operation, fields);
	checkOutputFields(page, model, operation, checked);
	checkThinkingFields(page, model, operation, checked);
	checkSafetyFields(page, model, operation, checked);
	return checked;
}

/** A descriptor field as coverage reads a derived option. */
export function descriptorOption(field: DescriptorField): DerivedOption {
	const custom = field.custom
		? "range" in field.custom
			? { state: "pending" as const, reason: field.custom.pending, range: field.custom.range }
			: field.custom.gap
		: field.customRatio && { state: "pending" as const, reason: field.customRatio.pending };
	return {
		field: field.wire,
		kind: field.kind,
		domain: {
			...(field.values && { values: [...field.values] }),
			...(field.min !== undefined && { minimum: field.min }),
			...(field.max !== undefined && { maximum: field.max }),
			...(field.maxLength !== undefined && { maxLength: field.maxLength }),
		},
		default:
			field.default === undefined
				? { state: "unresolved", reason: "missing" }
				: { state: "resolved", value: field.default },
		...(field.gap && { gap: field.gap }),
		...(custom && { custom }),
		...(field.unlisted && {
			unlisted: { state: "unknown", question: 11, ...field.unlisted },
		}),
		...(field.held && { held: { envelope: true, ...field.held, values: [...field.held.values] } }),
		...(field.documented && { documentedTiers: [...field.documented.values] }),
	};
}

/**
 * Each typed ToAPIs image row for coverage, including pending edits and released
 * Seedream 5.5, whose composer keeps its own offers until G10a-3.
 */
export function toapisRows(): DerivedRow[] {
	const rows: DerivedRow[] = [];
	for (const page of [...toapisAdmittedPages, seedream55Descriptor]) {
		const hold = pageHold(page);
		const pending = hold ? [hold] : [];
		for (const model of page.models) {
			const root = {
				model,
				media: "image",
				route,
				category: null,
				catalog: page.markdownSha256,
				rest: null,
				spec: null,
				basis: null,
				d4: { d4: page.d4.state },
				pending,
			} as const;
			rows.push({
				...root,
				inputs: [],
				operations: ["text-to-image"],
				options: operationFields(page, model, "text-to-image").map((field) =>
					descriptorOption(pinnedCount(page, field)),
				),
			});
			const edit = page.edit;
			if (edit)
				rows.push({
					...root,
					pending: edit.hold ? [edit.hold, ...pending] : pending,
					inputs: ["image_urls"],
					operations: ["reference-image-edit"],
					options: operationFields(page, model, "reference-image-edit").map((field) =>
						descriptorOption(pinnedCount(page, field)),
					),
					references: {
						wire: "image_urls",
						min: 1,
						max: edit.max,
						documentedMax: edit.documentedMax ?? edit.max,
						order: edit.order
							? {
									promised: true,
									quote: (edit.order === true ? edit.countQuote : edit.order).quote,
								}
							: { caveat: true },
					},
				});
			// The sequential set: the text fields with the page's `n`, and 0 to 13 references.
			const sequential = "sequential" in page ? page.sequential : undefined;
			if (sequential)
				rows.push({
					...root,
					inputs: ["image_urls"],
					operations: ["sequential-image-set"],
					options: operationFields(page, model, "sequential-image-set").map(descriptorOption),
					references: {
						wire: "image_urls",
						min: 0,
						max: sequential.references,
						documentedMax: sequential.references,
						order: { caveat: true },
					},
				});
		}
	}
	return rows;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Siluet's image envelope where a page documents no character limit (S:140), in code points. */
export const imageTextEnvelope = 5000;
const offers = (field: DescriptorField) =>
	!field.gap &&
	(field.kind === "enum" ||
		field.kind === "boolean" ||
		field.kind === "integer" ||
		field.kind === "number" ||
		(field.kind === "free-text" && field.wire !== "prompt" && field.optional));

/**
 * One typed contract, including historical fixtures. Only toapisQueueRows admits new work.
 * The composer row has its offered fields in page order, a tier field starting on its
 * largest offered tier (G16), the page's combinations on those fields, its prompt limit and count,
 * D4 state, page and Save bound. Quotes stay in the descriptor.
 */
export function toapisContractRow(
	page: AdmittedPage,
	model: string,
	operation: "text-to-image" | "reference-image-edit" | "sequential-image-set" = "text-to-image",
): ToapisImageRow {
	const edit = operation === "reference-image-edit" ? page.edit : undefined;
	if (operation === "reference-image-edit" && !edit)
		throw new Error(`Missing reference limits for ${model}.`);
	// A sequential set takes the text fields, Images from 2 and the edit's file limits (T3).
	const sequential = operation === "sequential-image-set" ? page.sequential : undefined;
	if (operation === "sequential-image-set" && (!sequential || !page.edit))
		throw new Error(`Missing the sequential set for ${model}.`);
	const own = operationFields(page, model, operation);
	const prompt = own.find((field) => field.wire === "prompt") as DescriptorField;
	const fields: QueueField[] = own.filter(offers).map((field) => {
		const values = field.values?.filter((value) => !field.held?.values.includes(value));
		const range = field.custom && "range" in field.custom ? field.custom.range : undefined;
		const followsAuto = edit?.followsAuto?.wire === field.wire;
		// Use the documented follow value even when there are no local dimensions.
		const preselect = followsAuto
			? "auto"
			: (field.preselect ??
				(field.kind === "boolean"
					? (field.default ?? false)
					: values?.includes(field.default as Json)
						? field.default
						: values?.[0]));
		const optional = field.optional || (field.kind === "integer" && field.preselect === undefined);
		return {
			wire: field.wire,
			kind: field.kind as QueueField["kind"],
			...(values && { values }),
			...(!optional && preselect !== undefined && { preselect }),
			...(field.min !== undefined && { min: field.min }),
			...(field.max !== undefined && { max: field.max }),
			...(field.kind === "free-text" && { maxLength: field.maxLength ?? imageTextEnvelope }),
			...(optional && { optional: true as const }),
			...(field.kind === "number" && {
				omitted: `model default ${field.default ?? "undocumented"}`,
			}),
			...(range && { custom: range }),
			...(followsAuto && { follows: "auto" as const }),
			...(field.customRatio && {
				ratio: {
					maxComponent: field.customRatio.maxComponent,
					maxAspect: field.customRatio.maxAspect,
				},
			}),
		} as QueueField;
	});
	// An Images admission offers the page's `n` from 1 to its documented maximum, starting on 1
	// (multi-output image sets spec, T2; owner decision 2026-12-09). It must match the page.
	const key = { provider: "toapis", model, route, operation } as const;
	const images = imagesOffer(own, key, sequential);
	if (images) fields.push(images);
	const wires = new Set(fields.map((field) => field.wire));
	const combinations: QueueCombination[] = page.combinations
		.filter(({ when, refuses }) =>
			[...Object.keys(when), ...Object.keys(refuses)].every((wire) => wires.has(wire)),
		)
		.map(({ when, refuses }) => ({
			when: when as Record<string, ValueMatch>,
			refuses: refuses as Record<string, ValueMatch[]>,
		}));
	// The tier field starts on its largest offered tier that no combination refuses (G16), from
	// the start the composer makes, with any field left out by mode omitted (D15).
	const tier = tierField(fields);
	const start = createDerivedDraft({
		key,
		fields,
		combinations,
		prompt: { min: 1, max: 1, documented: true },
		count: page.count,
		d4: { d4: page.d4.state },
	}).options;
	const largest = tier && largestOffered({ fields, combinations }, start)[0]?.[tier.wire];
	return {
		key,
		prompt: {
			min: 1,
			max: prompt.maxLength ?? imageTextEnvelope,
			documented: !prompt.gap,
		},
		count: page.count,
		...(operation === "text-to-image" && page.edit?.hold && { heldEdit: page.edit.hold }),
		...(edit && {
			references: {
				wire: "image_urls" as const,
				min: 1,
				max: edit.max,
				documentedMax: edit.documentedMax ?? edit.max,
				localMax: edit.max,
				file: edit.file,
				order: edit.order ? { promised: true as const } : { caveat: true as const },
				...(edit.order && {
					hint: { template: key.model === "muse-image-2" ? "@Image{n}" : "@image_{n}", first: 1 },
				}),
				...(edit.prompt && {
					prompt: { from: edit.prompt.from, maxCodePoints: edit.prompt.maxCodePoints },
				}),
			},
			...(edit.fixed && { fixed: edit.fixed }),
		}),
		...(sequential &&
			page.edit && {
				references: {
					wire: "image_urls" as const,
					min: 0,
					max: sequential.references,
					documentedMax: sequential.references,
					localMax: sequential.references,
					file: page.edit.file,
					order: { caveat: true as const },
				},
			}),
		fields: fields.map((field) =>
			field === tier && largest !== undefined ? { ...field, preselect: largest } : field,
		),
		combinations,
		d4: { d4: page.d4.state },
		page: { accessed: page.accessed, sha256: page.markdownSha256 },
		...(page.d4.state === "declared" && page.d4.accountRegion && { accountRegion: true as const }),
		saveBound:
			page.saveBound.mode === "pixels"
				? { mode: "pixels", maxPixels: page.saveBound.maxPixels }
				: page.saveBound,
	};
}

/**
 * The Images field of an admitted ToAPIs operation, or undefined without an admission. The page's
 * typed `n` must run from 1 to exactly the admission's maximum, which starts at 1, or at 2 on a
 * sequential set bounded by `max_images` (T3). Images starts at its minimum.
 */
function imagesOffer(
	fields: readonly DescriptorField[],
	key: Parameters<typeof imageCountFor>[0],
	sequential?: AdmittedPage["sequential"],
) {
	const admission = imageCountFor(key);
	if (!admission) return undefined;
	const n = fields.find((field) => field.wire === "n" && field.kind === "count");
	const min = admission.min ?? 1;
	if (
		n?.min !== 1 ||
		n.max !== admission.max ||
		min !== (sequential ? 2 : 1) ||
		(sequential && (sequential.max !== admission.max || sequential.total !== admission.total))
	)
		throw new Error(`The ${key.model} n field differs from its Images admission.`);
	return { wire: "n", kind: "integer", min, max: admission.max, preselect: min } as QueueField;
}

/** Keep held operations in coverage, out of the composer, schemas and Queue contracts. */
export function toapisQueueRows(typed = toapisAdmittedPages): ToapisImageRow[] {
	const pages = typed.filter((page) => !pageHold(page));
	return [
		...pages.flatMap((page) => page.models.map((model) => toapisContractRow(page, model))),
		...pages.flatMap((page) =>
			page.edit?.hold
				? []
				: page.models.map((model) => toapisContractRow(page, model, "reference-image-edit")),
		),
		...pages.flatMap((page) =>
			page.sequential
				? page.models.map((model) => toapisContractRow(page, model, "sequential-image-set"))
				: [],
		),
	];
}

/** A ToAPIs body's two closed, flat schemas: the body without `metadata`, and `metadata` itself. */
export type ToapisRowSchemas = {
	readonly top: RowSchemas;
	readonly metadata: RowSchemas;
	readonly evidence?: typeof museImage2Evidence;
};

/** Nested objects and custom strings need a reviewed rule beside their declaration. */
function declaration(field: QueueField, quote: string): Schema {
	if (field.wire === seedreamSearchWire) return seedreamSearchSchema;
	if (field.wire === promptOptimizationWire || field.wire === nanoThinkingWire)
		return { type: "object", description: quote };
	if (field.kind === "boolean") return { type: "boolean" };
	if (field.kind === "free-text")
		return { type: "string", minLength: 1, maxLength: field.maxLength };
	if (field.kind === "integer" || field.kind === "number")
		return {
			type: field.kind,
			...(field.min !== undefined && { minimum: field.min }),
			...(field.max !== undefined && { maximum: field.max }),
		};
	return field.custom || field.ratio
		? { type: "string", description: quote }
		: { type: "string", enum: field.values };
}

/**
 * One row's schemas: `model`, `prompt`, the D4 `false` and a pinned `n: 1` beside its top-level
 * fields, and its `metadata.*` fields apart. Both refuse other keys. Nested values require a reviewed rule.
 */
export function toapisSchemas(row: ToapisImageRow, page: AdmittedPage): ToapisRowSchemas {
	const quote = (wire: string) =>
		page.fields.find((field) => field.wire === wire)?.quote.quote ?? "";
	const top: Record<string, Schema> = {
		model: { type: "string", enum: [row.key.model] },
		prompt: { type: "string", minLength: row.prompt.min, maxLength: row.prompt.max },
		...(row.count === 1 && { n: { type: "integer", enum: [1] } }),
		disable_nsfw: { type: "boolean", enum: [false] },
	};
	const metadata: Record<string, Schema> = {};
	if (row.references)
		top.image_urls = {
			type: "array",
			minItems: row.references.min,
			maxItems: row.references.max,
			items: { type: "string", format: "uri" },
		};
	for (const [wire, value] of Object.entries(row.fixed ?? {})) {
		const declaration = { type: typeof value, enum: [value] } as Schema;
		if (wire.startsWith("metadata.")) metadata[wire.slice(9)] = declaration;
		else top[wire] = declaration;
	}
	// A sequential set sends its mode, `auto`, and `max_images`, the fixed mapping of N: an object
	// only its reviewed rule checks (`toapis/rules.ts`); the server checks it equals `n` (T3).
	const sequential = row.key.operation === "sequential-image-set" ? page.sequential : undefined;
	if (sequential) {
		metadata.sequential_image_generation = { type: "string", enum: ["auto"] };
		metadata.sequential_image_generation_options = {
			type: "object",
			description: sequential.maxImages.quote,
		};
	}
	for (const field of row.fields)
		if (field.wire === geminiOutput.mime)
			metadata.imageOutputOptions = { type: "object", description: quote(field.wire) };
		else if (field.wire === geminiOutput.quality) continue;
		else if (field.wire === geminiThinking.level)
			metadata.thinkingConfig = { type: "object", description: quote(field.wire) };
		else if (field.wire === geminiThinking.budget) continue;
		else if (field.wire.startsWith("metadata.safetySettings."))
			metadata.safetySettings ??= geminiSafetySchema;
		else if (field.wire.startsWith("metadata."))
			metadata[field.wire.slice("metadata.".length)] = declaration(field, quote(field.wire));
		else top[field.wire] = declaration(field, quote(field.wire));
	const closed = (properties: Record<string, Schema>, required: string[]): RowSchemas => ({
		catalog: {
			schema: { type: "object", additionalProperties: false, required, properties },
			sha256: page.markdownSha256,
		},
		rest: null,
	});
	const muse = row.key.model === "muse-image-2";
	if (
		muse &&
		(sources.pages.catalog.sha256 !== museImage2Evidence.catalog ||
			ledger.providers.toapis.lifecycleMarkdownPins.imageStatus !== museImage2Evidence.imageStatus)
	)
		throw new Error("Revalidate the Muse Image 2 catalog and task status evidence.");
	return {
		...(muse && { evidence: museImage2Evidence }),
		top: closed(top, [
			"model",
			"prompt",
			...(row.count === 1 ? ["n"] : []),
			...(muse ? ["resolution", "size"] : []),
			"disable_nsfw",
			...(row.references?.min ? ["image_urls"] : []),
		]),
		metadata: closed(
			metadata,
			metadata.imageOutputOptions
				? ["imageOutputOptions"]
				: sequential
					? ["sequential_image_generation", "sequential_image_generation_options"]
					: [],
		),
	};
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const pageOf = (model: string) =>
	toapisAdmittedPages.find((page) => page.models.includes(model)) as AdmittedPage;
const keyOf = ({ key }: ToapisImageRow) => `${key.model} ${key.operation}`;

/** Canonical JSON of each row's schemas, keyed by `model operation`, for the server (server-only). */
export function renderToapisSchemas() {
	return `${canonicalJson(
		Object.fromEntries(
			toapisQueueRows().map((row) => [keyOf(row), toapisSchemas(row, pageOf(row.key.model))]),
		),
	)}\n`;
}

/**
 * Each row's contract digest: the SHA-256 of the canonical row and its schemas as the deriver
 * built them. Server-only (D9): the browser row carries none.
 */
export function renderToapisContracts() {
	const rows = toapisQueueRows();
	// Hash the full rows in the frozen object-row format ToAPIs image jobs already store.
	// Keep this independent of how the browser projection encodes its rows.
	const legacyProjection = tabulate(rows, {
		shared: { key: { provider: "toapis", route } },
		tables: ["fields", "combinations", "d4", "prompt", "page", "saveBound", "references"],
	});
	return `${canonicalJson({
		revision: sha256(`${canonicalJson(legacyProjection)}\n`),
		rows: Object.fromEntries(
			rows.map((row) => {
				const page = pageOf(row.key.model);
				const schemas = toapisSchemas(row, page);
				return [keyOf(row), sha256(canonicalJson({ row, schemas }))];
			}),
		),
	})}\n`;
}

/**
 * The composer shows the page date and the first seven digest characters. Keep the full
 * digests in the descriptors and bind them into the server's contracts.
 */
export function renderToapisQueue() {
	const rows = toapisQueueRows().map(({ page, ...row }) => ({
		...row,
		page: { ...page, sha256: page.sha256.slice(0, 7) },
	}));
	return `${canonicalJson(
		tabulateQueue(rows, {
			shared: { key: { provider: "toapis", route }, page: {} },
			tables: [
				"combinations",
				"count",
				"d4",
				"key.model",
				"key.operation",
				"prompt",
				"page.accessed",
				"page.sha256",
				"saveBound",
				"references",
			],
		}),
	)}\n`;
}

/** Canonical compact JSON with one final newline: media and provider shared, the rest tabled. */
export function renderToapisPicker() {
	return `${canonicalJson(
		tabulate(toapisPickerRows(), {
			shared: { media: "image", provider: "toapis" },
			tables: ["operations", "queue", "reason"],
			columns: true,
		}),
	)}\n`;
}

export const toapisPickerPath = new URL(
	"../../src/lib/shared/media-catalog/toapis-picker.json",
	import.meta.url,
);

export const toapisQueuePath = new URL(
	"../../src/lib/shared/media-catalog/toapis-queue.json",
	import.meta.url,
);
export const toapisSchemasPath = new URL(
	"../../src/lib/server/providers/toapis/queue-schemas.json",
	import.meta.url,
);
export const toapisContractsPath = new URL(
	"../../src/lib/server/providers/toapis/image-contracts.json",
	import.meta.url,
);

if (import.meta.main) {
	writeFileSync(toapisPickerPath, renderToapisPicker());
	writeFileSync(toapisQueuePath, renderToapisQueue());
	writeFileSync(toapisSchemasPath, renderToapisSchemas());
	writeFileSync(toapisContractsPath, renderToapisContracts());
}
