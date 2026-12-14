export type Finding = {
	source: string;
	change: "added" | "removed" | "changed" | "unreadable" | "unprojectable";
	subject: string;
	detail?: string;
};
export type DriftResult = {
	head?: string;
	findings: Finding[];
	/** Changes that cannot affect eligibility: reported, never failing. */
	notices: Finding[];
	pinned: string;
	pages: number;
	specs: number;
};

export const short = (digest: string) => `${digest.slice(0, 12)}…`;
export const errorText = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const fieldLimit = 200;
const listLimit = 100;
// Control, format (bidi, zero-width), unpaired surrogate and line or paragraph separator characters.
const invisible = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
// The runner also reads its legacy `##[command]` form anywhere in a line, so no `##[` survives.
const legacyCommand = /##\[/g;

/**
 * Untrusted text as one inline code span on the current line. Invisible and line-breaking
 * characters become visible `\uXXXX` escapes, so no untrusted text starts a line (nor a workflow
 * command) or forms the runner's `##[` command, long text is cut, and the fence is longer than
 * any backtick run inside.
 */
export function untrusted(text: string) {
	let inner = text
		.replace(
			invisible,
			(char) => `\\u${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`,
		)
		.replace(legacyCommand, "#\\u0023[");
	if (inner.length > fieldLimit) {
		const end = /[\uD800-\uDBFF]/.test(inner[fieldLimit - 1]) ? fieldLimit - 1 : fieldLimit;
		inner = `${inner.slice(0, end)}…`;
	}
	if (!inner) return "(empty)";
	const fence = "`".repeat(Math.max(0, ...(inner.match(/`+/g) ?? []).map((run) => run.length)) + 1);
	const pad = /^`|`$|^ .* $/.test(inner) ? " " : "";
	return `${fence}${pad}${inner}${pad}${fence}`;
}

/** At most `listLimit` bullet lines, then one line counting the rest. */
const bullets = <T>(list: T[], line: (item: T) => string, noun: string) => [
	...list.slice(0, listLimit).map((item) => `- ${line(item)}`),
	...(list.length > listLimit ? [`- and ${list.length - listLimit} more ${noun}.`] : []),
];

/**
 * A Markdown report for the terminal and the workflow summary. Every string that came from a
 * fetched source or an error goes through `untrusted`, and each list is capped.
 */
export function renderReport(
	result: Pick<DriftResult, "findings"> & Partial<DriftResult>,
	failures: { url: string; reason: string }[] = [],
	mode: "drift" | "repin" = "drift",
) {
	const lines = [`## ${mode === "repin" ? "Catalog re-pin check" : "Catalog drift"}`, ""];
	if (result.pinned)
		lines.push(
			mode === "repin"
				? `Pinned: Poyo.ai catalog \`${result.pinned}\`.`
				: `Pinned: Poyo.ai catalog \`${result.pinned.slice(0, 7)}\`. Checked the catalog, the docs index, ${result.specs ?? 0} OpenAPI specs it lists and ${result.pages ?? 0} watched pages.`,
		);
	if (result.head) lines.push(`Upstream head: \`${result.head}\`.`);
	lines.push("");
	if (result.findings.length) {
		const count = `${result.findings.length} finding${result.findings.length === 1 ? "" : "s"}`;
		lines.push(
			mode === "repin"
				? `**Not reproduced: ${count}.** Re-project from this mirror before the re-pin lands.`
				: `**Drift: ${count}.** The app keeps its pinned sources until a reviewed re-pin.`,
			"",
			...bullets(
				result.findings,
				({ source, change, subject, detail }) =>
					`${source} ${change}: ${untrusted(subject)}${detail ? ` (${untrusted(detail)})` : ""}`,
				"findings",
			),
		);
	} else
		lines.push(
			mode === "repin"
				? "**Reproduced.** The upstream matches its recorded SHA-256, and projecting it reproduces both committed projections byte for byte."
				: "**No drift.** Every recorded source matches.",
		);
	if (result.notices?.length)
		lines.push(
			"",
			"### Notices",
			"",
			"Outside the in-scope projection, so these cannot change what is eligible.",
			"",
			...bullets(
				result.notices,
				({ source, change, subject, detail }) =>
					`${source} ${change}: ${untrusted(subject)}${detail ? ` (${untrusted(detail)})` : ""}`,
				"notices",
			),
		);
	if (failures.length)
		lines.push(
			"",
			"### Not fetched",
			"",
			...bullets(
				failures,
				({ url, reason }) => `${untrusted(url)}: ${untrusted(reason)}`,
				"sources",
			),
		);
	return `${lines.join("\n")}\n`;
}
