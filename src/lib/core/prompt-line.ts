import type { JsonObject } from "./json";

const maxLength = 200;

/** What a job is called when its prompt was saved: the first line that says something. */
export function promptLine({ prompt }: JsonObject) {
	const line = typeof prompt === "string" ? /\S.*/.exec(prompt)?.[0].trimEnd() : undefined;
	if (!line) return;
	// By character, so that none is cut in half. Each is one or two units long.
	const characters = Array.from(line.slice(0, 2 * maxLength + 2));
	if (characters.length <= maxLength) return line;
	return `${characters.slice(0, maxLength).join("").trimEnd()}…`;
}
