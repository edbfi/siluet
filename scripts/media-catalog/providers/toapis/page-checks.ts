import {
	klingEvidenceSetProblems,
	klingGuideSources,
} from "../../../../src/lib/server/providers/toapis/kling-operation-evidence";
import { statusRoute } from "../../../../src/lib/shared/media-catalog/toapis/status-route";
import type { PageComparison } from "../../drift/pages";
import type { Finding } from "../../drift/report";
import type { WatchedPage } from "../../drift/sources";

export function klingGuideFindings(
	{ model, records }: NonNullable<WatchedPage["klingEvidence"]>,
	{ page, source, text, digest }: PageComparison,
) {
	const findings: Finding[] = [];
	const reviewed = klingGuideSources[model];
	if (page.url !== reviewed.url || page.sha256 !== reviewed.sha256)
		findings.push({
			source,
			change: "unprojectable",
			subject: page.url,
			detail: `watched Kling guide differs from the reviewed pin for ${model}`,
		});
	const markdown = digest === reviewed.sha256 ? text : undefined;
	for (const problem of klingEvidenceSetProblems(records, { model, markdown }))
		findings.push({ source, subject: page.url, ...problem });
	return findings;
}

// A descriptor's status route must still read as recorded, even at an unchanged hash (G10a).
export function statusProblem(recorded: NonNullable<WatchedPage["status"]>, text: string) {
	const found = statusRoute(text);
	const lines = (status: { names: readonly number[]; links: readonly number[] }) =>
		`names lines ${status.names.join(", ") || "none"}, links lines ${status.links.join(", ") || "none"}`;
	const read = {
		names: found.names.map(({ line }) => line),
		links: found.links.map(({ line }) => line),
	};
	return lines(read) === lines(recorded)
		? null
		: `status route: ${lines(read)}; recorded ${lines(recorded)}`;
}
