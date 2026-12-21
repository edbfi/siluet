// bun run catalog:drift: compares the pinned catalog and evidence with current publications
// and reports drift. Only a reviewed re-pin changes the app.
//
//   bun run catalog:drift                     fetch the upstream head into a fresh temporary
//                                             directory and compare every recorded source
//   bun run catalog:drift --repin             fetch the pinned revision and check that projecting
//                                             it reproduces the committed projections byte for byte
//   ... --mirror <dir>                        compare a mirror fetched earlier, offline
//
// Every fetch is an anonymous public GET with a size limit, a timeout and no redirects, within an
// overall deadline, into a directory outside the repository. A page pinned as a redirect records
// its status and `Location` without following it. Fetched files are untrusted data:
// they are hashed and parsed as JSON or text, never executed. Nothing here calls a provider API
// or reads a credential.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchMirror } from "./drift/fetch";
import { readMirror } from "./drift/mirror";
import { comparePage } from "./drift/pages";
import { type DriftResult, renderReport } from "./drift/report";
import type { Baseline, Mirror, WatchedPage } from "./drift/sources";
import { firstFrameQuoteProblem, firstFrameSourcePages } from "./first-frame-evidence";
import { catalogDrift } from "./providers/poyo/catalog-drift";
import { frameSourcePages } from "./providers/poyo/frame-sources";
import { klingEvidenceProblem } from "./providers/poyo/kling4";
import { openApiDrift } from "./providers/poyo/openapi-drift";
import { modelPageProblems } from "./providers/poyo/page-checks";
import { repinCheck } from "./providers/poyo/repin";
import { evidenceSourcePages, poyoReviewedPages } from "./providers/poyo/watched-pages";
import { klingGuideFindings, statusProblem } from "./providers/toapis/page-checks";
import { toapisWatchedPages } from "./providers/toapis/watched-pages";
import sourceRecord from "./sources/sources.json";
import { videoMarkdownPublications } from "./video-markdown-publications";

export { fetchMirror } from "./drift/fetch";
export { readMirror } from "./drift/mirror";
export { mirrorPath } from "./drift/pages";
export { quoteProblems } from "./drift/quotes";
export { type DriftResult, type Finding, renderReport, untrusted } from "./drift/report";
export type {
	Baseline,
	Mirror,
	Quoted,
	QuotedList,
	QuotedSection,
	Redirect,
	WatchedPage,
} from "./drift/sources";
export { redirectText } from "./drift/sources";
export { changedPaths } from "./providers/poyo/catalog-drift";
export { headRevision } from "./providers/poyo/fetch-catalog";
export { evidenceSourcePages, frameSourcePages, repinCheck };

/** The baseline the repository records today. */
export function committedBaseline(): Baseline {
	const toapis = toapisWatchedPages();
	const read = (file: string) =>
		readFileSync(new URL(`./sources/${file}`, import.meta.url), "utf8");
	const { rest, retired } = poyoReviewedPages();
	return {
		record: sourceRecord,
		catalog: read(sourceRecord.catalog.file),
		openapi: read(sourceRecord.openapi.file),
		pages: [
			...rest,
			...retired,
			...toapis,
			...frameSourcePages(toapis),
			...firstFrameSourcePages(rest, toapis),
			...evidenceSourcePages(rest),
		].map((page) => {
			const publication = videoMarkdownPublications[page.url];
			return publication && publication.pinned === page.sha256
				? { ...page, publishedSha256: publication.published }
				: page;
		}),
	};
}

const pageSources: Record<WatchedPage["kind"], string> = {
	rest: "Poyo.ai REST page",
	"poyo-model": "Poyo.ai model page",
	"toapis-descriptor": "ToAPIs descriptor page",
	"toapis-model-list": "ToAPIs model list",
	"toapis-catalog": "ToAPIs public catalog",
	"toapis-index": "ToAPIs docs index",
	"toapis-guide": "ToAPIs model guide",
	"frame-source": "Frame source page",
	"evidence-source": "Evidence source page",
};

function pageFindings(page: WatchedPage, read: Mirror) {
	const comparison = comparePage(page, pageSources[page.kind], read);
	const { source, text, findings } = comparison;
	if (page.klingEvidence) findings.push(...klingGuideFindings(page.klingEvidence, comparison));
	if (text === undefined) return findings;
	if (klingEvidenceProblem(page.url, text))
		findings.push({
			source,
			change: "changed",
			subject: page.url,
			detail: "Kling 4.0 evidence quote missing",
		});
	const frameProblem = firstFrameQuoteProblem(page.url, text);
	if (frameProblem)
		findings.push({
			source,
			change: "changed",
			subject: page.url,
			detail: frameProblem,
		});
	if (page.kind === "poyo-model")
		for (const detail of modelPageProblems(page, text))
			findings.push({ source, change: "changed", subject: page.url, detail });
	if (page.status) {
		const detail = statusProblem(page.status, text);
		if (detail) findings.push({ source, change: "changed", subject: page.url, detail });
	}
	return findings;
}

/**
 * Compares a mirror of the upstream with the baseline: the catalog at the upstream head against
 * the committed projection, the docs index and every OpenAPI spec it lists against the recorded
 * digests and per-model inputs, and every watched page against its recorded digest.
 */
export function drift(baseline: Baseline, read: Mirror): DriftResult {
	const { record } = baseline;
	// The head revision is untrusted mirror text; only a full commit SHA is reported.
	const head = /^[0-9a-f]{40}$/.exec(read("revision")?.trim() ?? "")?.[0];
	const { findings, notices } = catalogDrift(baseline, read, head);
	const openapi = openApiDrift(baseline, read);
	return {
		...(head && { head }),
		findings: findings.concat(
			openapi.findings,
			baseline.pages.flatMap((page) => pageFindings(page, read)),
		),
		notices,
		pinned: record.catalog.revision,
		pages: baseline.pages.length,
		specs: openapi.specs,
	};
}

/** The options in order, or undefined for any argument that is not one, repeated or incomplete. */
export function parseArgs(args: string[]) {
	const options: { repin: boolean; mirror?: string } = { repin: false };
	for (let at = 0; at < args.length; at += 1) {
		if (args[at] === "--repin" && !options.repin) options.repin = true;
		else if (args[at] === "--mirror" && options.mirror === undefined) {
			const value = args[at + 1];
			if (!value || value.startsWith("-")) return undefined;
			options.mirror = value;
			at += 1;
		} else return undefined;
	}
	return options;
}

if (import.meta.main) {
	const options = parseArgs(process.argv.slice(2));
	if (!options) {
		console.error("Usage: bun scripts/media-catalog/drift.ts [--repin] [--mirror <dir>]");
		process.exit(2);
	}
	const { repin: repinMode, mirror } = options;
	const baseline = committedBaseline();
	let dir = mirror;
	let failures: { url: string; reason: string }[] = [];
	if (!dir) {
		dir = mkdtempSync(join(tmpdir(), "siluet-catalog-drift-"));
		failures = await fetchMirror(dir, baseline, {
			revision: repinMode ? "pinned" : "head",
			fetcher: fetch,
		});
	}
	console.error(`Mirror: ${dir}`);
	const result = repinMode
		? {
				findings: repinCheck(baseline, readMirror(dir)),
				pinned: baseline.record.catalog.revision,
			}
		: drift(baseline, readMirror(dir));
	console.log(renderReport(result, failures, repinMode ? "repin" : "drift"));
	if (result.findings.length || failures.length) process.exitCode = 1;
}
