import { elementSchemaDigest } from "../element-schema";
import { sha256 } from "../project";
import { poyoPagePath, poyoSchemaPath } from "../providers/poyo/page-paths";
import { toapisPagePath } from "../providers/toapis/page-paths";
import { safePageUrl } from "./mirror";
import { quoteProblems } from "./quotes";
import { type Finding, short } from "./report";
import { type Mirror, redirectText, type WatchedPage } from "./sources";

/** Map a watched page to its provider-approved path under the original host. */
export function mirrorPath(url: string) {
	const schema = poyoSchemaPath(url);
	if (schema) return schema;
	const parsed = safePageUrl(url);
	if (parsed) {
		const path = poyoPagePath(parsed) ?? toapisPagePath(parsed);
		if (path !== undefined) return `pages/${parsed.host}${path}`;
	}
	throw new Error(`Refusing unsafe page URL ${url}.`);
}

/** Compare a watched page before applying its provider's independent verdicts. */
export function comparePage(page: WatchedPage, source: string, read: Mirror) {
	const findings: Finding[] = [];
	const text = read(mirrorPath(page.url));
	const digest =
		text === undefined
			? undefined
			: page.elementSchema
				? elementSchemaDigest(text, page.elementSchema)
				: sha256(text);
	if (digest === undefined)
		findings.push({ source, change: "unreadable", subject: page.url, detail: page.note });
	else if (page.quoted)
		for (const problem of quoteProblems(text as string, page.quoted))
			findings.push({
				source,
				change: "changed",
				subject: page.url,
				detail: `${problem}; reviewed for ${page.note}`,
			});
	else if (digest !== page.sha256 && digest !== page.publishedSha256)
		findings.push({
			source,
			change: "changed",
			subject: page.url,
			detail: page.redirect
				? `answers ${text?.trim() || "no redirect"}, not ${redirectText(page.redirect).trim()}; reviewed for ${page.note}`
				: `sha256 ${short(page.sha256 ?? "none")} → ${short(digest)}; reviewed for ${page.note}`,
		});

	return { page, source, text, digest, findings };
}
export type PageComparison = ReturnType<typeof comparePage>;
