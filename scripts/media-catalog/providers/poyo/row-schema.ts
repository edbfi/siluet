import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	type CatalogSide,
	d4Cell,
	type FilteringEvidence,
	type RestSide,
} from "../../../../src/lib/shared/media-catalog/filtering";
import {
	boundRules,
	type ReviewedRule,
	type Schema,
	uncovered,
} from "../../../../src/lib/shared/media-catalog/schema";
import { sha256 } from "../../project";
import type {
	CatalogEntry,
	LedgerRow,
	PageConstraints,
	RowEvidence,
	RowSources,
} from "./row-sources";
import { ownDeclaration, propertiesOf, quoted, quoteSite } from "./schema-fields";

export const d4Field = "enable_safety_checker";

function side(schema: Schema | null): RestSide {
	if (!schema) return "none";
	if (Object.hasOwn(propertiesOf(schema), d4Field)) return "declared";
	return schema.additionalProperties === false ? "closed" : "open";
}

function filtering(catalogSide: CatalogSide | null, restSide: RestSide): FilteringEvidence {
	if (catalogSide) return d4Cell(catalogSide, restSide);
	// Not in the pinned catalog: the REST input alone, until a re-pin lists the entry.
	if (restSide === "declared") return { d4: "declared" };
	if (restSide === "closed") return { d4: "closed-absent", closedBy: "api" };
	if (restSide === "open") return { d4: "open-absent" };
	return { d4: "unknown" };
}

/**
 * A rule's page constraints must stand in the page's review at the digest the rule was checked
 * against; a re-pinned page or a missing quote fails derivation until the rule is reviewed again.
 */
function pageQuoted(
	rule: ReviewedRule,
	page: { sha256: string; constraints?: PageConstraints } | undefined,
) {
	const text = rule.field === null ? undefined : page?.constraints?.[rule.model]?.[rule.field];
	if (
		!rule.page ||
		page?.sha256 !== rule.page.sha256 ||
		typeof text !== "string" ||
		!rule.page.quotes.length ||
		rule.page.quotes.some((quote) => !quote || !text.includes(quote))
	)
		throw new Error(`${rule.id} quotes page text its pinned review lacks.`);
}

/** Match both schema revisions to their rules and check the evidence before deriving fields. */
export function bindSchemas(
	row: LedgerRow,
	model: string,
	entry: CatalogEntry | undefined,
	sources: RowSources,
) {
	const {
		models,
		schemas,
		rules: allRules,
		overrides = [],
		fieldExclusions = [],
		pages = {},
	} = sources;
	const api = Object.hasOwn(models, model) ? models[model] : undefined;
	const apiSchema = api && Object.hasOwn(schemas, api.input) ? schemas[api.input] : null;
	const catalogSchema = entry ? entry.input_schema : null;
	const schemaSources = [catalogSchema, apiSchema].filter((schema): schema is Schema => !!schema);
	const catalogSha = catalogSchema && sha256(canonicalJson(catalogSchema));
	const bindings = [
		...(catalogSchema
			? [{ schema: catalogSchema, sha256: catalogSha, source: "catalog" as const }]
			: []),
		...(apiSchema && api
			? [{ schema: apiSchema, sha256: api.input, source: "rest" as const }]
			: []),
	].map((binding) => ({ ...binding, rules: allRules }));
	for (const { schema, sha256: digest, source } of bindings)
		for (const rule of allRules)
			if (rule.source === source && rule.schemaSha256 === digest) {
				quoted(rule.quote, quoteSite(schema, rule), rule.id);
				if (rule.page) pageQuoted(rule, pages[rule.page.url]);
			}
	for (const override of overrides)
		if (override.model === model && catalogSchema && override.schemaSha256 === catalogSha) {
			const name = `The ${model} ${override.field} override`;
			// A page-sourced override's words stand in that page's review, at its pinned digest.
			if (override.page) {
				const page = pages[override.page.url];
				const text = page?.overrides?.[model]?.[override.field];
				if (
					page?.sha256 !== override.page.sha256 ||
					typeof text !== "string" ||
					!override.quote ||
					!text.includes(override.quote)
				)
					throw new Error(`${name} quotes page text its pinned review lacks.`);
			} else quoted(override.quote, ownDeclaration(catalogSchema, override.field), name);
		}
	// A field exclusion that covers every operation of the row removes the option. One that covers
	// only some keeps it in the row, and `excludedOn()` filters it on those operations.
	const excluded = new Set<string>();
	for (const exclusion of fieldExclusions) {
		if (exclusion.model !== model || !catalogSchema || exclusion.schemaSha256 !== catalogSha)
			continue;
		quoted(
			exclusion.quote,
			quoteSite(catalogSchema, exclusion),
			`The ${model} ${exclusion.field} exclusion`,
		);
		if (exclusion.paired) {
			if (api?.input !== exclusion.schemaSha256 || !apiSchema) continue;
			quoted(
				exclusion.quote,
				quoteSite(apiSchema, exclusion),
				`The ${model} ${exclusion.field} OpenAPI exclusion`,
			);
		}
		const covered = fieldExclusions.filter(
			(other) =>
				other.model === model &&
				other.field === exclusion.field &&
				other.schemaSha256 === catalogSha,
		);
		if (row.operations.every((operation) => covered.some((other) => other.operation === operation)))
			excluded.add(exclusion.field);
	}
	const dispositions = sources.dispositions ?? [];
	const rules = bindings.flatMap(({ schema, ...binding }) =>
		boundRules(schema, { ...binding, model }),
	);
	// Constructs on any operation; a reviewed disposition clears a construct on its operations only.
	const uncoveredOn = (operation?: string) =>
		bindings.flatMap(({ schema, ...binding }) =>
			uncovered(schema, { ...binding, model, operation, dispositions }),
		);
	const d4 = filtering(
		catalogSchema ? (side(catalogSchema) as CatalogSide) : null,
		side(apiSchema),
	);
	const basis = entry
		? sha256(canonicalJson({ billing: entry.billing, input_schema: entry.input_schema }))
		: null;
	const evidence: RowEvidence = {
		catalog: catalogSchema && catalogSha ? { schema: catalogSchema, sha256: catalogSha } : null,
		rest: apiSchema && api ? { schema: apiSchema, sha256: api.input } : null,
		basis,
		billing: entry?.billing,
	};
	const properties = { ...propertiesOf(apiSchema), ...propertiesOf(catalogSchema) };
	return {
		model,
		row,
		entry,
		sources,
		api,
		catalogSchema,
		apiSchema,
		schemaSources,
		bindings,
		rules,
		excluded,
		uncoveredOn,
		d4,
		evidence,
		properties,
	};
}

export type BoundSchemas = ReturnType<typeof bindSchemas>;
