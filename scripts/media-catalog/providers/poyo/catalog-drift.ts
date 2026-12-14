import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { errorText, type Finding, short } from "../../drift/report";
import type { Baseline, Mirror } from "../../drift/sources";
import { inScope, projectCatalog, sha256 } from "../../project";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
	!!value && typeof value === "object" && !Array.isArray(value);
const own = (value: { [key: string]: Json }, key: string) =>
	Object.hasOwn(value, key) ? value[key] : undefined;

/** The dotted paths at which two values differ. Arrays compare whole, so an enum is one path. */
export function changedPaths(before: Json | undefined, after: Json | undefined, at = ""): string[] {
	if (isObject(before) && isObject(after))
		return [...new Set([...Object.keys(before), ...Object.keys(after)])]
			.sort()
			.flatMap((key) => changedPaths(own(before, key), own(after, key), at ? `${at}.${key}` : key));
	return canonicalJson(before) === canonicalJson(after) ? [] : [at || "(whole value)"];
}

const listPaths = (paths: string[], limit = 8) =>
	paths.length > limit
		? `${paths.slice(0, limit).join(", ")} and ${paths.length - limit} more`
		: paths.join(", ");
const byId = <T extends { model_id: string }>(entries: T[]) =>
	new Map(entries.map((entry) => [entry.model_id, entry]));
type Entry = { model_id: string; category: string } & { [key: string]: Json };

/** Added, removed and changed in-scope entries, in that order and each sorted by ID. */
export function entryChanges(source: string, before: string, after: string): Finding[] {
	const old = byId((JSON.parse(before) as { entries: Entry[] }).entries);
	const now = byId((JSON.parse(after) as { entries: Entry[] }).entries);
	const ids = [...new Set([...old.keys(), ...now.keys()])].sort();
	const findings: Finding[] = [];
	for (const id of ids)
		if (!old.has(id))
			findings.push({ source, change: "added", subject: id, detail: now.get(id)?.category });
	for (const id of ids) if (!now.has(id)) findings.push({ source, change: "removed", subject: id });
	for (const id of ids) {
		const paths = old.has(id) && now.has(id) ? changedPaths(old.get(id), now.get(id)) : [];
		if (paths.length)
			findings.push({ source, change: "changed", subject: id, detail: listPaths(paths) });
	}
	return findings;
}

/**
 * Entries that moved between the pinned catalog and the head while the in-scope projection stayed
 * byte-identical. An added or changed entry passes as a notice only when its category is outside
 * the in-scope set and was already present at the pin; any other could be a new media category,
 * so it fails. Removed entries are notices. Null when a model ID repeats, so nothing is compared.
 * An in-scope entry fails on any change, even to a field the projection ignores (a description):
 * that is deliberate, so the weekly job also goes red for such an edit and a review decides it.
 */
function outOfScopeChanges(source: string, pinnedText: string, headText: string) {
	const list = (text: string) => (JSON.parse(text) as { items: Entry[] }).items;
	const [before, after] = [list(pinnedText), list(headText)];
	const [old, now] = [byId(before), byId(after)];
	if (old.size !== before.length || now.size !== after.length) return null;
	const seen = new Set(before.map((item) => item.category));
	const ids = [...new Set([...old.keys(), ...now.keys()])].sort();
	const findings: Finding[] = [];
	const notices: Finding[] = [];
	const classify = (change: Finding["change"], item: Entry) => {
		const reason = inScope(item)
			? "an in-scope category"
			: !seen.has(item.category) && "a category not seen at the pin";
		if (reason)
			findings.push({
				source,
				change,
				subject: item.model_id,
				detail: `${item.category}, ${reason}`,
			});
		else notices.push({ source, change, subject: item.model_id, detail: item.category });
	};
	for (const id of ids) if (!old.has(id)) classify("added", now.get(id) as Entry);
	for (const id of ids) if (!now.has(id)) classify("removed", old.get(id) as Entry);
	for (const id of ids)
		if (old.has(id) && now.has(id) && canonicalJson(old.get(id)) !== canonicalJson(now.get(id)))
			classify("changed", now.get(id) as Entry);
	return { findings, notices };
}

export function catalogDrift(baseline: Baseline, read: Mirror, head: string | undefined) {
	const { record } = baseline;
	const findings: Finding[] = [];
	const notices: Finding[] = [];
	// The catalog at the head, projected exactly as a re-pin would.
	const catalogSource = "Poyo.ai catalog";
	const upstream = read("capability-catalog.json");
	if (upstream === undefined)
		findings.push({
			source: catalogSource,
			change: "unreadable",
			subject: head ?? "upstream head",
		});
	else if (sha256(upstream) !== record.catalog.upstreamSha256) {
		const subject = head ?? "upstream head";
		const digest = `sha256 ${short(record.catalog.upstreamSha256)} → ${short(sha256(upstream))}`;
		try {
			const projected = projectCatalog(upstream, record.catalog.revision);
			const entries = entryChanges(catalogSource, baseline.catalog, projected);
			if (entries.length) {
				findings.push({ source: catalogSource, change: "changed", subject, detail: digest });
				findings.push(...entries);
			} else {
				// The in-scope projection is unchanged, so the pinned catalog shows what moved outside it.
				const pinnedText = read("pinned-capability-catalog.json");
				const outside =
					pinnedText !== undefined && sha256(pinnedText) === record.catalog.upstreamSha256
						? outOfScopeChanges(catalogSource, pinnedText, upstream)
						: undefined;
				const unchanged = `${digest}; the in-scope projection is unchanged`;
				if (outside && !outside.findings.length)
					notices.push(
						{
							source: catalogSource,
							change: "changed",
							subject,
							detail: `${unchanged}, and every entry that moved is outside it, in a category seen at the pin`,
						},
						...outside.notices,
					);
				else {
					findings.push({
						source: catalogSource,
						change: "changed",
						subject,
						detail:
							outside === undefined
								? `${unchanged}, but the pinned catalog could not be verified, so the entries outside it were not compared`
								: outside === null
									? `${unchanged}, but the catalog repeats a model ID, so the entries outside it were not compared`
									: `${unchanged}, but entries outside it moved in a way that could affect eligibility`,
					});
					if (outside) {
						findings.push(...outside.findings);
						notices.push(...outside.notices);
					}
				}
			}
		} catch (error) {
			findings.push({ source: catalogSource, change: "changed", subject, detail: digest });
			findings.push({
				source: catalogSource,
				change: "unprojectable",
				subject,
				detail: errorText(error),
			});
		}
	}
	return { findings, notices };
}
