import ledger from "../../../../docs/media-catalog.v1.json";
import {
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../../../src/lib/server/providers/poyo/catalog/overrides";
import {
	type QualifierDisposition,
	qualifierDispositions,
} from "../../../../src/lib/server/providers/poyo/catalog/qualifiers";
import {
	type ReferenceNote,
	reviewedReferenceNotes,
} from "../../../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../../../src/lib/server/providers/poyo/catalog/rules";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { frameRoleNotes } from "../../../../src/lib/shared/media-catalog/frame-role-notes";
import {
	type FrameRoleNote,
	isFrameOperation,
} from "../../../../src/lib/shared/media-catalog/frame-roles";
import type { ReviewedRule, Schema } from "../../../../src/lib/shared/media-catalog/schema";
import { sha256 } from "../../project";
import catalog from "../../sources/poyo-ecfa180.json";
import { referenceBinds } from "./references";
import { type CatalogEntry, pinned, type RowSources } from "./row-sources";

const qualifier = /\bonly\b|also supports|supports up to/i;
/**
 * Slices that have landed. A disposition still waiting for one is unresolved: the slice owned the
 * operation it qualifies and had to resolve it there.
 */
const landedSlices = new Set(["G4", "G5", "G6", "G6b", "G7", "G8", "G8b"]);

/** Each description at any depth of a schema, with its path. */
function descriptions(schema: unknown, path: string[] = []): [string, string][] {
	if (!schema || typeof schema !== "object") return [];
	const own: [string, string][] =
		!Array.isArray(schema) && typeof (schema as Schema).description === "string"
			? [[path.join("/"), (schema as Schema).description as string]]
			: [];
	return [
		...own,
		...Object.entries(schema).flatMap(([key, value]) =>
			key === "description" ? [] : descriptions(value, [...path, key]),
		),
	];
}

/**
 * Model-scoped qualifiers ("only", "also supports") in schemas that several models share, each
 * without a reviewed disposition, or whose narrowing disposition lacks a named model's exclusion.
 */
export function qualifierProblems({
	entries = catalog.entries as unknown as CatalogEntry[],
	openapi: projected = pinned,
	dispositions = qualifierDispositions,
	exclusions = reviewedFieldExclusions,
	overrides = reviewedOverrides,
	notes = reviewedReferenceNotes,
	operations = ledgerOperations(),
	rules = reviewedRules,
	roleNotes = frameRoleNotes,
}: {
	entries?: readonly CatalogEntry[];
	openapi?: Pick<RowSources, "models" | "schemas">;
	dispositions?: readonly QualifierDisposition[];
	exclusions?: readonly ReviewedFieldExclusion[];
	overrides?: readonly ReviewedOverride[];
	notes?: readonly ReferenceNote[];
	/** Each documented ID's operations, as the ledger lists them. */
	operations?: Readonly<Record<string, readonly string[]>>;
	rules?: readonly ReviewedRule[];
	roleNotes?: readonly FrameRoleNote[];
} = {}) {
	const catalogSha = new Map(
		entries.map((entry) => [entry.model_id, sha256(canonicalJson(entry.input_schema))]),
	);
	const groups = new Map<string, { sources: Set<string>; models: Set<string>; schema: Schema }>();
	const add = (source: string, digest: string, model: string, schema: Schema) => {
		const group = groups.get(digest) ?? { sources: new Set(), models: new Set(), schema };
		group.sources.add(source);
		group.models.add(model);
		groups.set(digest, group);
	};
	for (const entry of entries)
		add("catalog", catalogSha.get(entry.model_id) as string, entry.model_id, entry.input_schema);
	for (const [model, { input }] of Object.entries(projected.models))
		if (Object.hasOwn(projected.schemas, input))
			add("rest", input, model, projected.schemas[input]);
	const problems: string[] = [];
	for (const [digest, { sources, models, schema }] of groups) {
		if (models.size < 2) continue;
		const label = `${[...sources].sort().join("+")} ${digest.slice(0, 12)}`;
		for (const [path, description] of descriptions(schema)) {
			if (!qualifier.test(description)) continue;
			const found = dispositions.filter(
				(candidate) =>
					candidate.schemaSha256 === digest &&
					candidate.path === path &&
					!!candidate.quote &&
					description.includes(candidate.quote),
			);
			if (!found.length) {
				problems.push(
					`${label} ${path} (${[...models].sort().join(", ")}): ${JSON.stringify(description)}`,
				);
				continue;
			}
			// Operation-scoped dispositions must together cover every operation of each sharing model.
			if (found.some((entry) => entry.operations)) {
				const covered = new Set(found.flatMap((entry) => entry.operations ?? []));
				for (const model of [...models].sort())
					for (const operation of operations[model] ?? [])
						if (!covered.has(operation))
							problems.push(`${label} ${path}: ${model} ${operation} has no disposition`);
			}
			for (const disposition of found)
				problems.push(
					...dispositionProblems(disposition, {
						label,
						path,
						digest,
						sources,
						models,
						description,
						catalogSha,
						projected,
						exclusions,
						overrides,
						notes,
						operations,
						rules,
						roleNotes,
					}),
				);
		}
	}
	return problems.sort(byCodeUnit);
}

/** What one disposition of a qualifier is checked against. */
type DispositionContext = {
	label: string;
	path: string;
	digest: string;
	sources: Set<string>;
	models: Set<string>;
	description: string;
	catalogSha: Map<string, string>;
	projected: Pick<RowSources, "models" | "schemas">;
	exclusions: readonly { model: string; operation: string; schemaSha256: string; quote: string }[];
	overrides: readonly { model: string; operation: string; schemaSha256: string; quote: string }[];
	notes: readonly ReferenceNote[];
	operations: Readonly<Record<string, readonly string[]>>;
	rules: readonly ReviewedRule[];
	roleNotes: readonly FrameRoleNote[];
};

/** Why one disposition does not resolve its qualifier, if it does not. */
function dispositionProblems(
	disposition: QualifierDisposition,
	{
		label,
		path,
		digest,
		sources,
		models,
		description,
		catalogSha,
		projected,
		exclusions,
		overrides,
		notes,
		operations,
		rules,
		roleNotes,
	}: DispositionContext,
): string[] {
	const problems: string[] = [];
	if (disposition.applies.to === "ruled") {
		const { rules: ids, models: ruledModels, reason } = disposition.applies;
		if (!reason) problems.push(`${label} ${path}: its ruled disposition gives no reason`);
		const scope = disposition.operations;
		for (const source of [...sources].sort()) {
			const id = ids[source as "catalog" | "rest"];
			const rule = rules.find((candidate) => candidate.id === id);
			const bound = rule?.models ?? (rule ? [rule.model] : []);
			if (
				!rule ||
				rule.source !== source ||
				rule.schemaSha256 !== digest ||
				(scope && rule.operations && !scope.every((op) => rule.operations?.includes(op))) ||
				bound.length !== ruledModels.length ||
				!ruledModels.every((model) => bound.includes(model))
			)
				problems.push(
					`${label} ${path}: no ${source} rule states the clause for ${ruledModels.join(", ")}`,
				);
			else if (rule.items !== undefined && rule.field)
				problems.push(
					...itemProblems(rule, rule.items, rule.field, scope, {
						label,
						path,
						catalogSha,
						roleNotes,
					}),
				);
		}
		return problems;
	}
	if (disposition.applies.to === "slice" && landedSlices.has(disposition.applies.slice))
		problems.push(
			`${label} ${path} waits for ${disposition.applies.slice}, which has landed: resolve it`,
		);
	if (disposition.applies.to === "documented-max") {
		for (const model of disposition.applies.models) {
			const row = {
				model,
				operations: operations[model] ?? [],
				catalog: catalogSha.get(model) ?? null,
				rest: projected.models[model]?.input ?? null,
			};
			const bound = notes.some(
				(note) =>
					models.has(model) &&
					note.documentedMax !== undefined &&
					referenceBinds(note, row) &&
					note.schemaSha256 === digest &&
					description.includes(note.quote) &&
					note.quote.includes(disposition.quote),
			);
			if (!bound)
				problems.push(
					`${label} ${path}: ${model} has no reference note quoting ${JSON.stringify(disposition.quote)}`,
				);
		}
		return problems;
	}
	if (disposition.applies.to !== "narrowed") return problems;
	const scope = disposition.operations;
	for (const model of disposition.applies.models) {
		// A scoped narrowing needs the model's exclusion or override on each operation it scopes.
		const targets = scope
			? scope.filter((operation) => operations[model]?.includes(operation))
			: [undefined];
		for (const operation of targets) {
			const bound = [...exclusions, ...overrides].some(
				(exclusion) =>
					exclusion.model === model &&
					(operation === undefined || exclusion.operation === operation) &&
					models.has(model) &&
					exclusion.schemaSha256 === catalogSha.get(model) &&
					description.includes(exclusion.quote),
			);
			if (!bound)
				problems.push(
					`${label} ${path}: ${model}${operation ? ` ${operation}` : ""} has no exclusion quoting ${JSON.stringify(disposition.quote)}`,
				);
		}
	}
	return problems;
}

/**
 * Whether a rule's exact item count on a frame wire equals the slots each bound model's role note
 * types on that wire, for each frame operation the rule binds, or else its disposition scopes
 * (G8). A count that binds no frame operation is a problem.
 */
function itemProblems(
	rule: ReviewedRule,
	items: number,
	wire: string,
	scope: readonly string[] | undefined,
	{
		label,
		path,
		catalogSha,
		roleNotes,
	}: Pick<DispositionContext, "label" | "path" | "catalogSha" | "roleNotes">,
) {
	const frames = (rule.operations ?? scope ?? []).filter(isFrameOperation);
	if (!frames.length)
		return [`${label} ${path}: ${rule.id} states an item count but binds no frame operation`];
	const problems: string[] = [];
	for (const model of rule.models ?? [rule.model])
		for (const operation of frames) {
			const typed = roleNotes
				.filter(
					(note) =>
						note.model === model &&
						note.operation === operation &&
						note.schemaSha256 === catalogSha.get(model),
				)
				.flatMap((note) => note.slots)
				.filter((slot) => slot.wire === wire).length;
			if (typed !== items)
				problems.push(
					`${label} ${path}: ${model} ${operation} has ${typed} ${wire} slot${typed === 1 ? "" : "s"} in its role note, not ${items}`,
				);
		}
	return problems;
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Each documented Poyo.ai ID's operations, from the ledger. */
function ledgerOperations(): Record<string, readonly string[]> {
	return Object.fromEntries(
		ledger.providers.poyo.rows
			.filter((row) => row.contract === "documented")
			.flatMap((row) => row.ids.map((model) => [model, row.operations])),
	);
}
