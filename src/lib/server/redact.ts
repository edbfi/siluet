const limit = 500;

const patterns: [RegExp, string][] = [
	[/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[link]"],
	[/\b(bearer|basic)\s+[\w.~+/=-]+/gi, "$1 [secret]"],
	[
		/\b((?:api[-_ ]?)?key|token|secret|password|signature)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
		"$1$2[secret]",
	],
	[/\bdata:[\w/+.-]*[;,][^\s"']*/gi, "[data]"],
	[/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
	[/(?<![\w/])(?:~|\.{1,2})?(?:\/[\w.@+-]+){2,}\/?/g, "[path]"],
	[/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[address]"],
	// Long runs that mix letters and digits, as keys and tokens do.
	[/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}\b/gi, "[secret]"],
];

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();

/**
 * Make provider text safe to store: known private values go first, then anything shaped like a key,
 * link, path or address. A value of three characters or fewer would match by accident.
 */
export function redact(text: string, known: readonly string[] = []) {
	let clean = oneLine(text);
	for (const value of known.map(oneLine).sort((a, b) => b.length - a.length))
		if (value.length > 3) clean = clean.replaceAll(value, "[withheld]");
	for (const [pattern, replacement] of patterns) clean = clean.replace(pattern, replacement);
	return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}
