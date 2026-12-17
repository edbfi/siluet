import { domainToUnicode } from "node:url";
import {
	applySpans,
	findPatternSpans,
	mergeSpans,
	resultEntryUrl,
	type Span,
	truncate,
	urlSpans,
} from "../../../shared/diagnostics/patterns";
import { isTaskId } from "../../providers/image-job";
import { endpointPaths, isRegisteredEndpoint, recognizedCodes } from "./endpoints";

/** The call's sensitive values (SPEC-diagnostics, "Redaction at write time", item 3). */
export type Sensitive = {
	credential?: string | null;
	/** Every free-text input: prompt, negative prompt and any other text field. */
	texts?: readonly string[];
	/** Every user and hosted URL. */
	urls?: readonly string[];
	/** Every result link, including rejected files and alternates. Null if unavailable. */
	resultUrls?: readonly string[] | null;
	filenames?: readonly string[];
	/**
	 * False when the call sent free text the redactor no longer holds, as for a status
	 * read after the prompt left memory.
	 */
	textHeld?: boolean;
	/** Provider IDs verified earlier in the same job. */
	verifiedIds?: ReadonlySet<string>;
};

export const codeShape = /^[A-Za-z0-9_.-]{1,64}$/u;

// Normalized view: NFC, case-folded, whitespace collapsed, control characters dropped, with a
// map from each normalized character back to its source span (item 5).

type View = { text: string; from: number[]; to: number[]; cluster: number[] };
const whitespace = /^\s+$/u;

const ascii = /^\p{ASCII}*$/u;
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
// Lower, upper, lower folds ß and ẞ to ss; NFC per grapheme composes decomposed Hangul.
const foldCase = (value: string) =>
	value.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();

function normalize(original: string): View {
	const out: string[] = [];
	const view: View = { text: "", from: [], to: [], cluster: [] };
	let id = 0;
	const emit = (value: string, start: number, end: number) => {
		for (let k = 0; k < value.length; k++) {
			out.push(value[k]);
			view.from.push(start);
			view.to.push(end);
			view.cluster.push(id);
		}
	};
	const space = (start: number, end: number) => {
		if (out.at(-1) === " ") view.to[out.length - 1] = end;
		else emit(" ", start, end);
	};
	if (ascii.test(original)) {
		for (let i = 0; i < original.length; i++) {
			id++;
			const code = original.charCodeAt(i);
			if (code === 32 || (code >= 9 && code <= 13)) space(i, i + 1);
			else if (code >= 32 && code !== 127)
				emit(code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : original[i], i, i + 1);
		}
	} else
		for (const { segment, index } of graphemes.segment(original)) {
			id++;
			const end = index + segment.length;
			if (whitespace.test(segment)) space(index, end);
			else emit(foldCase(segment.replace(/\p{Cc}/gu, "")), index, end);
		}
	view.text = out.join("");
	return view;
}

type Found = { start: number; end: number; label: string } | "ambiguous";

function original(view: View, start: number, end: number, label: string): Found {
	if (start > 0 && view.cluster[start - 1] === view.cluster[start]) return "ambiguous";
	if (end < view.text.length && view.cluster[end - 1] === view.cluster[end]) return "ambiguous";
	return { start: view.from[start], end: view.to[end - 1], label };
}

// Whole code points, so a supplementary letter beside a match counts as one.
const wordBefore = /[\p{L}\p{N}_]$/u;
const wordAfter = /^[\p{L}\p{N}_]/u;
const pathCharacter = /[a-z0-9._~%/-]/u;
type Boundary = "none" | "word" | "path";

function bounded(text: string, start: number, end: number, boundary: Boundary) {
	if (boundary === "none") return true;
	if (boundary === "word")
		return (
			!wordBefore.test(text.slice(Math.max(0, start - 2), start)) &&
			!wordAfter.test(text.slice(end, end + 2))
		);
	const before = text[start - 1] ?? "";
	const after = text[end] ?? "";
	// A `.` touches only when another path character follows it.
	const touchesAfter =
		after === "." ? pathCharacter.test(text[end + 1] ?? "") : pathCharacter.test(after);
	return !pathCharacter.test(before) && !touchesAfter;
}

function occurrences(view: View, needle: string, label: string, boundary: Boundary) {
	const found: Found[] = [];
	if (!needle) return found;
	for (let at = view.text.indexOf(needle); at >= 0; at = view.text.indexOf(needle, at + 1))
		if (bounded(view.text, at, at + needle.length, boundary))
			found.push(original(view, at, at + needle.length, label));
	return found;
}

function safeDecode(value: string) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * A value's decoded, JSON-escaped and percent-encoded spellings. An isolated surrogate, as a
 * provider's JSON can carry, cannot be percent-encoded: those spellings use U+FFFD, as a URL
 * parser would, so the event is still written.
 */
function spellings(value: string) {
	const whole = value.toWellFormed();
	const encoded = encodeURIComponent(whole);
	return [
		...new Set([
			value,
			safeDecode(value),
			JSON.stringify(value).slice(1, -1),
			encoded,
			encodeURI(whole),
			encodeURIComponent(encoded),
		]),
	];
}

type Known = { value: string; label: string; boundary: Boundary };

/** The host as `raw` spells it, before the URL parser punycodes or lowercases it. */
function rawHost(raw: string, hostname: string) {
	const host =
		/^(?:[a-z][a-z\d+.-]*:)?(?:\/\/)?(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/iu.exec(raw)?.[1] ?? "";
	try {
		return new URL(`https://${host}`).hostname === hostname ? host : "";
	} catch {
		return "";
	}
}

/**
 * Start from the wire spelling, even if URL validation failed. A fragment can
 * itself contain parameters. Check both literal plus and form-decoded space.
 */
function linkParameters(raw: string, short?: Set<string>) {
	const values = new Set<string>();
	const bare = (value: string) => {
		if (!value) return true;
		// Classify after decoding. Otherwise %51%37%39 would add Q79 as a
		// replacement, even though its bare echo must withhold the field.
		const forms = anyEscape.test(value) ? projections(value)?.map((p) => p.text) : [value];
		// Result links must withhold ambiguous values. Input links ignore short
		// values and keep scanning other parameters when decoding hits its limit.
		if (!forms) return !short;
		const target = forms.some((form) => [...form].length < 8) ? short : values;
		for (const form of forms) target?.add(form);
		return true;
	};
	const suffix = (part: string) => {
		if (part.length < 2) return true;
		const body = part.slice(1);
		// Only result links treat short pairs and their delimiters as sensitive.
		if (short) {
			values.add(part);
			if (/[=&]/u.test(body)) values.add(body);
		}
		for (const pair of body.split("&")) {
			const equal = pair.indexOf("=");
			if (short && equal >= 0) values.add(pair);
			if (!bare(pair.slice(equal + 1))) return false;
		}
		return true;
	};
	const hash = raw.indexOf("#");
	const before = hash < 0 ? raw : raw.slice(0, hash);
	const query = before.indexOf("?");
	const fragment = hash < 0 ? "" : raw.slice(hash);
	const inner = fragment.indexOf("?");
	for (const part of [
		query < 0 ? "" : before.slice(query),
		fragment,
		inner < 0 ? "" : fragment.slice(inner),
	]) {
		if (!suffix(part) || (part.includes("+") && !suffix(part.replaceAll("+", " ")))) return null;
	}
	return values;
}

function urlParts(raw: string, result: boolean): Known[] {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		try {
			url = new URL(`https://${raw}`);
		} catch {
			return [{ value: raw, label: "[URL hidden]", boundary: "none" }];
		}
	}
	const parts: Known[] = [
		{ value: raw, label: "[URL hidden]", boundary: "none" },
		{ value: url.hostname, label: "[host hidden]", boundary: "none" },
		{ value: url.host, label: "[host hidden]", boundary: "none" },
		// A non-Latin host also counts as Unicode and as the raw URL spells it.
		{ value: domainToUnicode(url.hostname), label: "[host hidden]", boundary: "none" },
		{ value: rawHost(raw, url.hostname), label: "[host hidden]", boundary: "none" },
	];
	const path = url.pathname;
	if (path !== "/") {
		parts.push({ value: path, label: "[path hidden]", boundary: "none" });
		const bare = path.slice(1);
		if (bare && bare !== path && !endpointPaths.has(bare))
			parts.push({ value: bare, label: "[path hidden]", boundary: "path" });
		for (const segment of path.split("/"))
			if (segment.length >= 16)
				parts.push({ value: segment, label: "[URL hidden]", boundary: "none" });
	}
	if (url.username) parts.push({ value: url.username, label: "[URL hidden]", boundary: "none" });
	if (url.password) parts.push({ value: url.password, label: "[URL hidden]", boundary: "none" });
	if (result) return parts;
	// Count decoded code points before case folding can expand them (ß to ss).
	// Keep the wire spelling too, as spellings() matches both forms.
	const inputValue = (value: string) => {
		if ([...safeDecode(value).trim()].length >= 8)
			parts.push({ value, label: "[URL hidden]", boundary: "none" });
	};
	// URLSearchParams may leave a JSON escape after decoding a percent escape.
	// Keep each bounded spelling even if a different component is over-encoded.
	const inputForms = (value: string) =>
		anyEscape.test(value) || control.test(value)
			? projectionPasses(value).all.map(({ text }) => text)
			: [value];
	for (const value of url.searchParams.values())
		for (const form of inputForms(value)) inputValue(form);
	if (url.hash.length > 8) {
		// A fragment may carry its own query or name-value pairs. Cover a token
		// echoed by itself, including when the delimiters were percent-encoded.
		for (const hash of inputForms(url.hash)) {
			inputValue(hash.slice(1));
			if (!/[?=&]/u.test(hash)) continue;
			for (const value of linkParameters(hash) ?? []) inputValue(value);
		}
	}
	return parts;
}

/**
 * The sensitive values a text field and a provider value are checked against, folded once
 * per event and dropped with it.
 */
export type Secrets = {
	known: { needle: string; label: string; boundary: Boundary }[];
	short: string[];
	resultsHeld: boolean;
	inputs: Input[];
	held: boolean;
	verified: ReadonlySet<string>;
	/** A known value holds `\` or `%`, so its own text can read as an escape. */
	escapable: boolean;
};

/** Discover links and their delimiters using the same two decoding passes as provider text. */
export function resultLinkForms(value: string) {
	if (!anyEscape.test(value) && !control.test(value)) return [value];
	return projections(value)?.map(({ text }) => text) ?? null;
}

export function secrets(sensitive: Sensitive = {}, dataDirectory?: string | null): Secrets {
	const known: Known[] = [];
	const add = (value: string | null | undefined, label: string, boundary: Boundary = "none") => {
		if (value) known.push({ value, label, boundary });
	};
	add(sensitive.credential, "[key hidden]");
	const short = new Set<string>();
	for (const url of sensitive.urls ?? []) known.push(...urlParts(url, false));
	let resultsHeld = sensitive.resultUrls !== null;
	const results = new Set(sensitive.resultUrls);
	for (const url of results) {
		// Encoded delimiters can occur alongside literal ones in a rejected field.
		const decodedUrls = resultLinkForms(url);
		if (!decodedUrls) {
			resultsHeld = false;
			break;
		}
		// Keep the full spelling as well as a bounded embedded URL. Otherwise
		// punctuation after the URL becomes part of the final bare value.
		const candidates = new Set(decodedUrls);
		for (const form of decodedUrls) {
			const embedded = resultEntryUrl(form);
			if (embedded === null) {
				resultsHeld = false;
				break;
			}
			candidates.add(embedded);
		}
		if (!resultsHeld) break;
		for (const raw of candidates) {
			const parts = linkParameters(raw, short);
			if (!parts) {
				resultsHeld = false;
				break;
			}
			known.push(...urlParts(raw, true));
			for (const part of parts) add(part, "[URL hidden]");
		}
	}
	for (const name of sensitive.filenames ?? []) add(name, "[file name hidden]");
	add(dataDirectory, "[path hidden]");
	const texts = (sensitive.texts ?? []).filter((text) => text.trim().length > 0);
	const fold = (values: string[]) =>
		[...new Set(values.map((value) => normalize(value).text.trim()))].filter(Boolean);
	// A repeated signature or host contributes one search regardless of the file count.
	const needles = new Map<string, Secrets["known"][number]>();
	for (const { value, label, boundary } of known)
		for (const needle of fold(spellings(value))) {
			const key = `${boundary}:${needle}`;
			if (!needles.has(key)) needles.set(key, { needle, label, boundary });
		}
	return {
		known: [...needles.values()],
		resultsHeld,
		short: fold([...short].flatMap(spellings)),
		inputs: texts.flatMap((text) => fold(spellings(text)).map((input) => ({ input }))),
		held: sensitive.textHeld ?? true,
		verified: sensitive.verifiedIds ?? new Set(),
		escapable: known.some(({ value }) => /[\\%]/u.test(value)),
	};
}

/** Each exact occurrence of a known value; only a URL's slashless path needs a boundary. */
function knownSpans(view: View, secret: Secrets): Found[] {
	const found: Found[] = [];
	// Distinct, heavily overlapping signatures can produce more spans than
	// characters many times over. Treat that field as ambiguous, keeping
	// temporary storage proportional to the read.
	for (const { needle, label, boundary } of secret.known) {
		for (const match of occurrences(view, needle, label, boundary)) {
			found.push(match);
			if (found.length > 2 * view.text.length) return ["ambiguous"];
		}
	}
	return found;
}

type Word = { word: string; start: number; end: number };
const words = (text: string): Word[] =>
	[...text.matchAll(/[\p{L}\p{N}_]+/gu)].map((match) => ({
		word: match[0],
		start: match.index,
		end: match.index + match[0].length,
	}));

const run = 24;

/**
 * One folded spelling of a free-text input. Its 24-character runs and its word automaton are
 * built on first use and kept for the rest of the event.
 */
type Input = {
	input: string;
	runs?: ReadonlySet<string>;
	automaton?: WordAutomaton;
};

export type WordAutomaton = { runs(text: readonly string[]): number[] };

/**
 * A suffix automaton of the input's words, added in reverse, so one backward walk over a text's
 * words gives, for each word, the longest run of consecutive input words that starts there.
 * Building and walking take time linear in the word counts, however repetitive either is.
 */
export function wordAutomaton(input: readonly string[]): WordAutomaton {
	const next: Map<string, number>[] = [new Map()];
	const link = [-1];
	const length = [0];
	let last = 0;
	for (let i = input.length - 1; i >= 0; i--) {
		const word = input[i];
		const state = next.push(new Map()) - 1;
		length.push(length[last] + 1);
		link.push(0);
		let p = last;
		while (p >= 0 && !next[p].has(word)) {
			next[p].set(word, state);
			p = link[p];
		}
		if (p >= 0) {
			const q = next[p].get(word) as number;
			if (length[p] + 1 === length[q]) link[state] = q;
			else {
				const clone = next.push(new Map(next[q])) - 1;
				length.push(length[p] + 1);
				link.push(link[q]);
				while (p >= 0 && next[p].get(word) === q) {
					next[p].set(word, clone);
					p = link[p];
				}
				link[q] = clone;
				link[state] = clone;
			}
		}
		last = state;
	}
	return {
		runs(text) {
			const runs: number[] = new Array(text.length).fill(0);
			let state = 0;
			let matched = 0;
			for (let i = text.length - 1; i >= 0; i--) {
				while (state > 0 && !next[state].has(text[i])) {
					state = link[state];
					matched = length[state];
				}
				const to = next[state].get(text[i]);
				if (to === undefined) {
					state = 0;
					matched = 0;
				} else {
					state = to;
					matched++;
				}
				runs[i] = matched;
			}
			return runs;
		},
	};
}

function runsOf(entry: Input) {
	if (!entry.runs) {
		const runs = new Set<string>();
		for (let i = 0; i + run <= entry.input.length; i++) runs.add(entry.input.slice(i, i + run));
		entry.runs = runs;
	}
	return entry.runs;
}

function automatonOf(entry: Input) {
	entry.automaton ??= wordAutomaton(words(entry.input).map(({ word }) => word));
	return entry.automaton;
}

/** Check even malformed acknowledgement IDs before submitted text or media leaves memory. */
export function echoesPrivateInput(
	id: string,
	credential: string,
	texts: readonly string[],
	media: readonly string[],
	prefixes: readonly string[],
	expandedDecimal = false,
) {
	// A bare URL credential can be much shorter than a prose excerpt. Include links
	// typed into a prompt or other text field alongside the explicit media inputs.
	const urls = texts.flatMap((text) =>
		urlSpans(text).map(({ start, end }) => text.slice(start, end)),
	);
	const secret = secrets({ credential, texts: [...texts, ...media], urls: [...media, ...urls] });
	// A malformed ID can still expose submitted text. Compare every bounded
	// decoding pass, without treating an unrelated escape as evidence of an echo.
	const forms = anyEscape.test(id) || control.test(id) ? projectionPasses(id).all : [{ text: id }];
	return forms.some(({ text }) => {
		const view = normalize(text);
		if (knownSpans(view, secret).length) return true;
		// A computed minus sign belongs to the number. It is never a task ID separator.
		if (expandedDecimal) return echoSpans(view, secret, true, true).length > 0;
		const candidate = view.text.trim();
		// A task ID can wrap a short input between separators. Skip the provider's
		// own prefix so a prompt like "video" doesn't invalidate every video_ ID.
		const payload = candidate.slice(
			prefixes.find((prefix) => candidate.startsWith(prefix))?.length ?? 0,
		);
		return (
			secret.inputs.some(
				({ input }) =>
					input.length < 8 &&
					new RegExp(`(?:^|[-_])${RegExp.escape(input)}(?:[-_]|$)`).test(payload),
			) || echoSpans(view, secret, true).length > 0
		);
	});
}

/** Echoed input (item 5): 24-character runs, whole short inputs and, optionally, word runs. */
function echoSpans(view: View, secret: Secrets, excerpts: boolean, expandedDecimal = false) {
	const found: Found[] = [];
	const label = "[prompt hidden]";
	const textWords = excerpts ? words(view.text) : [];
	const sequence = textWords.map(({ word }) => word);
	// Characters in the text's words before each word, so a run's length is one subtraction.
	const before = [0];
	for (const { word } of textWords) before.push(before[before.length - 1] + word.length);
	for (const entry of secret.inputs) {
		const { input } = entry;
		// Only Siluet’s decimal expansion can introduce a prefix that was never
		// sent. Require equality there for short standalone numeric prompts.
		if (
			expandedDecimal &&
			input.length < run &&
			/^[-+]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(input) &&
			input !== view.text
		)
			continue;
		if (input.length < run)
			found.push(...occurrences(view, input, label, input.length >= 8 ? "none" : "word"));
		else if (view.text.length >= run) {
			const runs = runsOf(entry);
			let start = -1;
			let end = -1;
			for (let i = 0; i + run <= view.text.length; i++) {
				if (!runs.has(view.text.slice(i, i + run))) continue;
				if (i <= end) end = i + run;
				else {
					if (start >= 0) found.push(original(view, start, end, label));
					start = i;
					end = i + run;
				}
			}
			if (start >= 0) found.push(original(view, start, end, label));
		}
		if (textWords.length < 2) continue;
		// A run's characters grow with its words, so the longest run from a word qualifies
		// whenever any run from it does.
		const runs = automatonOf(entry).runs(sequence);
		for (let i = 0; i < textWords.length; i++) {
			const k = runs[i];
			if (k >= 2 && before[i + k] - before[i] >= 8)
				found.push(original(view, textWords[i].start, textWords[i + k - 1].end, label));
		}
	}
	return found;
}

// ---------------------------------------------------------------------------------------------
// Text fields (steps 4 and 5).

const strippable = /[^\P{Cc}\s]/u;
const control = /\p{Cc}/u;
const lineControl = /[\t\n\v\f\r]/u;
type Projection = { text: string; from: number[]; to: number[] };

/** `source` without the characters `drop` matches, still mapped to the original. */
function without(source: Projection, drop: RegExp): Projection {
	const out: Projection = { text: "", from: [], to: [] };
	for (let i = 0; i < source.text.length; i++) {
		if (drop.test(source.text[i])) continue;
		out.text += source.text[i];
		out.from.push(source.from[i]);
		out.to.push(source.to[i]);
	}
	return out;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const escapeStart = /\\["\\/bfnrtu]/u;
const anyEscape = /%[0-9a-f]{2}|\\["\\/bfnrtu]/iu;

/** The byte `%XX` at `at` spells, or -1. */
function byteAt(text: string, at: number) {
	if (text[at] !== "%") return -1;
	const hex = text.slice(at + 1, at + 3);
	return /^[0-9a-f]{2}$/iu.test(hex) ? Number.parseInt(hex, 16) : -1;
}

/** The length of the UTF-8 sequence a lead byte starts, or 0 for a byte that starts none. */
const sequenceLength = (lead: number) =>
	lead < 0x80 ? 1 : lead < 0xc2 ? 0 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : lead < 0xf5 ? 4 : 0;

/** The UTF-16 unit a `\uXXXX` escape at `at` spells, or -1. */
function unitAt(text: string, at: number) {
	if (text[at] !== "\\" || text[at + 1] !== "u") return -1;
	const hex = text.slice(at + 2, at + 6);
	return /^[0-9a-f]{4}$/iu.test(hex) ? Number.parseInt(hex, 16) : -1;
}

const simpleEscapes = new Map([
	['"', '"'],
	["\\", "\\"],
	["/", "/"],
	["b", "\b"],
	["f", "\f"],
	["n", "\n"],
	["r", "\r"],
	["t", "\t"],
]);

/** Decode the `\uXXXX` escape at `at`, a surrogate pair as one character, or return null. */
function unicodeEscape(text: string, at: number) {
	const unit = unitAt(text, at);
	if (unit < 0 || (unit >= 0xdc00 && unit <= 0xdfff)) return null;
	if (unit < 0xd800 || unit > 0xdbff) return { value: String.fromCharCode(unit), end: at + 6 };
	const low = unitAt(text, at + 6);
	if (low < 0xdc00 || low > 0xdfff) return null;
	return { value: String.fromCharCode(unit, low), end: at + 12 };
}

/**
 * Decode the JSON string escape at `at`, or return null. A backslash pair is one backslash,
 * so it never starts an escape; a re-escaped `\\u00e9` decodes over the two passes. A lone
 * surrogate stays as written.
 */
function jsonEscape(text: string, at: number) {
	if (text[at] !== "\\") return null;
	const simple = simpleEscapes.get(text[at + 1]);
	return simple === undefined ? unicodeEscape(text, at) : { value: simple, end: at + 2 };
}

/**
 * Decode, left to right, each `%XX` sequence that forms one UTF-8 character and each JSON
 * string escape, mapped to its own sequence. Each step reads a fixed width, so a long
 * backslash run is consumed in pairs, once. A byte that starts or continues no valid
 * character stays as written, so one invalid byte never keeps the valid sequences around
 * it encoded. A `literal` decoding reads only `\uXXXX` escapes and keeps every other
 * backslash as written, so a known value's literal `\n` still matches beside an encoded
 * character.
 */
function decoded(source: Projection, literal = false): Projection {
	const out: Projection = { text: "", from: [], to: [] };
	const push = (value: string, from: number, to: number) => {
		out.text += value;
		for (let i = 0; i < value.length; i++) {
			out.from.push(from);
			out.to.push(to);
		}
	};
	for (let i = 0; i < source.text.length; ) {
		const unit = (literal ? unicodeEscape : jsonEscape)(source.text, i);
		if (unit) {
			push(unit.value, source.from[i], source.to[unit.end - 1]);
			i = unit.end;
			continue;
		}
		const lead = byteAt(source.text, i);
		const size = lead < 0 ? 0 : sequenceLength(lead);
		const bytes = size ? [lead] : [];
		while (bytes.length > 0 && bytes.length < size) {
			const next = byteAt(source.text, i + 3 * bytes.length);
			if (next < 0x80 || next > 0xbf) break;
			bytes.push(next);
		}
		if (size && bytes.length === size) {
			let decoded: string | null = null;
			try {
				// Fatal decoding refuses overlong forms and surrogates.
				decoded = utf8.decode(Uint8Array.from(bytes));
			} catch {}
			if (decoded !== null) {
				push(decoded, source.from[i], source.to[i + 3 * size - 1]);
				i += 3 * size;
				continue;
			}
		}
		push(source.text[i], source.from[i], source.to[i]);
		i++;
	}
	return out;
}

/**
 * The text with its control characters stripped, then decoded once and twice, each pass
 * decoding percent and JSON string escapes together. A stage holding a tab, newline or
 * other line control also counts without it, and each decoding pass starts from both, so
 * neither a raw nor a decoded control character splits a match or an escape, while words it
 * separates still read as words. That is at most 2, 4 and 8 projections per stage. Flag
 * when a third pass would still decode something new, but keep the bounded projections
 * for finding input URL components. Within the same two passes, either pass can instead decode
 * percent and `\uXXXX` escapes alone, keeping other backslash sequences as written, so a
 * literal `\n` in a known value still matches beside an encoded character. Those
 * projections are added only where they differ, which needs a backslash sequence.
 */
function projectionPasses(text: string) {
	// One entry per UTF-16 code unit, as every offset here counts them.
	const identity: Projection = {
		text,
		from: Array.from({ length: text.length }, (_, i) => i),
		to: Array.from({ length: text.length }, (_, i) => i + 1),
	};
	const all: Projection[] = [];
	const fresh = (stage: Projection[]) => {
		const found: Projection[] = [];
		for (const projection of stage)
			for (const variant of [
				without(projection, strippable),
				...(lineControl.test(projection.text) ? [without(projection, control)] : []),
			])
				if (![...all, ...found].some((other) => other.text === variant.text)) found.push(variant);
		return found;
	};
	const add = (stage: Projection[]) => {
		const added = fresh(stage);
		all.push(...added);
		return added;
	};
	const pending = (stage: Projection[]) =>
		stage.some(({ text }) => text.includes("%") || escapeStart.test(text));
	const full = (projection: Projection) => decoded(projection);
	const literal = (projection: Projection) => decoded(projection, true);
	const stages = [add([identity])];
	for (let pass = 0; pass < 2 && pending(stages[pass]); pass++)
		stages.push(add(stages[pass].map(full)));
	const last = stages[stages.length - 1];
	const overLimit = pending(last) && fresh(last.map(full)).length > 0;
	if (stages.length > 1) {
		const once = add(stages[0].map(literal));
		add([
			...once.flatMap((projection) => [literal(projection), full(projection)]),
			...stages[1].map(literal),
		]);
	}
	return { all, overLimit };
}

// Provider text and result links require complete decoding within the budget.
function projections(text: string): Projection[] | null {
	const { all, overLimit } = projectionPasses(text);
	return overLimit ? null : all;
}

type TextResult = { text: string; withheld: false; cut: boolean } | { withheld: true };

export function redactText(
	text: string,
	secret: Secrets,
	{
		excerpts,
		bytes,
		chars,
		provider = true,
	}: { excerpts: boolean; bytes?: number; chars?: number; provider?: boolean },
): TextResult {
	// Every pass runs on the text with control characters stripped, and again on it
	// decoded twice, each mapped back to the original.
	if (provider && !secret.resultsHeld) return { withheld: true };
	const projected = projections(text);
	if (!projected) return { withheld: true };
	const spans: Span[] = [];
	// Spans that account for an escape: only a complete known value.
	const accounted: Span[] = [];
	// A projection without line controls joins lines, so a header value ends at the original
	// text's next line break: the next line's text is not part of the credential.
	let breaks: Int32Array | undefined;
	const lineBreak = (at: number) => {
		if (!breaks) {
			breaks = new Int32Array(text.length + 1).fill(text.length);
			for (let i = text.length - 1; i >= 0; i--)
				breaks[i] = text[i] === "\n" || text[i] === "\r" ? i : breaks[i + 1];
		}
		return breaks[at];
	};
	for (const projection of projected) {
		const back = (start: number, end: number, label: string) => ({
			start: projection.from[start],
			end: projection.to[end - 1],
			label,
		});
		for (const span of findPatternSpans(projection.text, { keep: isRegisteredEndpoint })) {
			const mapped = back(span.start, span.end, span.label);
			if (span.lineEnd) mapped.end = Math.min(mapped.end, lineBreak(mapped.start));
			if (mapped.end > mapped.start) spans.push(mapped);
		}
		const view = normalize(projection.text);
		for (const found of knownSpans(view, secret)) {
			if (found === "ambiguous") return { withheld: true };
			spans.push(back(found.start, found.end, found.label));
			accounted.push(spans[spans.length - 1]);
		}
		for (const found of secret.held ? echoSpans(view, secret, excerpts) : []) {
			if (found === "ambiguous") return { withheld: true };
			spans.push(back(found.start, found.end, found.label));
		}
	}
	// A known value holding `\` or `%` can read as an escape itself, so a projection that
	// decodes another character also decodes its own text. An escape sequence outside every
	// complete known value may then belong to an occurrence no projection matched, so the
	// field is withheld. Pattern spans, a link included, can cover part of that occurrence
	// and leave the rest visible, so they do not count.
	if (
		secret.escapable &&
		anyEscape.test(applySpans(text, mergeSpans(text, accounted)).replace(/\p{Cc}/gu, ""))
	)
		return { withheld: true };
	// A short value in a complete link or pair is already protected. Check only
	// what's left, before inserting placeholders or cutting the field. Never
	// replace a digit in a Siluet-authored summary because a link held v=1.
	if (provider && secret.short.length) {
		const hidden = mergeSpans(text, accounted).map((span) => ({ ...span, label: " " }));
		const visible = hidden.length ? projections(applySpans(text, hidden)) : projected;
		if (!visible || visible.some(({ text }) => hasShortValue(normalize(text).text, secret)))
			return { withheld: true };
	}
	const applied = applySpans(text, mergeSpans(text, spans));
	const replaced = applied.replace(/[\t\n\v\f\r]/gu, " ").replace(/\p{Cc}/gu, "");
	const result = truncate(replaced, { bytes, chars });
	return { text: result.text, withheld: false, cut: result.cut };
}

// ---------------------------------------------------------------------------------------------
// Provider IDs and codes.

function hasShortValue(text: string, secret: Secrets) {
	return secret.short.some((value) => text.includes(value));
}

export function providerValue(
	value: unknown,
	kind: "id" | "code",
	secret: Secrets,
	excerpts: boolean,
) {
	if (!secret.resultsHeld) return null;
	const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
	if (typeof text !== "string") return null;
	if (kind === "id" ? !isTaskId(text) : !codeShape.test(text)) return null;
	// A verified ID or recognized code still passes the known-value and pattern checks.
	const view = normalize(text);
	if (hasShortValue(view.text, secret) || knownSpans(view, secret).length > 0) return null;
	if (secret.held && echoSpans(view, secret, excerpts).length > 0) return null;
	const leaks = findPatternSpans(text).some(
		(span) =>
			span.label === "Bearer [hidden]" ||
			span.label === "[email hidden]" ||
			span.label === "[number hidden]" ||
			(span.label === "[token hidden]" && text.slice(span.start, span.end).startsWith("sk-")),
	);
	if (leaks) return null;
	if (secret.held) return text;
	const kept = kind === "id" ? secret.verified.has(text) : recognizedCodes.has(text);
	return kept ? text : null;
}
