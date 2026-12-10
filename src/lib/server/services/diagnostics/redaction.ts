import { domainToUnicode } from "node:url";
import {
	type DetailValue,
	type DiagnosticProvider,
	httpMethods,
	type ProviderRequestSource,
	type StoredEvent,
} from "../../../shared/diagnostics/event";
import {
	applySpans,
	findPatternSpans,
	mergeSpans,
	placeholder,
	type Span,
} from "../../../shared/diagnostics/patterns";
import { pickerRows, queuedVideoChoices } from "../../../shared/media-catalog/picker";
import { releasedOperations } from "../../../shared/media-catalog/registry";
import { isTaskId } from "../../providers/image-job";
import {
	type Allowlist,
	endpointPaths,
	endpoints,
	type FieldKind,
	isRegisteredEndpoint,
	recognizedCodes,
} from "./endpoints";
import { unsafeUploadText } from "./links";
import { type DetailRule, type EventType, eventTypes } from "./types";

/** The call's sensitive values (SPEC-diagnostics, "Redaction at write time", item 3). */
export type Sensitive = {
	credential?: string | null;
	/** Every free-text input: prompt, negative prompt and any other text field. */
	texts?: readonly string[];
	/** Every user, hosted and result URL. */
	urls?: readonly string[];
	filenames?: readonly string[];
	/**
	 * False when the call sent free text the redactor no longer holds, as for a status
	 * read after the prompt left memory.
	 */
	textHeld?: boolean;
	/** Provider IDs verified earlier in the same job. */
	verifiedIds?: ReadonlySet<string>;
};

export type ProviderResponse = {
	/** Response header values; only the request-ID headers are read. */
	headers?: Readonly<Record<string, string | null | undefined>>;
	contentType?: string | null;
	/** The body as read; only its first 64 KiB is parsed. */
	body?: string | Uint8Array | null;
	/**
	 * An earlier upload response for the same file was unsafe (SPEC-upload-activity §6): this
	 * one keeps no provider-derived field or header request ID either.
	 */
	withhold?: boolean;
};

/** What a service passes to `record`: typed fields only, never an error or raw response. */
export type RecordInput = {
	type: string;
	provider?: DiagnosticProvider | null;
	model?: string | null;
	operation?: string | null;
	ids?: { job?: string | null; request?: string | null; providerTask?: string | null };
	attempt?: { n: number; of: number } | null;
	http?: { method: string; endpoint: string; status: number | null; ms: number } | null;
	detail?: Readonly<Record<string, DetailValue>>;
	response?: ProviderResponse;
	sensitive?: Sensitive;
};

export type RedactionContext = { runtime: string; now: number; dataDirectory?: string | null };
export type Redacted = { event: StoredEvent | null; type: EventType | null; rejected: number };

export const limits = {
	event: 4096,
	summary: 200,
	excerptText: 512,
	body: 64 * 1024,
	excerptItems: 5,
} as const;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const codeShape = /^[A-Za-z0-9_.-]{1,64}$/u;
// Every shipped operation, by its catalog and wire model and its operation and mode, and
// every derived or queueable row.
const catalogRows = [...pickerRows, ...queuedVideoChoices];
const modelIds: ReadonlySet<string> = new Set([
	...releasedOperations.flatMap((entry) => [entry.modelId, entry.key.model]),
	...catalogRows.map((row) => row.model),
]);
const operations: ReadonlySet<string> = new Set([
	...releasedOperations.flatMap((entry) => [entry.key.operation, entry.mode]),
	...catalogRows.flatMap((row) => row.operations),
]);

// ---------------------------------------------------------------------------------------------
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

function urlParts(raw: string): Known[] {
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
	// Like the fragment, a query value carries a credential only from 8 characters; a
	// shorter one, such as `v=1`, would hide every matching digit in the event.
	for (const value of url.searchParams.values())
		if (value.length >= 8) parts.push({ value, label: "[URL hidden]", boundary: "none" });
	const fragment = url.hash.slice(1);
	if (fragment.length >= 8)
		parts.push({ value: fragment, label: "[URL hidden]", boundary: "none" });
	return parts;
}

/**
 * The sensitive values a text field and a provider value are checked against, folded once
 * per event and dropped with it.
 */
export type Secrets = {
	known: { needle: string; label: string; boundary: Boundary }[];
	inputs: Input[];
	held: boolean;
	verified: ReadonlySet<string>;
	/** A known value holds `\` or `%`, so its own text can read as an escape. */
	escapable: boolean;
};

export function secrets(sensitive: Sensitive = {}, dataDirectory?: string | null): Secrets {
	const known: Known[] = [];
	const add = (value: string | null | undefined, label: string, boundary: Boundary = "none") => {
		if (value) known.push({ value, label, boundary });
	};
	add(sensitive.credential, "[key hidden]");
	for (const url of sensitive.urls ?? []) known.push(...urlParts(url));
	for (const name of sensitive.filenames ?? []) add(name, "[file name hidden]");
	add(dataDirectory, "[path hidden]");
	const texts = (sensitive.texts ?? []).filter((text) => text.trim().length > 0);
	const fold = (values: string[]) =>
		[...new Set(values.map((value) => normalize(value).text.trim()))].filter(Boolean);
	return {
		known: known.flatMap(({ value, label, boundary }) =>
			fold(spellings(value)).map((needle) => ({ needle, label, boundary })),
		),
		inputs: texts.flatMap((text) => fold(spellings(text)).map((input) => ({ input }))),
		held: sensitive.textHeld ?? true,
		verified: sensitive.verifiedIds ?? new Set(),
		escapable: known.some(({ value }) => /[\\%]/u.test(value)),
	};
}

/** Each exact occurrence of a known value; only a URL's slashless path needs a boundary. */
function knownSpans(view: View, secret: Secrets) {
	const found: Found[] = [];
	for (const { needle, label, boundary } of secret.known)
		found.push(...occurrences(view, needle, label, boundary));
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

/** Echoed input (item 5): 24-character runs, whole short inputs and, optionally, word runs. */
function echoSpans(view: View, secret: Secrets, excerpts: boolean) {
	const found: Found[] = [];
	const label = "[prompt hidden]";
	const textWords = excerpts ? words(view.text) : [];
	const sequence = textWords.map(({ word }) => word);
	// Characters in the text's words before each word, so a run's length is one subtraction.
	const before = [0];
	for (const { word } of textWords) before.push(before[before.length - 1] + word.length);
	for (const entry of secret.inputs) {
		const { input } = entry;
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
 * separates still read as words. That is at most 2, 4 and 8 projections per stage. Null
 * when a third pass would still decode something new, so a value encoded past the budget
 * is withheld rather than kept. Within the same two passes, either pass can instead decode
 * percent and `\uXXXX` escapes alone, keeping other backslash sequences as written, so a
 * literal `\n` in a known value still matches beside an encoded character. Those
 * projections are added only where they differ, which needs a backslash sequence.
 */
function projections(text: string): Projection[] | null {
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
	if (pending(last) && fresh(last.map(full)).length > 0) return null;
	if (stages.length > 1) {
		const once = add(stages[0].map(literal));
		add([
			...once.flatMap((projection) => [literal(projection), full(projection)]),
			...stages[1].map(literal),
		]);
	}
	return all;
}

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

type TextResult = { text: string; withheld: false; cut: boolean } | { withheld: true };

export function redactText(
	text: string,
	secret: Secrets,
	{ excerpts, bytes, chars }: { excerpts: boolean; bytes?: number; chars?: number },
): TextResult {
	// Every pass runs on the text with control characters stripped, and again on it
	// decoded twice, each mapped back to the original.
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
	const applied = applySpans(text, mergeSpans(text, spans));
	const replaced = applied.replace(/[\t\n\v\f\r]/gu, " ").replace(/\p{Cc}/gu, "");
	const result = truncate(replaced, { bytes, chars });
	return { text: result.text, withheld: false, cut: result.cut };
}

// ---------------------------------------------------------------------------------------------
// Provider IDs and codes.

function providerValue(value: unknown, kind: "id" | "code", secret: Secrets, excerpts: boolean) {
	const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
	if (typeof text !== "string") return null;
	if (kind === "id" ? !isTaskId(text) : !codeShape.test(text)) return null;
	// A verified ID or recognized code still passes the known-value and pattern checks.
	const view = normalize(text);
	if (knownSpans(view, secret).length > 0) return null;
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

// ---------------------------------------------------------------------------------------------
// Provider excerpts (steps 1-3 and item 6).

type Entry = { path: string; pattern: string; value: string | number | boolean; kind: FieldKind };

function flatten(body: unknown, allowlist: Allowlist) {
	const entries: Entry[] = [];
	let truncated = false;
	const patterns = Object.keys(allowlist);
	const reaches = (pattern: string) =>
		patterns.some((key) => key === pattern || key.startsWith(`${pattern}.`));
	function walk(node: unknown, path: string[], pattern: string[]) {
		if (node === null || node === undefined) return;
		if (Array.isArray(node)) {
			if (node.length > limits.excerptItems) truncated = true;
			node.slice(0, limits.excerptItems).forEach((item, index) => {
				if (reaches([...pattern, "*"].join(".")))
					walk(item, [...path, String(index)], [...pattern, "*"]);
				else truncated = true;
			});
			return;
		}
		if (typeof node === "object") {
			for (const [key, value] of Object.entries(node)) {
				if (value === null || value === undefined) continue;
				// Each key is one segment: a literal `.` or `*` never stands for nesting or an index.
				if (!key.includes(".") && key !== "*" && reaches([...pattern, key].join(".")))
					walk(value, [...path, key], [...pattern, key]);
				else truncated = true;
			}
			return;
		}
		const kind = allowlist[pattern.join(".")];
		if (
			!kind ||
			(typeof node !== "string" && typeof node !== "number" && typeof node !== "boolean")
		) {
			truncated = true;
			return;
		}
		entries.push({ path: path.join("."), pattern: pattern.join("."), value: node, kind });
	}
	walk(body, [], []);
	return { entries, truncated };
}

function readBody(body: string | Uint8Array) {
	const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
	return {
		length: bytes.byteLength,
		text: new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, limits.body)),
	};
}

const contentType = (value: string | null | undefined) => {
	const type = value?.split(";")[0].trim().toLowerCase() ?? "";
	return /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/u.test(type) ? type : null;
};

type Excerpt = {
	excerpt: Record<string, string | boolean> | null;
	providerCode: string | null;
	requestId: string | null;
	withheld: boolean;
	/** An unsafe upload response: header request IDs are withheld too. */
	unsafe: boolean;
	truncated: boolean;
	rejected: number;
};

function excerptOf(
	response: ProviderResponse,
	allowlist: Allowlist,
	secret: Secrets,
	excerpts: boolean,
	upload: boolean,
): Excerpt {
	const result: Excerpt = {
		excerpt: null,
		providerCode: null,
		requestId: null,
		withheld: false,
		unsafe: false,
		truncated: false,
		rejected: 0,
	};
	// SPEC-upload-activity §6: a provider may echo a signed upload link anywhere in its reply,
	// so an upload response whose read holds a link or an escape that could spell one, or that
	// follows such a response for the same file, keeps no provider-derived field: no text, code,
	// type, `detail` item, content type or header request ID.
	if (response.withhold) {
		result.withheld = result.unsafe = true;
		return result;
	}
	if (response.body == null) return result;
	const { length, text } = readBody(response.body);
	if (upload && unsafeUploadText(text)) {
		result.withheld = result.unsafe = true;
		return result;
	}
	let parsed: unknown;
	try {
		if (length > limits.body) throw new Error("over the read limit");
		parsed = JSON.parse(text);
	} catch {
		// The provider controls the type too; keep it only when no check would change it, and
		// withhold it, as provider text, once the free-text inputs have left memory.
		let type = contentType(response.contentType);
		if (type && !secret.held) {
			type = null;
			result.withheld = true;
		}
		const checked = type ? redactText(type, secret, { excerpts }) : null;
		if (checked && (checked.withheld || checked.text !== type)) type = null;
		result.excerpt = { bytes: String(length), ...(type && { contentType: type }) };
		return result;
	}
	const { entries, truncated } = flatten(parsed, allowlist);
	result.truncated = truncated;
	const excerpt: Record<string, string | boolean> = {};
	const codes = new Map<string, string>();
	for (const entry of entries) {
		let kind = entry.kind;
		if (
			entry.pattern === "error" &&
			typeof entry.value === "string" &&
			!codeShape.test(entry.value)
		)
			kind = "text";
		if (kind === "bool") {
			if (typeof entry.value === "boolean") excerpt[entry.path] = entry.value;
			else result.rejected++;
			continue;
		}
		if (kind === "text") {
			if (typeof entry.value !== "string") {
				result.rejected++;
				continue;
			}
			if (!secret.held) {
				result.withheld = true;
				continue;
			}
			const redacted = redactText(entry.value, secret, { excerpts, bytes: limits.excerptText });
			if (redacted.withheld) result.withheld = true;
			else {
				excerpt[entry.path] = redacted.text;
				if (redacted.cut) result.truncated = true;
			}
			continue;
		}
		const value = providerValue(entry.value, kind, secret, excerpts);
		if (value === null) {
			result.rejected++;
			continue;
		}
		excerpt[entry.path] = value;
		if (kind === "code") codes.set(entry.path, value);
		if (kind === "id" && entry.path === "request_id") result.requestId = value;
	}
	result.providerCode =
		codes.get("error.code") ??
		codes.get("error.type") ??
		codes.get("error") ??
		codes.get("code") ??
		null;
	result.excerpt = Object.keys(excerpt).length > 0 ? excerpt : null;
	return result;
}

// ---------------------------------------------------------------------------------------------
// The event.

function checkDetail(value: DetailValue, rule: DetailRule, secret: Secrets) {
	if (rule.kind === "bool") return typeof value === "boolean";
	if (rule.kind === "code") {
		if (typeof value !== "string" || !codeShape.test(value)) return false;
		const checked = redactText(value, secret, { excerpts: false });
		return !checked.withheld && checked.text === value;
	}
	if (rule.kind === "set") return typeof value === "string" && rule.values.includes(value);
	return (
		Number.isSafeInteger(value) && (value as number) >= rule.min && (value as number) <= rule.max
	);
}

const headerSources: readonly Exclude<ProviderRequestSource, "request_id">[] = [
	"x-request-id",
	"x-trace-id",
	"cf-ray",
];

function header(headers: ProviderResponse["headers"], name: string) {
	for (const [key, value] of Object.entries(headers ?? {}))
		if (key.toLowerCase() === name && typeof value === "string") return value;
	return null;
}

const size = (event: StoredEvent) => Buffer.byteLength(JSON.stringify(event));

/**
 * Validate Siluet's typed fields, redact every text field and extract the provider excerpt.
 * Anything that fails is dropped and counted in `rejected`; an unregistered type drops the event.
 */
export function redactEvent(input: RecordInput, context: RedactionContext): Redacted {
	const type = eventTypes.get(input.type);
	if (!type) return { event: null, type: null, rejected: 1 };
	let rejected = 0;
	const reject = <T>(value: T): null => {
		if (value !== null && value !== undefined) rejected++;
		return null;
	};
	const secret = secrets(input.sensitive, context.dataDirectory);
	const upload = type.category === "upload";
	const excerpts = !upload;

	const provider =
		input.provider === "poyo" || input.provider === "toapis"
			? input.provider
			: reject(input.provider);
	const model = input.model && modelIds.has(input.model) ? input.model : reject(input.model);
	const operation =
		input.operation && operations.has(input.operation) ? input.operation : reject(input.operation);
	const job = input.ids?.job && uuid.test(input.ids.job) ? input.ids.job : reject(input.ids?.job);
	const request =
		input.ids?.request && uuid.test(input.ids.request)
			? input.ids.request
			: reject(input.ids?.request);
	const providerTask =
		input.ids?.providerTask == null
			? null
			: (providerValue(input.ids.providerTask, "id", secret, excerpts) ??
				reject(input.ids.providerTask));
	const a = input.attempt;
	const attempt =
		a &&
		Number.isSafeInteger(a.n) &&
		Number.isSafeInteger(a.of) &&
		a.n >= 1 &&
		a.n <= a.of &&
		a.of <= 100
			? { n: a.n, of: a.of }
			: reject(a);
	const h = input.http;
	const endpoint = h ? endpoints.get(h.endpoint) : undefined;
	const http =
		h &&
		endpoint &&
		(h.status === null || (Number.isSafeInteger(h.status) && h.status >= 100 && h.status <= 599)) &&
		Number.isSafeInteger(h.ms) &&
		h.ms >= 0
			? {
					method: (httpMethods as readonly string[]).includes(h.method) ? h.method : "OTHER",
					endpoint: h.endpoint,
					status: h.status,
					ms: h.ms,
				}
			: reject(h);

	const detail: Record<string, DetailValue> = {};
	for (const [key, value] of Object.entries(input.detail ?? {})) {
		const rule = type.detail[key];
		if (rule && checkDetail(value, rule, secret)) detail[key] = value;
		else rejected++;
	}

	let excerpt: Excerpt | null = null;
	if (input.response) {
		if (endpoint) excerpt = excerptOf(input.response, endpoint.excerpt, secret, excerpts, upload);
		else rejected++;
	}
	let providerRequest: StoredEvent["ids"]["providerRequest"] = null;
	// A withheld upload response keeps no header request ID: it may echo the link's signature.
	const headers = excerpt?.unsafe || input.response?.withhold ? undefined : input.response?.headers;
	for (const from of headerSources) {
		const value = header(headers, from);
		if (value === null) continue;
		const id = providerValue(value, "id", secret, excerpts);
		if (id) {
			providerRequest = { from, id };
			break;
		}
		rejected++;
	}
	if (!providerRequest && excerpt?.requestId)
		providerRequest = { from: "request_id", id: excerpt.requestId };
	let truncated = excerpt?.truncated ?? false;
	if (excerpt) rejected += excerpt.rejected;
	if (excerpt?.withheld && "providerTextWithheld" in type.detail)
		detail.providerTextWithheld = true;

	const template = type.summary({ detail, attempt, http });
	const summary = redactText(template, secret, { excerpts, chars: limits.summary });
	if (summary.withheld || summary.cut) truncated = true;

	const event: StoredEvent = {
		v: 1,
		at: new Date(context.now).toISOString(),
		level: type.level,
		category: type.category,
		type: input.type,
		summary: summary.withheld ? "Summary withheld." : summary.text,
		provider,
		model,
		operation,
		ids: { runtime: context.runtime, job, request, providerRequest, providerTask },
		attempt,
		http,
		providerCode: excerpt?.providerCode ?? null,
		detail,
		excerpt: excerpt?.excerpt ?? null,
	};
	if (truncated) event.truncated = true;
	// The 4 KiB cap drops excerpt keys from the end.
	while (size(event) > limits.event && event.excerpt) {
		const keys = Object.keys(event.excerpt);
		const last = keys.at(-1);
		if (last !== undefined) delete event.excerpt[last];
		if (keys.length <= 1) event.excerpt = null;
		event.truncated = true;
	}
	if (size(event) > limits.event) return { event: null, type, rejected: rejected + 1 };
	return { event, type, rejected };
}
