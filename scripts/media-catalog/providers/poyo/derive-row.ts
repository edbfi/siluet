import type { DerivedRow } from "../../derived-row";
import { frameAutoBound } from "./frame-auto";
import { framesOf } from "./frames";
import { deriveCombinations, deriveOptions } from "./options";
import { deriveOutputs } from "./outputs";
import { deriveReferences } from "./references";
import { requestProblems } from "./requests";
import { bindSchemas } from "./row-schema";
import { type CatalogEntry, type LedgerRow, pinned, type RowSources } from "./row-sources";
import { textAutoBound } from "./text-auto";

/** One documented Poyo.ai ID's row, from its catalog entry and OpenAPI input. */
export function deriveRow(
	row: LedgerRow,
	model: string,
	entry: CatalogEntry | undefined,
	sources: RowSources = pinned,
): DerivedRow {
	const schemas = bindSchemas(row, model, entry, sources);
	const {
		api,
		d4,
		evidence: { catalog, basis },
	} = schemas;
	const { inputs, options } = deriveOptions(schemas);
	const { pending, operationPending } = requestProblems(schemas, inputs);
	const outputs = deriveOutputs(schemas, options);
	const combinations = deriveCombinations(schemas);
	const references = deriveReferences(schemas, inputs);
	const frames =
		row.media === "video" && catalog
			? framesOf(model, row.operations, catalog.schema, catalog.sha256, sources)
			: undefined;
	return {
		model,
		media: row.media,
		route: row.route as string,
		operations: row.operations,
		category: entry?.category ?? null,
		catalog: catalog?.sha256 ?? null,
		rest: api?.input ?? null,
		spec: api?.spec ?? null,
		basis,
		d4,
		pending,
		...(Object.keys(operationPending).length && { operationPending }),
		...outputs,
		...(textAutoBound(schemas) && { textAuto: true }),
		...(frameAutoBound(schemas) && { frameAuto: true }),
		inputs,
		options,
		...(combinations.length && { combinations }),
		...references,
		...(frames && { frames }),
	};
}
