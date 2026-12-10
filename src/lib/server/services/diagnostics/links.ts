/**
 * Whether provider text holds a link (SPEC-upload-activity §6): a `://`, a `//` before a host
 * character, or a dotted host, with or without a port, before `/` or `?`. A provider may echo a
 * signed upload link, so an upload event withholds such a response instead of hiding parts of
 * it. The read is first decoded, so an escaped character of any kind reads as itself: JSON
 * (`\u0063`), percent, also re-encoded (`%63`, `%2563`), numeric HTML (`&#99;`, `&#x63;`) and
 * the named HTML entities of URL punctuation (`&sol;`). Backslashes are skipped. Each decode
 * and the scan are linear, over at most the 64 KiB read, so a read is classified in
 * milliseconds.
 */
export function holdsLink(text: string): boolean {
	const plain = decoded(text.slice(0, readLimit));
	let run = false;
	let dot = false;
	let dotted = false;
	for (let i = 0; i < plain.length; i++) {
		const char = plain[i];
		if (char === "/" && plain[i + 1] === "/" && (plain[i - 1] === ":" || hostStart(plain[i + 2])))
			return true;
		if ((char === "/" || char === "?") && dotted) return true;
		if (hostChar(char)) {
			if (dot) dotted = true;
			run = true;
			dot = false;
		} else if (char === "." && run) dot = true;
		else if (char !== ":") run = dot = dotted = false;
	}
	return false;
}

/** The diagnostics read limit: a provider body is read up to 64 KiB. */
const readLimit = 65_536;

/** A decoded escape can spell another one, as `&#37;63` spells `%63`; a few rounds settle it. */
const rounds = 4;

/**
 * One escape of any character: JSON `\uXXXX`, percent, re-encoded any number of times, numeric
 * HTML in decimal or hex, or a named HTML entity of URL punctuation.
 */
const escaped =
	/\\u([\da-f]{4})|%(?:25)*([\da-f]{2})|&#(?:x([\da-f]{1,6})|(\d{1,7}));?|&([a-z]+);/giu;

/** The named HTML entities of URL punctuation (HTML Living Standard, named references). */
const named: Readonly<Record<string, string>> = {
	sol: "/",
	colon: ":",
	quest: "?",
	period: ".",
	commat: "@",
	num: "#",
	equals: "=",
	amp: "&",
	percnt: "%",
	bsol: "\\",
	lowbar: "_",
	lsqb: "[",
	lbrack: "[",
	rsqb: "]",
	rbrack: "]",
};

function decoded(text: string) {
	let plain = text;
	for (let round = 0; round < rounds; round++) {
		const next = plain.replace(escaped, (match, json, percent, hex, decimal, name) => {
			if (name !== undefined) return named[name.toLowerCase()] ?? match;
			const code = Number.parseInt(json ?? percent ?? hex ?? decimal, decimal ? 10 : 16);
			return code <= 0x10ffff ? String.fromCodePoint(code) : match;
		});
		if (next === plain) break;
		plain = next;
	}
	return plain.replaceAll("\\", "");
}

/** A host label character: an ASCII letter, digit, `-` or `_`, or any non-ASCII character. */
function hostChar(char: string) {
	return /[\w-]/u.test(char) || char.charCodeAt(0) >= 0x80;
}

/** A host starts with a label character or `[`, as an IPv6 literal does. */
const hostStart = (char: string | undefined) =>
	char !== undefined && (char === "[" || hostChar(char));
