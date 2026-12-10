/**
 * Whether an upload response's text may carry a signed link (SPEC-upload-activity §6). A
 * provider may echo a signed upload link anywhere in its reply, so an upload event withholds
 * such a response instead of hiding parts of it. The text is unsafe when it holds a link, a
 * `://`, a `//` before a host character or `[`, or a dotted host, with or without a port, before
 * `/` or `?`; a query string (`?` or `&`, then one or more of `[A-Za-z0-9_.~-]`, then `=`), or a
 * path before a query (`/`, any path characters, then `?`), since a signature can be quoted
 * without its host; or any escape that could spell one: `&#`, a named HTML entity (`&`, a letter,
 * any letters or digits, `;`), a percent escape (`%` and two hex digits), or a backslash `\u`,
 * `\x` or `\/`. Nothing is decoded: one linear scan over at most the 64 KiB read, so a read is
 * classified in milliseconds.
 */
export function unsafeUploadText(read: string): boolean {
	const text = read.slice(0, readLimit);
	let run = false;
	let dot = false;
	let dotted = false;
	/** Characters of a query key since a `?` or `&`, or -1 outside one. */
	let key = -1;
	/** Inside a path: a `/`, then path characters only. */
	let path = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		const next = text[i + 1];
		if (char === "/" && next === "/" && (text[i - 1] === ":" || hostStart(text[i + 2])))
			return true;
		if ((char === "/" || char === "?") && dotted) return true;
		if (char === "&" && (next === "#" || entity(text, i + 1))) return true;
		if (char === "%" && hex(next) && hex(text[i + 2])) return true;
		if (char === "\\" && (next === "u" || next === "x" || next === "/")) return true;
		if (char === "?" && path) return true;
		if (char === "=" && key > 0) return true;
		key = char === "?" || char === "&" ? 0 : key >= 0 && keyChar(char) ? key + 1 : -1;
		path = char === "/" || (path && pathChar(char));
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

/** A named entity's name and `;` from `start`: a letter, then letters or digits. */
function entity(text: string, start: number) {
	if (!letter(text[start])) return false;
	let i = start + 1;
	while (letter(text[i]) || digit(text[i])) i++;
	return text[i] === ";";
}

const letter = (char: string | undefined) =>
	char !== undefined && ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z"));
const digit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";
const hex = (char: string | undefined) =>
	digit(char) ||
	(char !== undefined && ((char >= "a" && char <= "f") || (char >= "A" && char <= "F")));

/** A query key character: `[A-Za-z0-9_.~-]`. */
const keyChar = (char: string) =>
	letter(char) || digit(char) || char === "_" || char === "." || char === "~" || char === "-";

/**
 * A path character: any URI path character (RFC 3986 pchar and `/`), so `+`, `;`, `:`, `@`, `!`,
 * `$`, `&`, `'`, `(`, `)`, `*`, `,` and `=` keep a quoted path running up to its `?`.
 */
const pathChar = (char: string) => keyChar(char) || "%/+;:@!$&'()*,=".includes(char);

/** A host label character: an ASCII letter, digit, `-` or `_`, or any non-ASCII character. */
function hostChar(char: string) {
	return /[\w-]/u.test(char) || char.charCodeAt(0) >= 0x80;
}

/** A host starts with a label character or `[`, as an IPv6 literal does. */
const hostStart = (char: string | undefined) =>
	char !== undefined && (char === "[" || hostChar(char));
