/**
 * Whether provider text holds a link (SPEC-upload-activity §6): a `://`, a `//` before a host
 * character, or a dotted host, with or without a port, before `/` or `?`. A provider may echo a
 * signed upload link, so an upload event withholds such text instead of hiding parts of it.
 * Backslashes are skipped and an escaped `/`, `:`, `?` or `.` reads as itself: JSON
 * (`\u002F`), percent, also re-encoded (`%2F`, `%252F`), and numeric HTML (`&#x2F;`). One
 * linear pass after one linear decode, so a 64 KiB read is classified in milliseconds.
 */
export function holdsLink(text: string): boolean {
	const plain = text.replaceAll("\\", "").replace(escaped, (...groups: string[]) => {
		const hex = groups[1] ?? groups[2];
		return String.fromCharCode(hex ? Number.parseInt(hex, 16) : Number(groups[3]));
	});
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

/** An escaped separator: JSON or percent, re-encoded any number of times, or numeric HTML. */
const escaped = /(?:u00|%)(?:25)*(2f|3a|3f|2e)|&#(?:x0*(2f|3a|3f|2e)|0*(47|58|63|46));?/giu;

/** A host label character: an ASCII letter, digit, `-` or `_`, or any non-ASCII character. */
function hostChar(char: string) {
	return /[\w-]/u.test(char) || char.charCodeAt(0) >= 0x80;
}

/** A host starts with a label character or `[`, as an IPv6 literal does. */
const hostStart = (char: string | undefined) =>
	char !== undefined && (char === "[" || hostChar(char));
