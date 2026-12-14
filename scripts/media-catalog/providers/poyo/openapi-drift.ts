import { specPath } from "../../drift/mirror";
import { errorText, type Finding, short } from "../../drift/report";
import type { Baseline, Mirror } from "../../drift/sources";
import { indexedSpecs, openApiScope, projectOpenApi, sha256 } from "../../project";

export type OpenApiProjection = {
	index: { sha256: string; url: string };
	manifest: { path: string; sha256: string }[];
	models: Record<string, { input: string; spec: string; shared?: true }>;
};

/** Added, removed and changed per-model OpenAPI inputs between two projections. */
export function modelChanges(source: string, before: OpenApiProjection, after: OpenApiProjection) {
	const ids = [...new Set([...Object.keys(before.models), ...Object.keys(after.models)])].sort();
	const findings: Finding[] = [];
	for (const id of ids) {
		const [old, now] = [before.models[id], after.models[id]];
		if (!old) findings.push({ source, change: "added", subject: id, detail: `spec ${now.spec}` });
		else if (!now)
			findings.push({ source, change: "removed", subject: id, detail: `spec ${old.spec}` });
		else {
			const details = [
				old.input !== now.input && `input ${short(old.input)} → ${short(now.input)}`,
				old.spec !== now.spec && `spec ${old.spec} → ${now.spec}`,
				!!old.shared !== !!now.shared && (now.shared ? "now shared" : "now its own branch"),
			].filter(Boolean);
			if (details.length)
				findings.push({ source, change: "changed", subject: id, detail: details.join("; ") });
		}
	}
	return findings;
}

export function openApiDrift(baseline: Baseline, read: Mirror) {
	const { record } = baseline;
	const findings: Finding[] = [];
	// The docs index, the specs it lists and each in-scope model's input.
	const committed = JSON.parse(baseline.openapi) as OpenApiProjection;
	const indexSource = "Poyo.ai docs index";
	const index = read("llms.txt");
	let specs = 0;
	if (index === undefined)
		findings.push({ source: indexSource, change: "unreadable", subject: record.openapi.index });
	else {
		if (sha256(index) !== committed.index.sha256)
			findings.push({
				source: indexSource,
				change: "changed",
				subject: record.openapi.index,
				detail: `sha256 ${short(committed.index.sha256)} → ${short(sha256(index))}`,
			});
		let listed: string[] | undefined;
		try {
			listed = indexedSpecs(index);
		} catch (error) {
			findings.push({
				source: indexSource,
				change: "unprojectable",
				subject: record.openapi.index,
				detail: errorText(error),
			});
		}
		if (listed) {
			specs = listed.length;
			const specSource = "OpenAPI spec";
			const recorded = new Map(committed.manifest.map((file) => [file.path, file.sha256]));
			let unreadable = false;
			for (const path of listed) {
				const mirrored = specPath(path);
				const text = mirrored === null ? undefined : read(mirrored);
				if (text === undefined) {
					unreadable = true;
					findings.push({
						source: specSource,
						change: "unreadable",
						subject: path,
						...(mirrored === null && { detail: "unsafe path" }),
					});
				} else if (!recorded.has(path))
					findings.push({
						source: specSource,
						change: "added",
						subject: path,
						detail: `sha256 ${short(sha256(text))}`,
					});
				else if (recorded.get(path) !== sha256(text))
					findings.push({
						source: specSource,
						change: "changed",
						subject: path,
						detail: `sha256 ${short(recorded.get(path) as string)} → ${short(sha256(text))}`,
					});
			}
			for (const path of recorded.keys())
				if (!listed.includes(path))
					findings.push({ source: specSource, change: "removed", subject: path });
			// Each spec that was read is projected as a re-pin would, against the pinned catalog's
			// scope, so the evidence names the inputs a change touches.
			if (!unreadable)
				try {
					const projected = projectOpenApi(
						index,
						(path) => read(specPath(path) as string) as string,
						openApiScope(baseline.catalog, record),
						record.openapi.date,
						new Set(record.openapi.noModelSpecs.paths),
					);
					findings.push(
						...modelChanges("OpenAPI input", committed, JSON.parse(projected) as OpenApiProjection),
					);
				} catch (error) {
					findings.push({
						source: "OpenAPI input",
						change: "unprojectable",
						subject: record.openapi.index,
						detail: errorText(error),
					});
				}
		}
	}
	return { findings, specs };
}
