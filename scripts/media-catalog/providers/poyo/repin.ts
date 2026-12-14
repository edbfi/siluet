import { specPath } from "../../drift/mirror";
import { errorText, type Finding, short } from "../../drift/report";
import type { Baseline, Mirror } from "../../drift/sources";
import { repin, sha256 } from "../../project";
import { entryChanges } from "./catalog-drift";
import { modelChanges, type OpenApiProjection } from "./openapi-drift";

/**
 * At a re-pin: the fetched upstream must match its recorded SHA-256, and projecting it must
 * reproduce both committed projections byte for byte.
 */
export function repinCheck(baseline: Baseline, read: Mirror): Finding[] {
	const { record } = baseline;
	let projected: { catalog: string; openapi: string };
	try {
		projected = repin((path) => {
			const text = read(path.startsWith("openapi/") ? (specPath(path.slice(7)) ?? "") : path);
			if (text === undefined) throw new Error(`${path} could not be read from the mirror.`);
			return text;
		}, record);
	} catch (error) {
		return [
			{
				source: "Poyo.ai catalog",
				change: "unprojectable",
				subject: record.catalog.revision,
				detail: errorText(error),
			},
		];
	}
	const findings: Finding[] = [];
	const compare = (source: string, file: string, committed: string, reproduced: string) => {
		if (committed === reproduced) return false;
		findings.push({
			source,
			change: "changed",
			subject: file,
			detail: `committed sha256 ${short(sha256(committed))}, reproduced ${short(sha256(reproduced))}`,
		});
		return true;
	};
	if (
		compare("Poyo.ai catalog projection", record.catalog.file, baseline.catalog, projected.catalog)
	)
		findings.push(
			...entryChanges("Poyo.ai catalog projection", baseline.catalog, projected.catalog),
		);
	if (compare("OpenAPI projection", record.openapi.file, baseline.openapi, projected.openapi))
		findings.push(
			...modelChanges(
				"OpenAPI projection",
				JSON.parse(baseline.openapi) as OpenApiProjection,
				JSON.parse(projected.openapi) as OpenApiProjection,
			),
		);
	return findings;
}
