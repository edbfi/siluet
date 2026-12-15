/**
 * The pattern pass for diagnostics and the report's pasted prompt (SPEC-diagnostics,
 * "Redaction at write time", item 4). It only finds spans; the caller merges them with
 * its own and replaces them once.
 */
export type Span = {
	start: number;
	end: number;
	label: string;
	/** A header value, which ends at a line break of the text the caller holds. */
	lineEnd?: true;
};

export type PatternOptions = {
	/** Keep a URL equal to a registered endpoint; no pattern span inside it applies. */
	keep?: (url: string) => boolean;
};

const schemeOrSlashes =
	/(?<![a-z\d+.-])[a-z][a-z\d+.-]*:\/\/|(?:https?|blob|file|data|mailto):|\/\//u;
const hostName = /(?:[\p{L}\p{M}\p{N}_-]+\.)+(?:xn--[a-z\d-]+|(?:\p{L}\p{M}*){2,})\.?/u;
// Hosts that start with a fixed spelling or a digit and stay short.
const fixedHost = /\d{1,3}(?:\.\d{1,3}){3}|localhost\.?|\[[a-f\d:.%]+\]/u;
const host = new RegExp(`${hostName.source}|${fixedHost.source}`, "u");
// A host name scan can start inside a run of combining marks and read the whole run, so it
// never starts after a mark. A fixed host and a single-label `host:port` read no marks, so one
// directly after an emoji variation selector (U+FE0F) or another mark is still a link.
const bareHost = new RegExp(
	String.raw`(?<![\p{L}\p{N}_.-])(?:www\.|(?:${fixedHost.source})(?=:\d+|[/?#])|\p{L}[\p{L}\p{N}_-]*(?=:\d+[/#?]))|(?<![\p{L}\p{M}\p{N}_.-])(?:${hostName.source})(?=:\d+|[/?#])`,
	"iu",
);
const sentencePunctuation = /[.,;:!?'"…\p{Pe}\p{Pf}]/u;
const authorityPunctuation = /[.,;:!?'"…*\p{Pe}\p{Pf}\p{Pd}]/u;
const literalHandleSuffix = /^\p{Pc}[\p{L}\p{M}\p{N}\p{Pc}-]*[.,;!'"…*\p{Pe}\p{Pf}]*$/u;
const authority = new RegExp(
	String.raw`^(?:(?:${host.source})(?::\d+)?|\p{L}[\p{L}\p{N}_-]*:\d+)(?=$|[\p{P}\p{S}])`,
	"iu",
);
const closingWrapper = new Map([
	['"', '"'],
	["'", "'"],
	["(", ")"],
	["<", ">"],
	["[", "]"],
	["{", "}"],
	["“", "”"],
	["‘", "’"],
	["«", "»"],
	["‹", "›"],
	["「", "」"],
]);
const ipv6Authority = /^(?:(?:[a-z][a-z\d+.-]*:)?\/\/(?:[^/?#]*@)?)?\[[a-f\d:.%]+\]/iu;
const linkStart = new RegExp(`(?:${schemeOrSlashes.source}|${bareHost.source})`, "iu");

/** Where a link starts and ends inside one whitespace-free token, or null. */
function linkSpan(token: string): { start: number; end: number } | null {
	let start = token.search(linkStart);
	const closingPunctuation = start < 0 ? authorityPunctuation : sentencePunctuation;
	if (start < 0) {
		const at = token.lastIndexOf("@");
		const colon = token.indexOf(":");
		if (colon < 0 || at <= colon) return null;
		const address = token.slice(at + 1);
		const match = authority.exec(address);
		if (!match) return null;
		// An empty password has the same spelling as a credit label before a handle.
		if (at === colon + 1 && literalHandleSuffix.test(address.slice(match[0].length))) return null;
		start = at + 1;
	}
	let prefix = token.slice(0, start);
	// A bare host can have user:password@ in front of it. Keep only its opening punctuation.
	if (prefix.endsWith("@")) prefix = /^[<'"*\p{Ps}\p{Pi}]*/u.exec(prefix)?.[0] ?? "";
	// In a bracketed IPv6 authority, the closing bracket belongs to the address.
	const hostEnd = start + (ipv6Authority.exec(token.slice(start))?.[0].length ?? 0);
	let end = token.length;
	while (
		end > hostEnd &&
		(closingPunctuation.test(token[end - 1]) || (token[end - 1] === ">" && prefix.endsWith("<")))
	)
		end--;
	// Trailing punctuation can itself be a private query value. Only a paired wrapper
	// provides a boundary between a query or fragment and the surrounding prose.
	if (end < token.length && /[?#]/u.test(token.slice(start))) {
		const closer = closingWrapper.get(prefix.slice(-1));
		const boundary = closer ? token.lastIndexOf(closer) : -1;
		end = boundary >= end ? boundary : token.length;
	}
	return { start: prefix.length, end };
}

/**
 * Links in free text, including schemeless, bare-host and `user:pass@` forms, through
 * their query and fragment. Spans are in order and never overlap.
 */
export function urlSpans(text: string): { start: number; end: number }[] {
	const spans: { start: number; end: number }[] = [];
	for (const token of text.matchAll(/\S+/gu)) {
		const span = linkSpan(token[0]);
		if (span) spans.push({ start: token.index + span.start, end: token.index + span.end });
	}
	return spans;
}

/**
 * A rejected result entry can be prose around one malformed URL. A space
 * in the decoded path need not end that URL. Only a paired wrapper gives
 * the signed suffix a boundary inside prose. Null means the provider fields
 * must be withheld. Ordinary prompt links keep their token-based matching.
 */
export function resultEntryUrl(value: string) {
	const text = value.trim();
	const suffix = text.search(/[?#]/u);
	if (suffix < 0) return text;
	const links = urlSpans(text);
	if (links.length > 1) return null;
	const trailing = sentencePunctuation.test(text.at(-1) ?? "") || text.endsWith(">");
	let start = links[0]?.start ?? -1;
	if (start === 0) {
		// In an unwrapped file value the field itself is the boundary.
		// A second clause or trailing prose can make it unknowable.
		if (/\s/u.test(text.slice(0, suffix)) && (/\s/u.test(text.slice(suffix)) || trailing))
			return null;
		return text;
	}
	if (start < 0) {
		// A malformed host may never match the link pattern.
		let opening = suffix - 1;
		while (opening >= 0 && !closingWrapper.has(text[opening])) opening--;
		if (opening < 0) return trailing || /\s/u.test(text) ? null : text;
		start = opening + 1;
	}
	const close = closingWrapper.get(text[start - 1]);
	if (!close) return null;
	const end = text.indexOf(close, start + (ipv6Authority.exec(text.slice(start))?.[0].length ?? 0));
	if (end <= suffix) return null;
	const tail = text.slice(end + 1);
	if (tail.includes(close) || /[?#]/u.test(tail) || /^[\p{L}\p{N}_]/u.test(tail)) return null;
	return text.slice(start, end).trim();
}

/** A placeholder this pass or the diagnostics redactor wrote. */
export const placeholder =
	/\[(?:URL|host|path|key|prompt|file name|token|email|number) hidden\]|Bearer \[hidden\]/gu;

// Also a quoted header name, as in a JSON-formatted header set.
// A forward match from the header name, not a lookbehind: V8 would re-run a lookbehind's `\s*`
// at every position, while this pattern only starts where "authorization" does.
const authorizationName = /\bauthorization["']?\s*[:=]\s*["']?/giu;
// A serialized header pair, as Headers entries (`["authorization","Basic …"]`) or flat
// rawHeaders (`"Authorization","Basic …"`) print it: a quoted name, a comma, then a quoted
// value that opens with an auth scheme. A list of header names alone never matches.
const authorizationPair =
	/(["'])authorization\1\s*,\s*(["'])(?=(?:basic|bearer|digest|token|aws4-hmac-sha256|negotiate)(?![\w-]))/giu;
// Also its percent-encoded and re-encoded spellings.
const bearer = /\bbearer(?:\s+|\+|%20|%2520)[^\s"',;&]+/giu;
const path =
	/(?<![\p{L}\p{N}_.~/@-])(?:~\/[^\s"'<>()]*|\/[^\s/"'<>()]+(?:\/[^\s/"'<>()]*)+|file:[^\s"'<>()]+)/gu;
const wordStart = /^[\p{L}\p{N}_]/u;
const pathOpening = /^(?:~\/|\/[^\s/"'<>()]|file:[^\s"'])/iu;

/**
 * Quoted absolute paths and `file:` URLs, which can hold spaces, through the closing quote:
 * one no word character follows, so an apostrophe inside a single-quoted path never ends it.
 * An unclosed one runs to the line break or the end of the text. Punctuation before that end
 * stays inside the span. A `/` path needs a second slash before its end. Each position's end
 * is found once, so the scan is linear.
 */
function quotedPathSpans(text: string, quote: string): Span[] {
	// The end of a path opening at each position: its closing quote, line break or the text end.
	const ends = new Int32Array(text.length + 1).fill(text.length);
	const slashes = new Int32Array(text.length + 1).fill(text.length);
	for (let i = text.length - 1; i >= 0; i--) {
		const c = text[i];
		const closes =
			c === "\n" || c === "\r" || (c === quote && !wordStart.test(text.slice(i + 1, i + 3)));
		ends[i] = closes ? i : ends[i + 1];
		slashes[i] = c === "/" ? i : slashes[i + 1];
	}
	const spans: Span[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== quote) continue;
		const start = i + 1;
		const opening = pathOpening.exec(text.slice(start, start + 7))?.[0];
		if (!opening) continue;
		const end = ends[start];
		if (text[start] === "/" && slashes[start + 1] >= end) continue;
		spans.push({ start, end, label: "[path hidden]" });
		i = end;
	}
	return spans;
}
const tokenRun =
	/(?<![A-Za-z0-9+/=_-])(?:sk-[A-Za-z0-9_-]{8,}|[A-Za-z0-9+/=_-]{24,})(?![A-Za-z0-9+/=_-])/gu;
// Anchored at the start of a run, so a long word is scanned once.
const email = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// A digit run inside a hyphenated identifier, such as a UUID, is not a phone number.
const phone =
	/(?<![\p{L}\p{N}_.,]|[\p{L}\p{N}]-)\+?\(?\d[\d\s().-]{5,}\d(?![\p{L}\p{N}_]|-[\p{L}\p{N}])/gu;

const secretSegment = (run: string) =>
	run.startsWith("sk-") ||
	run
		.split(/[-_]/u)
		.some((part) => part.length >= 16 && /\d/u.test(part) && /[A-Za-z]/u.test(part));

/** `value` without its trailing sentence punctuation, found in one backward step. */
function withoutTrailingPunctuation(value: string) {
	let end = value.length;
	while (end > 0 && ".,;:!?".includes(value[end - 1])) end--;
	return value.slice(0, end);
}

/**
 * Everything after each Authorization header name, however far it is padded, to the header's
 * end: the unescaped quote that closes a quoted value, as in a JSON or repr header set, or
 * else the line break. Any scheme, parameter list or header-like text inside goes with it.
 * A serialized header pair's value is hidden through its closing quote. Every name is a
 * candidate of its own, so a value that runs past another name never hides that name's own
 * value, and the spans merge later. Each end is read from arrays built in one backward pass,
 * so the scan stays linear.
 */
function authorizationSpans(text: string): Span[] {
	const names = [...text.matchAll(authorizationName), ...text.matchAll(authorizationPair)];
	if (names.length === 0) return [];
	// A quote is escaped when an odd run of backslashes comes right before it.
	const escapedAt = new Uint8Array(text.length);
	for (let i = 0, run = 0; i < text.length; i++) {
		escapedAt[i] = run % 2;
		run = text[i] === "\\" ? run + 1 : 0;
	}
	const line = new Int32Array(text.length + 1).fill(text.length);
	const double = new Int32Array(text.length + 1).fill(text.length);
	const single = new Int32Array(text.length + 1).fill(text.length);
	for (let i = text.length - 1; i >= 0; i--) {
		const c = text[i];
		const escaped = escapedAt[i] === 1;
		line[i] = c === "\n" || c === "\r" ? i : line[i + 1];
		double[i] = c === '"' && !escaped ? i : double[i + 1];
		single[i] = c === "'" && !escaped ? i : single[i + 1];
	}
	return names.flatMap((name) => {
		const start = name.index + name[0].length;
		const quote = name[0].at(-1);
		const closing = quote === '"' ? double[start] : quote === "'" ? single[start] : text.length;
		const end = Math.min(line[start], closing);
		return end > start ? [{ start, end, label: "Bearer [hidden]", lineEnd: true as const }] : [];
	});
}

function collect(
	text: string,
	pattern: RegExp,
	label: string,
	accept?: (match: string) => boolean,
) {
	const spans: Span[] = [];
	for (const match of text.matchAll(pattern)) {
		const value = label === "[path hidden]" ? withoutTrailingPunctuation(match[0]) : match[0];
		if (accept && !accept(value)) continue;
		spans.push({ start: match.index, end: match.index + value.length, label });
	}
	return spans;
}

const digitCount = (value: string) => value.replace(/\D/gu, "").length;

/** Every pattern span in `text`, unmerged, in no particular order. */
export function findPatternSpans(text: string, { keep }: PatternOptions = {}): Span[] {
	const kept: { start: number; end: number }[] = [];
	const links: Span[] = [];
	for (const span of urlSpans(text)) {
		if (keep?.(text.slice(span.start, span.end))) kept.push(span);
		else links.push({ ...span, label: "[URL hidden]" });
	}
	// Ties keep the earlier kind's label, so `file:` reads as a path.
	const spans = [
		...authorizationSpans(text),
		...collect(text, bearer, "Bearer [hidden]"),
		...quotedPathSpans(text, '"'),
		...quotedPathSpans(text, "'"),
		...collect(text, path, "[path hidden]"),
		...links,
		...collect(text, tokenRun, "[token hidden]", secretSegment),
		...collect(text, email, "[email hidden]"),
		...collect(text, phone, "[number hidden]", (value) => {
			const digits = digitCount(value);
			return digits >= 7 && digits <= 15;
		}),
	];
	// Only a span wholly inside a kept endpoint is dropped. One that overlaps or holds an
	// endpoint, such as an Authorization value quoting it, still applies. Kept endpoints are
	// in order and never overlap, so one walk over the spans by start finds, for each span,
	// the only endpoint that can hold it. The spans keep their order, which breaks label ties.
	const insideKept = new Uint8Array(spans.length);
	if (kept.length > 0) {
		const byStart = spans.map((_, i) => i).sort((a, b) => spans[a].start - spans[b].start);
		let link = 0;
		for (const i of byStart) {
			const span = spans[i];
			while (link + 1 < kept.length && kept[link + 1].start <= span.start) link++;
			const holder = kept[link];
			insideKept[i] = Number(
				span.label !== "[URL hidden]" && span.start >= holder.start && span.end <= holder.end,
			);
		}
	}
	return spans.filter((_, i) => !insideKept[i]);
}

/**
 * Merge overlapping or touching spans into one, labeled by its longest member. A span
 * inside a placeholder already in the text is dropped; one that overlaps it takes it in.
 */
export function mergeSpans(text: string, spans: readonly Span[]): Span[] {
	const placeholders = [...text.matchAll(placeholder)].map((match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));
	const adjusted: (Span & { order: number; length: number })[] = [];
	spans.forEach((span, order) => {
		let { start, end } = span;
		for (const held of placeholders) {
			if (start >= held.start && end <= held.end) return;
			if (start < held.end && end > held.start) {
				start = Math.min(start, held.start);
				end = Math.max(end, held.end);
			}
		}
		if (end > start)
			adjusted.push({ start, end, label: span.label, order, length: span.end - span.start });
	});
	adjusted.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: (Span & { order: number; length: number })[] = [];
	for (const span of adjusted) {
		const last = merged.at(-1);
		if (last && span.start <= last.end) {
			last.end = Math.max(last.end, span.end);
			if (span.length > last.length || (span.length === last.length && span.order < last.order)) {
				last.label = span.label;
				last.length = span.length;
				last.order = span.order;
			}
		} else merged.push({ ...span });
	}
	return merged.map(({ start, end, label }) => ({ start, end, label }));
}

/** Replace merged spans with their labels. */
export function applySpans(text: string, spans: readonly Span[]) {
	let out = "";
	let at = 0;
	for (const span of spans) {
		out += text.slice(at, span.start) + span.label;
		at = span.end;
	}
	return out + text.slice(at);
}

/** Merged pattern spans of `text`. */
export const patternSpans = (text: string, options?: PatternOptions) =>
	mergeSpans(text, findPatternSpans(text, options));

/** The pattern pass alone, as the browser runs it on a pasted prompt. */
export const redactPatterns = (text: string, options?: PatternOptions) =>
	applySpans(text, patternSpans(text, options));

/** Cut at a code-point boundary within the limits, never inside a placeholder. */
export function truncate(text: string, { bytes = Infinity, chars = Infinity }) {
	let used = 0;
	let count = 0;
	let cut = text.length;
	for (let i = 0; i < text.length; ) {
		const point = text.codePointAt(i) ?? 0;
		const width = point > 0xffff ? 2 : 1;
		const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
		if (used + size > bytes || count + 1 > chars) {
			cut = i;
			break;
		}
		used += size;
		count++;
		i += width;
	}
	if (cut === text.length) return { text, cut: false };
	for (const match of text.matchAll(placeholder))
		if (match.index < cut && cut < match.index + match[0].length) cut = match.index;
	return { text: text.slice(0, cut), cut: true };
}
