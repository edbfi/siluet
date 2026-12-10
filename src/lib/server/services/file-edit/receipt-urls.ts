import { urlSpans } from "../../../shared/diagnostics/patterns";

/**
 * Every URL candidate in a response body, registered as sensitive values only, so an
 * unusable, expired or unjudged receipt's link and its query values hide. A string under a
 * key naming a URL counts whole, and every string adds its link candidates. Hiding too much
 * is safe here and hiding too little is not, so every reading of an ambiguous link counts.
 */
export function receiptUrls(body: Uint8Array | null | undefined): string[] {
	if (!body?.length) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return [];
	}
	const found = new Set<string>();
	const walk = (value: unknown, key: string, depth: number) => {
		if (typeof value === "string") {
			if (/url/i.test(key) && value) found.add(value);
			for (const candidate of linkCandidates(value)) found.add(candidate);
		} else if (value && typeof value === "object" && depth < 8)
			for (const [name, entry] of Object.entries(value)) walk(entry, name, depth + 1);
	};
	walk(parsed, "", 0);
	return [...found];
}

/** A link ends at whitespace, an angle bracket or a straight or curly quote. */
const terminator = /[\s<>"'“”‘’]/gu;
const schemeChar = /[a-z\d+.-]/iu;
const letter = /[a-z]/iu;
/** Opening brackets right before an adjacent link, as in `)(`, belong to neither link. */
const openingRun = /[([{]+$/u;
const closers = new Map([
	[")", "("],
	["]", "["],
	["}", "{"],
]);
/** Trailing characters that may be prose rather than the link. */
const trailing = ".,;:!?)]}”’";
/** A scheme or `//` with nothing after it is no link. */
const bareScheme = /^(?:[a-z][a-z\d+.-]*:)?\/*$/iu;

/**
 * The link candidates in one string, in linear time: the shared pattern pass's links, and
 * each `scheme://` run. A run ends at a terminator; a later scheme inside it counts both as
 * part of the run, as a link in a query does, and as the start of a link of its own. Each
 * candidate counts as found, with its trailing punctuation and closing brackets trimmed, and
 * with only the unbalanced closing brackets trimmed. A form with none of `/`, `.` or `@`,
 * such as `file` before a colon, is no link.
 */
export function linkCandidates(text: string): string[] {
	const raw: string[] = [];
	for (const span of urlSpans(text)) raw.push(text.slice(span.start, span.end));
	let pieceEnd = -1;
	let previous = -1;
	const closePiece = () => {
		if (previous >= 0) raw.push(text.slice(previous, pieceEnd));
	};
	for (let mark = text.indexOf("://"); mark >= 0; mark = text.indexOf("://", mark + 3)) {
		// Walk back over the scheme. The previous `://` or a terminator stops the walk, so no
		// character is read twice.
		let start = mark;
		while (start > 0 && schemeChar.test(text[start - 1])) start--;
		while (start < mark && !letter.test(text[start])) start++;
		if (start === mark) continue;
		if (start >= pieceEnd) {
			// A new piece: its run from the first scheme to its end counts unsplit.
			closePiece();
			terminator.lastIndex = mark + 3;
			pieceEnd = terminator.exec(text)?.index ?? text.length;
			raw.push(text.slice(start, pieceEnd));
		} else {
			// A later scheme in the same piece also starts a link of its own.
			const part = text.slice(previous, start);
			raw.push(part, part.replace(openingRun, ""));
		}
		previous = start;
	}
	closePiece();
	const forms = new Set<string>();
	for (const candidate of raw)
		for (const form of [candidate, trimmed(candidate), balanced(candidate)])
			if (/[/.@]/u.test(form) && !bareScheme.test(form)) forms.add(form);
	return [...forms];
}

/** `link` without any of its trailing punctuation or closing brackets. */
function trimmed(link: string) {
	let end = link.length;
	while (end > 0 && trailing.includes(link[end - 1])) end--;
	return link.slice(0, end);
}

/** `link` without trailing punctuation, or a closing bracket that nothing in it opens. */
function balanced(link: string) {
	const open = new Map([...closers.values()].map((opener) => [opener, 0]));
	const close = new Map([...closers.keys()].map((closer) => [closer, 0]));
	for (const char of link) {
		const count = open.get(char) ?? close.get(char);
		if (count === undefined) continue;
		(open.has(char) ? open : close).set(char, count + 1);
	}
	let end = link.length;
	while (end > 0) {
		const char = link[end - 1];
		const opener = closers.get(char);
		if (opener) {
			const closed = close.get(char) ?? 0;
			if (closed <= (open.get(opener) ?? 0)) break;
			close.set(char, closed - 1);
		} else if (!trailing.includes(char)) break;
		end--;
	}
	return link.slice(0, end);
}
