import { sha256 } from "../project";
import type { Quoted, QuotedList } from "./sources";

/**
 * Text with style rules and markup tags as spaces and whitespace runs as one space, so a page's
 * restyling, such as a renamed CSS class, never changes its text.
 */
const plain = (text: string) =>
	text
		.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ");

/** Exclude the two translated prompt cells, marked SDK code samples and exact SDK version notes. */
function withoutWanExamples(html: string) {
	return html
		.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => {
			if (
				!plain(table)
					.trim()
					.startsWith("Capability Input prompt Input reference assets Output video ")
			)
				return table;
			return table.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi, (row) => {
				const cells = [...row.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/gi)];
				if (
					cells.length !== 4 ||
					!["Reference image", "Reference image + video + audio"].includes(
						plain(cells[0][0]).trim(),
					)
				)
					return row;
				const prompt = cells[1];
				const placeholder = new HTMLRewriter()
					.on("td", {
						element(cell) {
							for (const [name] of Array.from(cell.attributes)) {
								if (name !== "rowspan" && name !== "colspan") cell.removeAttribute(name);
							}
							cell.setInnerContent("Example prompt");
						},
					})
					.transform(prompt[0]);
				return (
					row.slice(0, prompt.index) + placeholder + row.slice(prompt.index + prompt[0].length)
				);
			});
		})
		.replace(/<pre\b(?=[^>]*\sdata-tag=["']codeblock["'])[^>]*>[\s\S]*?<\/pre\s*>/gi, " ")
		.replace(/<p\b[^>]*>[\s\S]*?<\/p>/gi, (note) =>
			/^Important Update the DashScope (?:Python|Java) SDK to \d+(?:\.\d+)* or later before running the following code\. For update instructions, see Install the SDK ?\.$/.test(
				plain(note).trim(),
			)
				? " "
				: note,
		);
}

/** Delimit the cells and retain spans. Markup used to style a cell has no effect on its value. */
function tableText(html: string) {
	const marked = new HTMLRewriter()
		.on("th, td", {
			element(cell) {
				const spans = ["rowspan", "colspan"].flatMap((name) => {
					const span = cell.getAttribute(name);
					return span && span !== "1" ? [`${name}=${span}`] : [];
				});
				cell.before(` | ${spans.join(" ")} `);
			},
		})
		.on("tr", {
			element(row) {
				row.append(" | ");
			},
		})
		.transform(html);
	return plain(marked);
}

/** The text from a marker to the next end marker, or to the end; undefined without the marker. */
function between(text: string, { from, to }: { from: string; to: string }) {
	const start = text.indexOf(from);
	if (start < 0) return undefined;
	const end = text.indexOf(to, start + from.length);
	return text.slice(start, end < 0 ? undefined : end);
}

/** A list's distinct frames, written with its separator and sorted. */
const listItems = (text: string, separator: QuotedList["separator"]) =>
	[
		...new Set(
			[...text.matchAll(/(\d+)\s*[*×x]\s*(\d+)/g)].map(([, w, h]) => `${w}${separator}${h}`),
		),
	].sort();

/**
 * The quotes a page no longer carries, its missing section or list, each item a list adds or drops
 * against the quotes, and each section read whole whose text changed, as finding details. Markup,
 * such as a per-request trace ID in an attribute, is not text, so it never changes a section.
 */
export function quoteProblems(
	text: string,
	{ quotes, section, lists = [], sections = [], visibleHtml }: Quoted,
) {
	if (visibleHtml) {
		text = new HTMLRewriter()
			.on("script, style, template, noscript, [hidden]", {
				element(node) {
					node.replace(" ");
				},
			})
			.onDocument({
				comments(comment) {
					comment.remove();
				},
			})
			.transform(text);
	}
	let body = plain(text);
	const whole = sections.flatMap(
		({ within, from, to, tableCells, wanExamples, quotes = [], sha256: recorded }) => {
			const read = tableCells ? tableText(wanExamples ? withoutWanExamples(text) : text) : body;
			const scope = within === undefined ? read : between(read, within);
			const part = scope === undefined ? undefined : between(scope, { from, to });
			const name = within === undefined ? from : `${within.from} › ${from}`;
			if (part === undefined) return [`section not found: ${name}`];
			return [
				...(sha256(part.trim()) === recorded ? [] : [`section changed: ${name}`]),
				...quotes
					.filter((quote) => !part.includes(quote))
					.map((quote) => `quote not found in ${name}: ${quote}`),
			];
		},
	);
	if (section) {
		const part = between(body, section);
		if (part === undefined) return [`section not found: ${section.from}`, ...whole];
		body = part;
	}
	const problems = quotes
		.filter((quote) => !body.includes(quote))
		.map((quote) => `quote not found: ${quote}`);
	problems.push(...whole);
	const quoted = plain(quotes.join(" "));
	for (const list of lists) {
		const page = between(body, list);
		if (page === undefined) {
			problems.push(`list not found: ${list.from}`);
			continue;
		}
		const want = listItems(between(quoted, list) ?? "", list.separator);
		const have = listItems(page, list.separator);
		for (const item of have.filter((entry) => !want.includes(entry)))
			problems.push(`${list.from} added ${item}`);
		for (const item of want.filter((entry) => !have.includes(entry)))
			problems.push(`${list.from} removed ${item}`);
	}
	return problems;
}
