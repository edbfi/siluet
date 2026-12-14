import { sha256 } from "../project";
import { mirrorPath } from "./mirror";
import { quoteProblems } from "./quotes";
import { type Finding, short } from "./report";
import { type Mirror, redirectText, type WatchedPage } from "./sources";

/** Compare a watched page before applying its provider's independent verdicts. */
export function comparePage(page: WatchedPage, source: string, read: Mirror) {
	const findings: Finding[] = [];
	const text = read(mirrorPath(page.url));
	const digest = text === undefined ? undefined : sha256(text);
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
