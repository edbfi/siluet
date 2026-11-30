// One derived row's Queue row for one operation, or the first static Queue condition it fails.
// The queue projections and the verified options share it; it imports no deriver at runtime, so
// the deriver's own imports stay acyclic.

import { slotPlaceholder } from "../../src/lib/shared/image-studio/file-edit";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	customSizeClass,
	optionClass,
	qualifiedClasses,
	unqualifiedClass,
	videoQualifiedClasses,
} from "../../src/lib/shared/media-catalog/eligibility";
import { offeredFormats } from "../../src/lib/shared/media-catalog/formats";
import type {
	QueueField,
	QueueKey,
	QueueOperation,
	QueuePrice,
	QueueReferences,
	QueueRow,
} from "../../src/lib/shared/media-catalog/queue-row";
import { reviewedRules } from "../../src/lib/shared/media-catalog/rules";
import { type Schema, validateBody } from "../../src/lib/shared/media-catalog/schema";
import { videoDispositions } from "../../src/lib/shared/media-catalog/video-rules";
import type { OfferedCells } from "../../src/lib/shared/video-studio/cells";
import { type FrameRecords, frameFields } from "../../src/lib/shared/video-studio/frames";
import { videoPromptBytes } from "../../src/lib/shared/video-studio/prompt-limit";
import { formDims, type PriceForm, priceFormFor } from "../pricing/providers/poyo/forms";
import { unpricedFor } from "../pricing/providers/poyo/unpriced";
import type { DerivedOption, DerivedRow } from "./derive";
import { excludedOn, narrowedDomain, offeredDomain } from "./domains";
import { firstHold, holds, saveSeconds, videoCells, videoClass } from "./holds";
import { sha256 } from "./project";
import catalog from "./sources/poyo-ec73207.json";
import openapi from "./sources/poyo-openapi-2026-11-26.json";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Siluet's prompt envelope where neither schema nor page states a limit (spec). */
export const imagePromptEnvelope = 5000;
const route = "POST /api/generate/submit";
const isSchema = (value: unknown): value is Schema =>
	!!value && typeof value === "object" && !Array.isArray(value);
const entries = new Map(catalog.entries.map((entry) => [entry.model_id, entry]));
const apiSchemas = openapi.schemas as Record<string, Schema>;

/**
 * A Queue row as the deriver builds it and its contract digest binds: the shipped row, plus the
 * schema digests the server's projection records and the order quote the deriver checked.
 */
export type BuiltQueueRow = Omit<QueueRow, "references"> & {
	readonly references?: Omit<QueueReferences, "order"> & {
		readonly order: { readonly promised: true; readonly quote: string } | { readonly caveat: true };
	};
	readonly schemas: { readonly catalog: string; readonly rest: string | null };
};

/** The row the browser and the server read: without the fields only the deriver reads. */
export function shippedRow({ schemas: _schemas, references, ...row }: BuiltQueueRow): QueueRow {
	if (!references) return row;
	const order = "promised" in references.order ? { promised: true as const } : references.order;
	return { ...row, references: { ...references, order } };
}

/** The schemas behind a row, by the SHA-256 the row records. */
export function rowSchemas(row: DerivedRow) {
	const entry = entries.get(row.model);
	if (!entry || !row.catalog) throw new Error(`${row.model} has no pinned catalog schema.`);
	return {
		catalog: { schema: entry.input_schema as Schema, sha256: row.catalog },
		rest: row.rest ? { schema: apiSchemas[row.rest], sha256: row.rest } : null,
	};
}

/** The prompt's shortest documented length in either schema, at least one code point. */
function promptMinLength(schemas: ReturnType<typeof rowSchemas>) {
	const lengths = [schemas.catalog.schema, schemas.rest?.schema].map((schema) => {
		const properties = schema && isSchema(schema.properties) ? schema.properties : {};
		const prompt = Object.hasOwn(properties, "prompt") ? properties.prompt : undefined;
		return isSchema(prompt) && typeof prompt.minLength === "number" ? prompt.minLength : 1;
	});
	return Math.max(1, ...lengths);
}

/** Whether no schema requires the prompt, so an empty one is omitted (background removal). */
function promptOptional(schemas: ReturnType<typeof rowSchemas>) {
	return [schemas.catalog.schema, schemas.rest?.schema].every(
		(schema) => !schema || !Array.isArray(schema.required) || !schema.required.includes("prompt"),
	);
}

/**
 * Whether the request leaves a field out when the creator leaves it empty: `seed` ("Omit to use a
 * random seed"), and each field a reviewed rule marks optional on this operation.
 */
const optionalOn = (option: DerivedOption, operation: QueueOperation) =>
	option.field === "seed" || !!option.optional?.includes(operation);

/** One sent option as a composer field, a fixed value, or why it cannot be offered. */
function field(
	row: DerivedRow,
	option: DerivedOption,
	operation: QueueOperation,
): QueueField | { fixed: Json } | string {
	const resolved = option.default.state === "resolved" ? option.default.value : undefined;
	const optional = optionalOn(option, operation);
	const omitted = optional && option.omitted ? { omitted: option.omitted } : {};
	// Free text other than the prompt is optional and left out when empty; a silent page keeps the
	// video envelope (question 10).
	if (option.kind === "free-text")
		return {
			wire: option.field,
			kind: "free-text",
			maxBytes:
				option.domain.maxLength === undefined ? videoPromptBytes : 4 * option.domain.maxLength,
			optional: true,
		};
	if (option.kind === "boolean") {
		// A boolean narrowed to one documented value is sent as that value, never offered.
		const values = narrowedDomain(row, option, operation).values ?? [];
		if (values.length === 1) return { fixed: values[0] as Json };
		return {
			wire: option.field,
			kind: "boolean",
			preselect: typeof resolved === "boolean" ? resolved : false,
		};
	}
	// A construct-less rule's listed values project as an enum of those values.
	const offered = offeredDomain(row, option, operation);
	if (option.kind === "integer" && !offered.values) {
		const { minimum, maximum } = offered;
		return {
			wire: option.field,
			kind: "integer",
			...(minimum !== undefined && { min: minimum }),
			...(maximum !== undefined && { max: maximum }),
			// An optional integer is never sent empty, and starts empty.
			...(optional
				? { optional: true as const, ...omitted }
				: { preselect: (resolved ?? minimum ?? null) as Json }),
		};
	}
	let values = (offered.values ?? []) as Json[];
	// A video frame field offers one value per case-only alias (`1080P` is `1080p`), as its cells
	// count it; the first spelling is sent.
	if (row.media === "video" && (frameFields as readonly string[]).includes(option.field))
		values = values.filter(
			(value, index) =>
				values.findIndex((other) => String(other).toLowerCase() === String(value).toLowerCase()) ===
				index,
		);
	// A reviewed preselect names a documented value; otherwise the effective default, else the first.
	const start = option.preselect ?? resolved;
	let preselect = values.includes(start as Json) ? (start as Json) : values[0];
	if (option.field === "output_format") {
		const formats = offeredFormats({
			values: values as string[],
			...(typeof resolved === "string" && { default: resolved }),
		});
		if (formats.state !== "offered") return "Gallery saves none of its output formats";
		values = [...formats.values];
		preselect = formats.preselected;
	}
	if (!values.length) return `it offers no ${option.field} value Siluet can send`;
	const tier = option.billedTier ? { billedTier: option.billedTier } : {};
	// A documented custom range within Gallery's limit is offered once its class is qualified; one
	// that crosses the limit stays one envelope item, and an undocumented one is never offered.
	const range = option.custom;
	if (
		range?.range &&
		range.state === "pending" &&
		!range.envelope &&
		qualifiedClasses().includes(customSizeClass)
	)
		Object.assign(tier, { custom: range.range });
	// An optional enum starts on "Model default" and is left out until the creator picks a value.
	if (optional)
		return { wire: option.field, kind: "enum", values, optional: true, ...omitted, ...tier };
	return { wire: option.field, kind: "enum", values, preselect, ...tier };
}

/**
 * The offered cell a video composer starts on: the one matching most of the fields' preselects,
 * in the cells' own order on a tie.
 */
function startingCell(cells: OfferedCells, fields: readonly QueueField[]) {
	const score = (cell: OfferedCells["offered"][number]) =>
		cells.fields.filter(
			(name) => fields.find((item) => item.wire === name)?.preselect === cell[name],
		).length;
	return cells.offered.reduce((best, cell) => (score(cell) > score(best) ? cell : best));
}

/** A video row's Save limit: the documented maximum duration and the words that state it. */
function saveLimit(row: DerivedRow, operation: QueueOperation) {
	const seconds = saveSeconds(row, operation);
	if (seconds === null) return undefined;
	const typed = reviewedRules.find(
		(rule) =>
			rule.field === "duration" &&
			rule.schemaSha256 === row.catalog &&
			(rule.models ?? [rule.model]).includes(row.model) &&
			(!rule.operations || rule.operations.includes(operation)),
	);
	const declared = (rowSchemas(row).catalog.schema.properties as Record<string, Schema>).duration;
	const quote = typed?.quote ?? (declared?.description as string | undefined) ?? "";
	return { seconds, basis: "provider" as const, quote };
}

/**
 * A table rate's binding: the request fields its form's levels read, and a per-second rate's
 * billed seconds. Each must always be sent, preselected or fixed; otherwise this returns the
 * reason, the row stays unbound and its price unknown, and `unpriced.test.ts` fails on it.
 */
export function priceBinding(
	form: PriceForm,
	fields: readonly QueueField[],
	fixed: Readonly<Record<string, Json>>,
): QueuePrice | string {
	const dims = formDims(form);
	const sent = (wire: string) =>
		Object.hasOwn(fixed, wire) || fields.some((item) => item.wire === wire && !item.optional);
	const wires = dims.map((dim) => (typeof dim === "string" ? dim : dim.tier));
	const unsent = [...wires, ...(form.seconds ? [form.seconds] : [])].find((wire) => !sent(wire));
	if (unsent) return `Its price reads ${unsent}, which the request may leave out.`;
	return { dims, ...(form.seconds && { seconds: form.seconds }) };
}

/**
 * The price binding of a row whose operation's form reads a table; shipped kinds need none. An
 * operation `unpriced.ts` still names binds none until its rate is bound.
 */
function tablePrice(
	{ model, operation }: QueueKey,
	fields: readonly QueueField[],
	fixed: Record<string, Json>,
) {
	if (unpricedFor(model, operation)) return undefined;
	const form = priceFormFor(model, operation);
	if (form?.kind !== "per-request-table" && form?.kind !== "per-second-table") return undefined;
	const binding = priceBinding(form, fields, fixed);
	return typeof binding === "string" ? undefined : binding;
}

/**
 * The Queue row for one operation of a derived row, or the first static condition it fails. The
 * operation's own output evidence decides it, never another operation's. D4 is not checked here:
 * the projection admits only queueing states.
 */
export function queueRow(
	row: DerivedRow,
	operation: QueueOperation = "text-to-image",
	records?: FrameRecords,
): BuiltQueueRow | string {
	if (!row.operations.includes(operation)) return `no ${operation} operation`;
	if (row.pending.length) return row.pending[0];
	const own = row.operationPending?.[operation];
	if (own?.length) return own[0];
	// A frame or Save hold comes before the output reason and any class refusal.
	const hold = firstHold(holds(row, operation, records));
	if (hold) return hold;
	const output = row.outputPending?.[operation];
	if (output) return output;
	const count = row.counts?.[operation];
	if (count === undefined) return "no evidence of one output";
	// Text-to-image and text-to-video send no references; any other operation sends its own.
	const text = operation === "text-to-image" || operation === "text-to-video";
	const references = text ? undefined : row.references;
	if (!text && !references) return "no reference input";
	// A second-role input, where a reviewed role note binds it, follows the references (G6b).
	const guides = operation === "reference-image-edit" ? row.guides : undefined;
	const schemas = rowSchemas(row);
	const prompt = row.options.find((option) => option.field === "prompt");
	if (prompt?.kind !== "free-text") return "no prompt field";
	// An unreviewed prompt limit keeps the row Review-only, rather than queueing on the envelope.
	if (prompt.gap?.state === "pending") return prompt.gap.reason;
	// A format Siluet cannot offer refuses the row: dropping it would leave the type to Poyo.ai.
	const format = row.options.find((option) => option.field === "output_format")?.gap;
	if (format) return format.reason;
	// Other options with a gap have no covered path and are not sent; a fixed count is no option,
	// and neither is a field a reviewed exclusion removes from this operation.
	const excluded = excludedOn(row, operation);
	// A video row also sends free text whose page is silent (question 10) under the 4,000-byte
	// envelope, once its class is qualified.
	const enveloped = (option: DerivedOption) =>
		row.media === "video" && option.kind === "free-text" && option.gap?.question === 10;
	const sent = row.options.filter(
		(option) =>
			option.field !== "prompt" &&
			option.kind !== "count" &&
			(!option.gap || enveloped(option)) &&
			!excluded.has(option.field),
	);
	const video = row.media === "video";
	const unqualified = sent
		.map((option) =>
			video
				? videoClass(option, row, operation)
				: optionClass({ ...option, domain: narrowedDomain(row, option, operation) }),
		)
		.find((name) => !(video ? videoQualifiedClasses : qualifiedClasses()).includes(name));
	if (unqualified) return unqualifiedClass(unqualified);
	const fields: QueueField[] = [];
	const fixed: Record<string, Json> = {};
	for (const option of sent) {
		const made = field(row, option, operation);
		if (typeof made === "string") return made;
		if ("fixed" in made) fixed[option.field] = made.fixed;
		else fields.push(made);
	}
	// A video row offers only its offered frame cells, and starts on one: a held default is never
	// preselected, so its frame fields are sent explicitly (decision 12).
	const cells = video ? videoCells(row, operation, records) : undefined;
	if (cells?.fields.length) {
		if (!cells.offered.length) return "no offered cell";
		const start = startingCell(cells, fields);
		for (const item of fields)
			if (cells.fields.includes(item.wire))
				Object.assign(item, { preselect: start[item.wire] as Json });
	}
	const save = video ? saveLimit(row, operation) : undefined;
	if (video && !save) return "no Save bound";
	// A video prompt: its documented code points and 4 bytes each, else the 4,000-byte envelope.
	const max = prompt.domain.maxLength ?? (video ? videoPromptBytes : imagePromptEnvelope);
	const min = promptMinLength(schemas);
	// Text-to-video always sends its prompt, which three rows require only inside `allOf`.
	const optional = !video && promptOptional(schemas);
	// The request Review starts from must validate against both schemas, with no defaults added:
	// an edit's template with its fewest and its most reference placeholders, and an optional
	// prompt both omitted and given.
	const prompts = optional ? [undefined, "A".repeat(min)] : ["A".repeat(min)];
	// With guides, each count again with none and with the most (an empty list is never sent).
	const guideCounts = guides ? [...new Set([guides.min, guides.max])] : [0];
	for (const length of references ? [references.min, references.max] : [0])
		for (const extra of guideCounts)
			for (const text of prompts) {
				const body = {
					...(text !== undefined && { prompt: text }),
					...Object.fromEntries(
						fields.filter((item) => !item.optional).map((item) => [item.wire, item.preselect]),
					),
					...fixed,
					...(length && {
						image_urls: Array.from({ length }, (_, index) => slotPlaceholder(index + 1)),
					}),
					...(extra && {
						reference_image_urls: Array.from({ length: extra }, (_, index) =>
							slotPlaceholder(length + index + 1),
						),
					}),
					...(count === 1 && { n: 1 }),
					// A closed-absent row omits the field (spec, D4); every other row sends `false`.
					...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
				};
				const errors = validateBody(schemas, body, reviewedRules, {
					model: row.model,
					operation,
					dispositions: videoDispositions,
				});
				if (errors.length) return `the preselected request does not validate: ${errors[0]}`;
			}
	const offered = new Set(fields.map((item) => item.wire));
	const formatField = fields.find((item) => item.wire === "output_format");
	const key: QueueKey = { provider: "poyo", model: row.model, route, operation };
	const expected = row.expected?.[operation];
	const price = tablePrice(key, fields, fixed);
	const contract = {
		key,
		prompt: {
			min,
			max,
			documented: prompt.domain.maxLength !== undefined,
			...(optional && { optional: true as const }),
			...(video && {
				maxBytes:
					prompt.domain.maxLength === undefined ? videoPromptBytes : 4 * prompt.domain.maxLength,
			}),
		},
		count,
		fields,
		...(Object.keys(fixed).length && { fixed }),
		combinations: (row.combinations ?? []).filter((rule) =>
			[...Object.keys(rule.when), ...Object.keys(rule.refuses)].every((name) => offered.has(name)),
		),
		...(references && { references }),
		...(guides && { guides }),
		d4: row.d4,
		formats: formatField ? (formatField.values as string[]) : null,
		...(expected && { expected }),
		// The feed keys rates by model; an edit needs an exact operation match (spec, "Pricing").
		rateKey: text ? row.model : null,
		basis: row.basis as string,
		...(price && { price }),
		schemas: { catalog: schemas.catalog.sha256, rest: schemas.rest?.sha256 ?? null },
		...(video ? { save, ...(cells?.fields.length && { cells }) } : { gallery: true as const }),
	};
	return { ...contract, contract: sha256(canonicalJson(contract)) };
}
