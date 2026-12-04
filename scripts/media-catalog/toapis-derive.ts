// bun run catalog:derive, ToAPIs half (G10a): ToAPIs publishes no schema, so its rows come from
// page descriptors, never from derive.ts. It writes the browser's picker projection of ToAPIs'
// text-to-image IDs from the ledger and each page's key verdicts, in the compact format of
// projection-tables.ts, and gives coverage each admitted page's typed rows.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { createDerivedDraft } from "../../src/lib/shared/image-studio/derived";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { largestOffered, tierField } from "../../src/lib/shared/media-catalog/largest-output";
import type { ReviewOnlyRow } from "../../src/lib/shared/media-catalog/picker";
import { tabulate } from "../../src/lib/shared/media-catalog/projection-tables";
import type {
	QueueCombination,
	QueueField,
	ToapisImageRow,
	ValueMatch,
} from "../../src/lib/shared/media-catalog/queue-row";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import type { RowSchemas, Schema } from "../../src/lib/shared/media-catalog/schema";
import type {
	AdmittedPage,
	DescriptorField,
	KeyVerdict,
} from "../../src/lib/shared/media-catalog/toapis/descriptor";
import {
	toapisAdmittedPages,
	toapisPages,
} from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { seedream55Descriptor } from "../../src/lib/shared/media-catalog/toapis/seedream-5.5";
import type { DerivedOption, DerivedRow } from "./derive";

// What the slice that holds ToAPIs text-to-image admits, from the spec's slice table.
const sliceReason = "ToAPIs text-to-image is not verified yet (G10a)";

/** One plain sentence for a text-to-image verdict that keeps a row Review-only. */
function verdictReason(model: string, verdict: KeyVerdict) {
	if (verdict.state === "unknown" && verdict.question === 2)
		return "ToAPIs does not say where to check this image's status";
	if (verdict.state === "pending" && verdict.reason.startsWith("one output not stated"))
		return "ToAPIs does not document that it returns one image";
	throw new Error(`No picker reason for ToAPIs ${model} (${verdict.state}).`);
}

/**
 * Every ToAPIs text-to-image ID the picker lists, Review-only, in ledger order. Released IDs keep
 * their own entry, and a key a page shows is provider-unsupported is not listed.
 */
export function toapisPickerRows(): ReviewOnlyRow[] {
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
				return [
					{
						provider: "toapis",
						model,
						media: "image",
						operations,
						reason: held ? verdictReason(model, held) : sliceReason,
					},
				];
			}),
		);
}

/** ToAPIs' one image route, as the ledger and the registry state it. */
const route = "POST /v1/images/generations";

/** One ID's fields: those the page gives every ID or this one, with any per-ID values. */
export const fieldsOf = (page: AdmittedPage, model: string): DescriptorField[] =>
	page.fields
		.filter((field) => !field.models || field.models.includes(model))
		.map((field) =>
			field.valuesFor?.[model] ? { ...field, values: field.valuesFor[model] } : field,
		);

/** A descriptor field as coverage reads a derived option. */
function option(field: DescriptorField): DerivedOption {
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
		...(field.held && { held: { ...field.held, values: [...field.held.values], envelope: true } }),
		...(field.documented && { documentedTiers: [...field.documented.values] }),
	};
}

/**
 * Each typed ToAPIs text-to-image row, as coverage reads it: the 32 admitted IDs and released
 * Seedream 5.5, whose composer keeps its own offers until G10a-3.
 */
export function toapisRows(): DerivedRow[] {
	return [...toapisAdmittedPages, seedream55Descriptor].flatMap((page) =>
		page.models.map((model) => ({
			model,
			media: "image",
			route,
			operations: ["text-to-image"],
			category: null,
			// The page digest binds the row, as a schema digest binds a Poyo.ai row.
			catalog: page.markdownSha256,
			rest: null,
			spec: null,
			basis: null,
			d4: { d4: page.d4.state },
			pending: [],
			inputs: [],
			options: fieldsOf(page, model).map(option),
		})),
	);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Siluet's image envelope where a page documents no prompt limit (S:140), in code points. */
const promptEnvelope = 5000;
/** The free text a page types beside the prompt, which no ToAPIs row offers yet (question 6). */
const offers = (field: DescriptorField) =>
	!field.gap && (field.kind === "enum" || field.kind === "boolean" || field.kind === "integer");

/**
 * One admitted ID's composer row: its offered fields in page order, a tier field starting on its
 * largest offered tier (G16), the page's combinations on those fields, its prompt limit and count,
 * D4 state, page and Save bound. Quotes stay in the descriptor.
 */
function queueRowOf(page: AdmittedPage, model: string): ToapisImageRow {
	const own = fieldsOf(page, model);
	const prompt = own.find((field) => field.wire === "prompt") as DescriptorField;
	const fields: QueueField[] = own.filter(offers).map((field) => {
		const values = field.values?.filter((value) => !field.held?.values.includes(value));
		const range = field.custom && "range" in field.custom ? field.custom.range : undefined;
		const preselect =
			field.preselect ??
			(field.kind === "boolean"
				? (field.default ?? false)
				: values?.includes(field.default as Json)
					? field.default
					: values?.[0]);
		const optional = field.optional || (field.kind === "integer" && field.preselect === undefined);
		return {
			wire: field.wire,
			kind: field.kind as QueueField["kind"],
			...(values && { values }),
			...(!optional && preselect !== undefined && { preselect }),
			...(field.min !== undefined && { min: field.min }),
			...(field.max !== undefined && { max: field.max }),
			...(optional && { optional: true as const }),
			...(range && { custom: range }),
			...(field.customRatio && {
				ratio: {
					maxComponent: field.customRatio.maxComponent,
					maxAspect: field.customRatio.maxAspect,
				},
			}),
		} as QueueField;
	});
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
	const key = { provider: "toapis", model, route, operation: "text-to-image" } as const;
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
			max: prompt.maxLength ?? promptEnvelope,
			documented: !prompt.gap,
		},
		count: page.count,
		fields: fields.map((field) =>
			field === tier && largest !== undefined ? { ...field, preselect: largest } : field,
		),
		combinations,
		d4: { d4: page.d4.state },
		page: { url: page.url, accessed: page.accessed, sha256: page.markdownSha256 },
		saveBound:
			page.saveBound.mode === "pixels"
				? { mode: "pixels", maxPixels: page.saveBound.maxPixels }
				: page.saveBound,
	};
}

/** Every admitted ID's composer row, Review-only until G10a-2 queues it. */
export const toapisQueueRows = (): ToapisImageRow[] =>
	toapisAdmittedPages.flatMap((page) => page.models.map((model) => queueRowOf(page, model)));

/** A ToAPIs body's two closed, flat schemas: the body without `metadata`, and `metadata` itself. */
export type ToapisRowSchemas = { readonly top: RowSchemas; readonly metadata: RowSchemas };

/** A field's declaration: listed values, or a string the field's reviewed rule checks. */
function declaration(field: QueueField, quote: string): Schema {
	if (field.kind === "boolean") return { type: "boolean" };
	if (field.kind === "integer")
		return {
			type: "integer",
			...(field.min !== undefined && { minimum: field.min }),
			...(field.max !== undefined && { maximum: field.max }),
		};
	return field.custom || field.ratio
		? { type: "string", description: quote }
		: { type: "string", enum: field.values };
}

/**
 * One row's schemas: `model`, `prompt`, the D4 `false` and a pinned `n: 1` beside its top-level
 * fields, and its `metadata.*` fields apart. Both refuse any other key and any nested value.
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
	for (const field of row.fields)
		if (field.wire.startsWith("metadata."))
			metadata[field.wire.slice("metadata.".length)] = declaration(field, quote(field.wire));
		else top[field.wire] = declaration(field, quote(field.wire));
	const closed = (properties: Record<string, Schema>, required: string[]): RowSchemas => ({
		catalog: {
			schema: { type: "object", additionalProperties: false, required, properties },
			sha256: page.markdownSha256,
		},
		rest: null,
	});
	return {
		top: closed(top, ["model", "prompt", ...(row.count === 1 ? ["n"] : []), "disable_nsfw"]),
		metadata: closed(metadata, []),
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
	return `${canonicalJson(
		Object.fromEntries(
			toapisQueueRows().map((row) => [
				keyOf(row),
				sha256(canonicalJson({ row, schemas: toapisSchemas(row, pageOf(row.key.model)) })),
			]),
		),
	)}\n`;
}

/**
 * The composer rows in the compact format: ToAPIs' route shared, and each repeated field,
 * combination, D4 state, prompt, page and Save bound once in its table.
 */
export function renderToapisQueue() {
	return `${canonicalJson(
		tabulate(toapisQueueRows(), {
			shared: { key: { provider: "toapis", route } },
			tables: ["fields", "combinations", "d4", "prompt", "page", "saveBound"],
		}),
	)}\n`;
}

/** Canonical compact JSON with one final newline: media and provider shared, the rest tabled. */
export function renderToapisPicker() {
	return `${canonicalJson(
		tabulate(toapisPickerRows(), {
			shared: { media: "image", provider: "toapis" },
			tables: ["operations", "queue", "reason"],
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
